// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, Vm} from "forge-std/Test.sol";
import {BellwetherVault} from "../../src/BellwetherVault.sol";
import {IArbitratorV2} from "../../src/interfaces/IArbitratorV2.sol";
import {IEIP3009} from "../../src/interfaces/IEIP3009.sol";
import {MockArbitrator} from "../../src/mocks/MockArbitrator.sol";
import {MockVRFCoordinator} from "../../src/mocks/MockVRFCoordinator.sol";
import {StandardMerkleTree} from "../utils/StandardMerkleTree.sol";
import {ProbeUSDC} from "../utils/TestTokens.sol";

/// @notice Stateful fuzzing handler for BellwetherVault v0. Every action either performs a legal step of the
///         lifecycle (and checks its effect against an independent model) or attempts an illegal one (and
///         records a violation if the vault accepted it). Ghost variables mirror the money flows so the
///         invariant contract can check spec §8 after every call.
contract VaultHandler is Test {
    uint256 public constant PRICE = 20_000;
    uint8 public constant K = 3;
    uint8 public constant SPARES = 2;
    uint64 public constant EPOCH = 1 days;
    uint64 public constant HOLDBACK = 1 hours;
    uint64 public constant WINDOW = 10 minutes;
    uint16 public constant AUDIT_BPS = 5_000;
    uint256 public constant NB = 4;
    string internal constant CID = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
    string internal constant RESP_CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

    BellwetherVault public vault;
    ProbeUSDC public usdc;
    MockArbitrator public arb;
    MockVRFCoordinator public vrf;

    address public seller;
    address public signer;
    uint256 internal signerPk;
    address[NB] public buyers;
    uint256[NB] internal pks;

    // ---- ghosts ----------------------------------------------------------------------------------
    uint256[] public closed; // closed epochs with ≥1 sale
    mapping(uint256 => uint256) public ghostRevenue;
    mapping(uint256 => uint256) public ghostSalesAtClose;
    mapping(uint256 => bytes32[]) internal leavesOf;
    mapping(bytes32 => bytes32) internal respOf;
    mapping(uint256 => uint256) public committedCount;
    mapping(uint256 => uint256[]) internal reqs;
    mapping(uint256 => mapping(uint256 => uint256)) public refundCount;
    mapping(uint256 => uint256) public ghostRefundSum;
    mapping(uint256 => uint256) public ghostReleased;
    mapping(uint256 => bool) public finalized;
    mapping(uint256 => bool) public allRefused;
    uint256 public ghostSales;
    uint256 public ghostDonations;
    uint256 public ghostSellerReceived;
    uint256 public ghostArbPaid;
    uint256 public ghostWithdrawn;
    uint256 internal nonceCtr;

    uint256 public violations;
    string public lastViolation;
    mapping(string => uint256) public hits; // coverage of interesting paths

    /// @dev All contracts are deployed from their artifacts (deployCode) so their creation code is not
    ///      embedded here: embedding it pushes this handler past solc's via-IR 64 KiB tag limit.
    constructor() {
        vm.warp(1_000_000);
        (signer, signerPk) = makeAddrAndKey("inv-signer");
        seller = makeAddr("inv-seller");
        for (uint256 i; i < NB; ++i) {
            (buyers[i], pks[i]) = makeAddrAndKey(string.concat("inv-buyer", vm.toString(i)));
        }
        usdc = ProbeUSDC(deployCode("TestTokens.sol:ProbeUSDC"));
        arb = MockArbitrator(deployCode("MockArbitrator.sol:MockArbitrator", abi.encode(uint256(0.01 ether))));
        vrf = MockVRFCoordinator(deployCode("MockVRFCoordinator.sol:MockVRFCoordinator"));
        BellwetherVault.Config memory c;
        c.arbitrator = IArbitratorV2(address(arb));
        c.arbitratorExtraData = abi.encode(uint256(8), uint256(3), uint256(1));
        c.usdc = IEIP3009(address(usdc));
        c.vrfCoordinator = address(vrf);
        c.vrfKeyHash = keccak256("k");
        c.vrfSubId = 1;
        c.seller = seller;
        c.signer = signer;
        c.agreementCid = CID;
        c.sellerName = "Invariant Seller";
        c.price = PRICE;
        c.epochDuration = EPOCH;
        c.holdback = HOLDBACK;
        c.disclosureWindow = WINDOW;
        c.auditBps = AUDIT_BPS;
        c.k = K;
        c.spares = SPARES;
        vault = BellwetherVault(deployCode("BellwetherVault.sol:BellwetherVault", abi.encode(c)));
        usdc.setVault(vault);
        vault.setTemplateId(0); // v0.1 F2
        for (uint256 i; i < NB; ++i) {
            usdc.mint(buyers[i], 1e12);
        }
        vm.deal(address(this), 1e30);
    }

    receive() external payable {}

    // ---- helpers -------------------------------------------------------------------------------
    function _bad(string memory why) internal {
        violations++;
        lastViolation = why;
    }

    function _now() internal view returns (uint256) {
        return vm.getBlockTimestamp();
    }

    function closedCount() external view returns (uint256) {
        return closed.length;
    }

    function _ep(uint256 e) internal view returns (BellwetherVault.Epoch memory) {
        return vault.epochView(e);
    }

    /// @dev First closed epoch, starting at seed, that satisfies `pred`; type(uint256).max if none.
    function _pick(uint256 seed, function(uint256) internal view returns (bool) pred) internal view returns (uint256) {
        uint256 len = closed.length;
        if (len == 0) return type(uint256).max;
        for (uint256 i; i < len; ++i) {
            uint256 e = closed[(seed % len + i) % len];
            if (pred(e)) return e;
        }
        return type(uint256).max;
    }

    function _isClosed(uint256 e) internal view returns (bool) {
        return _ep(e).status == BellwetherVault.Status.Closed;
    }

    function _needsWord(uint256 e) internal view returns (bool) {
        BellwetherVault.Epoch memory ep = _ep(e);
        return ep.status == BellwetherVault.Status.Closed && !ep.wordSet;
    }

    function _hasPendingReq(uint256 e) internal view returns (bool) {
        return reqs[e].length > 0 && !_ep(e).wordSet;
    }

    function _hasWord(uint256 e) internal view returns (bool) {
        return _ep(e).wordSet;
    }

    function _drawable(uint256 e) internal view returns (bool) {
        BellwetherVault.Epoch memory ep = _ep(e);
        return ep.status == BellwetherVault.Status.Closed && ep.wordSet && ep.sampledAt == 0
            && (ep.claimant != address(0) || ep.audited);
    }

    function _sampled(uint256 e) internal view returns (bool) {
        return _ep(e).sampledAt != 0;
    }

    function _fileable(uint256 e) internal view returns (bool) {
        BellwetherVault.Epoch memory ep = _ep(e);
        return ep.status == BellwetherVault.Status.Closed && ep.sampledAt != 0;
    }

    function _inCourt(uint256 e) internal view returns (bool) {
        return _ep(e).status == BellwetherVault.Status.InCourt;
    }

    function _ruled(uint256 e) internal view returns (bool) {
        return _ep(e).status == BellwetherVault.Status.Ruled;
    }

    function _any(uint256) internal pure returns (bool) {
        return true;
    }

    function _activeSlot(uint256 e, uint256 slot) internal view returns (uint256 s) {
        BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
        s = slot;
        while (sl[s].replacedByPlus1 != 0) {
            s = sl[s].replacedByPlus1 - 1;
        }
    }

    function _topUp(uint256 need) internal {
        uint256 pool = vault.feePool();
        if (pool < need) vault.fundFees{value: need - pool}();
    }

    // ---- actions: sales ------------------------------------------------------------------------

    function buy(uint256 b) external {
        b = bound(b, 0, NB - 1);
        uint256 e = vault.currentEpoch();
        bytes32 nonce = keccak256(abi.encode("inv", nonceCtr++));
        uint256 vb = _now() + 1 hours;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                usdc.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), buyers[b], address(vault), PRICE, 0, vb, nonce
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pks[b], digest);
        bytes memory sig = abi.encodePacked(r, s, v);
        bool bl = usdc.isBlacklisted(buyers[b]);
        try vault.settleX402(buyers[b], PRICE, 0, vb, nonce, sig) {
            if (bl) _bad("blacklisted payer settled");
            ghostRevenue[e] += PRICE;
            ghostSales++;
            bytes32 rh = keccak256(abi.encode("resp", nonce));
            respOf[nonce] = rh;
            leavesOf[e].push(StandardMerkleTree.leafHash(buyers[b], nonce, rh));
            (uint128 se,) = vault.saleOf(buyers[b], nonce);
            if (se != e || _ep(e).status != BellwetherVault.Status.Open) _bad("sale not in open epoch");
            // replay of the same authorization must fail (inv 7)
            try vault.settleX402(buyers[b], PRICE, 0, vb, nonce, sig) {
                _bad("duplicate (from, nonce) accepted");
            } catch {}
        } catch {
            if (!bl) _bad("valid sale reverted");
        }
    }

    function commit() external {
        uint256 e = vault.currentEpoch();
        uint256 n = leavesOf[e].length;
        if (n == 0) return;
        vm.prank(signer);
        vault.commitResponses(e, StandardMerkleTree.root(leavesOf[e]));
        committedCount[e] = n;
    }

    function close(uint256 seed) external {
        uint256 e = vault.currentEpoch();
        uint256 n = vault.salesCount(e);
        if (n >= K && seed % 2 == 0) {
            vm.prank(seller); // v0.1 F7: an early close by the seller needs at least k sales
        } else {
            uint256 opened = _ep(e).openedAt;
            if (_now() < opened + EPOCH) vm.warp(opened + EPOCH);
            // forge-lint: disable-next-line(unsafe-typecast)
            vm.prank(address(uint160(seed | 1))); // any stranger may close after epochDuration
        }
        vault.closeEpoch();
        BellwetherVault.Epoch memory ep = _ep(e);
        if (ep.holdbackEnd != ep.closedAt + HOLDBACK) _bad("holdbackEnd");
        if (vault.currentEpoch() != e + 1) _bad("next epoch not opened");
        if (n > 0) {
            if (ep.status != BellwetherVault.Status.Closed) _bad("close status");
            ghostSalesAtClose[e] = n;
            closed.push(e);
        } else if (ep.status != BellwetherVault.Status.Settled) {
            _bad("empty epoch not settled");
        }
    }

    // ---- actions: randomness -------------------------------------------------------------------

    function requestVrf(uint256 seed) external {
        uint256 e = _pick(seed, _needsWord);
        if (e == type(uint256).max) return;
        BellwetherVault.Epoch memory ep = _ep(e);
        if (ep.requestedAt != 0 && _now() <= uint256(ep.requestedAt) + 24 hours) {
            try vault.requestRandomness(e) {
                _bad("second live VRF request");
            } catch {}
            if (seed % 2 == 0) return;
            vm.warp(uint256(ep.requestedAt) + 24 hours + 1);
            hits["vrf re-request"]++;
        }
        // F1/F2: no request before closedAt + COMMIT_GRACE, nor before holdbackEnd without a claim.
        uint256 t = uint256(ep.closedAt) + vault.COMMIT_GRACE();
        if (ep.claimant == address(0) && ep.holdbackEnd > t) t = ep.holdbackEnd;
        if (_now() < t) {
            try vault.requestRandomness(e) {
                _bad("VRF requested before the claim window / commit grace ended");
            } catch {}
            vm.warp(t);
        }
        uint256 id = vault.requestRandomness(e);
        reqs[e].push(id);
        if (vault.requestToEpochPlus1(id) != e + 1) _bad("request map");
    }

    function fulfil(uint256 seed, uint256 word, uint8 mode) external {
        mode = uint8(bound(mode, 0, 3));
        if (mode == 3) {
            uint256 ew = _pick(seed, _hasWord);
            if (ew == type(uint256).max) return;
            uint256 before = _ep(ew).word;
            vrf.fulfill(_ep(ew).vrfRequestId, word);
            if (_ep(ew).word != before) _bad("repeat fulfilment changed word");
            return;
        }
        uint256 e = _pick(seed, _hasPendingReq);
        if (e == type(uint256).max) return;
        uint256[] storage rs = reqs[e];
        if (mode == 1 && rs.length > 1) {
            vrf.fulfill(rs[seed % (rs.length - 1)], word);
            if (_ep(e).wordSet) _bad("stale fulfilment accepted");
            hits["stale fulfil"]++;
        } else if (mode == 2) {
            uint256[] memory w = new uint256[](1);
            w[0] = word;
            vrf.fulfillRaw(address(vault), uint256(keccak256(abi.encode(seed))) | (1 << 255), w);
            if (_ep(e).wordSet) _bad("foreign fulfilment accepted");
        } else {
            // v0.1 F8: an epoch that expired while waiting for its word ignores a late fulfilment
            bool live = _ep(e).status == BellwetherVault.Status.Closed;
            uint256 pendingBefore = vault.courtPending();
            if (!vrf.fulfill(rs[rs.length - 1], word)) _bad("fulfil callback reverted");
            BellwetherVault.Epoch memory ep = _ep(e);
            if (!live) {
                if (ep.wordSet || vault.courtPending() != pendingBefore) _bad("late word on expired epoch used");
                hits["late word ignored"]++;
                return;
            }
            if (!ep.wordSet || ep.word != word) _bad("live fulfilment ignored");
            if (ep.audited) hits["audited"]++;
        }
    }

    // ---- actions: court ------------------------------------------------------------------------

    function claim(uint256 seed, uint256 b) external {
        uint256 e = _pick(seed, _any);
        if (e == type(uint256).max) return;
        b = bound(b, 0, NB - 1);
        BellwetherVault.Epoch memory ep = _ep(e);
        bool ok = ep.status == BellwetherVault.Status.Closed && vault.isBuyer(e, buyers[b]) && _now() < ep.holdbackEnd
            && ep.claimant == address(0) && !ep.wordSet;
        uint256 n = vault.salesCount(e);
        uint256 bond = (n < K ? n : K) * arb.cost(); // v0.1 F4: min(k, n) disputes
        vm.deal(buyers[b], bond);
        vm.prank(buyers[b]);
        try vault.openClaim{value: bond}(e) {
            if (!ok) {
                _bad(
                    _now() >= ep.holdbackEnd
                        ? "claim at/after holdbackEnd"
                        : (ep.wordSet ? "claim after the sample is public" : "illegal claim accepted")
                );
            }
            hits["claim"]++;
        } catch {
            if (ok) _bad("legal claim reverted");
        }
    }

    function draw(uint256 seed) external {
        uint256 e = _pick(seed, _drawable);
        if (e == type(uint256).max) {
            // try an ineligible one: must revert
            e = _pick(seed, _isClosed);
            if (e == type(uint256).max || _drawable(e)) return;
            try vault.drawSample(e) {
                _bad("ineligible draw accepted");
            } catch {}
            return;
        }
        vault.drawSample(e);
        hits["draw"]++;
    }

    function disclose(uint256 seed, uint256 slotSeed, bool tamper) external {
        uint256 e = _pick(seed, _sampled);
        if (e == type(uint256).max) return;
        BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
        uint256 slot = slotSeed % sl.length;
        if (sl[slot].filed || sl[slot].disclosed) return;
        BellwetherVault.SaleEntry memory s = vault.salesPage(e, sl[slot].saleIndex, 1)[0];
        bytes32 rh = respOf[s.nonce];
        uint256 cc = committedCount[e];
        bool provable = sl[slot].saleIndex < cc;
        bytes32[] memory proof;
        if (provable) {
            bytes32[] memory prefix = new bytes32[](cc);
            for (uint256 i; i < cc; ++i) {
                prefix[i] = leavesOf[e][i];
            }
            proof = StandardMerkleTree.proof(prefix, StandardMerkleTree.leafHash(s.buyer, s.nonce, rh));
        }
        if (tamper) rh = keccak256(abi.encode(rh));
        (uint8 v, bytes32 r, bytes32 ss) = vm.sign(signerPk, vault.receiptDigest(s.buyer, s.nonce, rh));
        vm.prank(seller);
        try vault.disclose(e, slot, rh, RESP_CID, abi.encodePacked(r, ss, v), proof) {
            if (tamper || !provable) _bad("uncommitted response disclosed");
            hits["disclose"]++;
        } catch {
            if (!tamper && provable) _bad("valid disclosure reverted");
        }
    }

    function fileDisputes(uint256 seed) external {
        uint256 e = _pick(seed, _fileable);
        if (e == type(uint256).max) return;
        (uint16 primary,,) = vault.courts(e);
        uint256 cost = arb.cost();
        _topUp(primary * cost);
        uint256 sampledAt = _ep(e).sampledAt;
        bool allDisclosed = true;
        BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
        for (uint256 i; i < primary; ++i) {
            if (!sl[i].disclosed) allDisclosed = false;
        }
        if (!allDisclosed && _now() < sampledAt + WINDOW) {
            try vault.fileDisputes(e) {
                _bad("filed before window without disclosures");
            } catch {}
            vm.warp(sampledAt + WINDOW);
        }
        if (allDisclosed) hits["file all disclosed"]++;
        uint256 before = address(arb).balance;
        vault.fileDisputes(e);
        ghostArbPaid += primary * cost;
        if (address(arb).balance - before != primary * cost) _bad("not exactly cost per dispute");
    }

    function giveRuling(uint256 seed, uint256 ruling) external {
        uint256 count = arb.disputeCount();
        if (count == 0) return;
        for (uint256 i; i < count; ++i) {
            uint256 id = (seed % count + i) % count;
            (,,, bool ruled) = arb.disputes(id);
            if (ruled) continue;
            _rule(id, ruling % 3);
            return;
        }
    }

    function _rule(uint256 id, uint256 r) internal {
        arb.giveRuling(id, r);
        (,,, bool vr, uint8 vruling) = vault.disputes(id);
        if (!vr || vruling != r) _bad("ruling not stored");
        if (r == 0) hits["refused"]++;
    }

    function attackRule(address caller, uint256 seed, uint256 ruling) external {
        uint256 count = arb.disputeCount();
        uint256 id = count == 0 ? seed : seed % count;
        if (caller == address(arb)) caller = address(0xBAD);
        vm.prank(caller);
        try vault.rule(id, ruling % 3) {
            _bad("non-arbitrator ruled");
        } catch {}
        vm.prank(address(arb));
        try vault.rule(id, bound(ruling, 3, type(uint256).max)) {
            _bad("ruling > 2 accepted");
        } catch {}
        (,, bool known, bool ruled,) = vault.disputes(id);
        if (known && ruled) {
            vm.prank(address(arb));
            try vault.rule(id, ruling % 3) {
                _bad("double ruling accepted");
            } catch {}
        }
        if (!known) {
            vm.prank(address(arb));
            try vault.rule(id, ruling % 3) {
                _bad("unknown dispute ruled");
            } catch {}
        }
    }

    function replaceRefused(uint256 seed, uint256 slotSeed) external {
        uint256 e = _pick(seed, _inCourt);
        if (e == type(uint256).max) return;
        (uint16 primary, uint16 m, uint16 nextSpare) = vault.courts(e);
        uint256 slot = slotSeed % primary;
        uint256 active = _activeSlot(e, slot);
        (,,, bool ruled, uint8 ruling) = vault.disputes(vault.slotsOf(e)[active].disputeId);
        bool ok = ruled && ruling == 0 && nextSpare < m;
        uint256 cost = arb.cost();
        _topUp(cost);
        uint256 before = address(arb).balance;
        try vault.replaceRefused(e, slot) {
            if (!ok) _bad("illegal replaceRefused");
            ghostArbPaid += cost;
            if (address(arb).balance - before != cost) _bad("spare not exactly cost");
            hits["replace"]++;
        } catch {
            if (ok) _bad("legal replaceRefused reverted");
        }
    }

    function finalize(uint256 seed) external {
        uint256 e = _pick(seed, _inCourt);
        if (e == type(uint256).max) return;
        (uint16 primary, uint16 m, uint16 nextSpare) = vault.courts(e);
        BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
        bool ready = true;
        uint256 liable;
        uint256 decided;
        for (uint256 i; i < primary; ++i) {
            uint256 id = sl[_activeSlot(e, i)].disputeId;
            (,, uint256 r, bool ruled) = arb.disputes(id); // the arbitrator's own record
            if (!ruled || (r == 0 && nextSpare < m)) ready = false;
            if (r != 0) decided++;
            if (r == 1) liable++;
        }
        try vault.finalize(e) {
            if (!ready) _bad("finalize before ready");
            (uint256 l, uint256 d) = vault.harmRate(e);
            if (decided == 0) {
                if (l != 1 || d != 1) _bad("all refused must be 1/1");
                allRefused[e] = true;
                hits["all refused"]++;
            } else if (l != liable || d != decided) {
                _bad("harm rate mismatch");
            }
            finalized[e] = true;
            hits["finalize"]++;
        } catch {
            if (ready) _bad("ready finalize reverted");
        }
    }

    /// @dev v0.1 F8: the permissionless escape hatch, sometimes after a long warp so both timeouts occur.
    function expire(uint256 seed, uint256 dt) external {
        uint256 e = _pick(seed, _any);
        if (e == type(uint256).max) return;
        if (dt % 2 == 0) vm.warp(_now() + bound(dt, 0, 40 days));
        BellwetherVault.Epoch memory ep = _ep(e);
        bool live = ep.status == BellwetherVault.Status.Closed || ep.status == BellwetherVault.Status.InCourt;
        bool ok = live
            && ((ep.sampledAt != 0 && _now() >= uint256(ep.sampledAt) + 30 days)
                || (!ep.wordSet && _now() >= uint256(ep.holdbackEnd) + 7 days));
        try vault.expire(e) {
            if (!ok) _bad("illegal expire accepted");
            (uint256 l, uint256 d) = vault.harmRate(e);
            if (l != 1 || d != 1) _bad("expire must be 1/1");
            finalized[e] = true;
            allRefused[e] = true; // fail-safe: the seller gets nothing (invariant 8)
            hits["expire"]++;
        } catch {
            if (ok) _bad("legal expire reverted");
        }
    }

    // ---- actions: money out --------------------------------------------------------------------

    function distribute(uint256 seed, uint256 batch) external {
        uint256 e = _pick(seed, _ruled);
        if (e == type(uint256).max) return;
        batch = bound(batch, 0, 7);
        (uint256 l, uint256 d) = vault.harmRate(e);
        vm.recordLogs();
        try vault.distribute(e, batch) {}
        catch {
            _bad("distribute reverted");
            return;
        }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != BellwetherVault.Refund.selector) continue;
            uint256 idx = uint256(logs[i].topics[2]);
            (uint256 amount, bool pushed) = abi.decode(logs[i].data, (uint256, bool));
            if (++refundCount[e][idx] > 1) _bad("sale refunded twice");
            if (amount > PRICE) _bad("refund > amount paid");
            if (amount != (PRICE * l) / d) _bad("refund != amount*l/d");
            if (!pushed && amount > 0) hits["owed credit"]++;
            ghostRefundSum[e] += amount;
        }
        if (_ep(e).status == BellwetherVault.Status.Settled) hits["distributed"]++;
    }

    function claimOwed(uint256 b) external {
        b = bound(b, 0, NB - 1);
        uint256 amt = vault.owed(buyers[b]);
        bool bl = usdc.isBlacklisted(buyers[b]);
        uint256 before = usdc.balanceOf(buyers[b]);
        vm.prank(buyers[b]);
        try vault.claimOwed() {
            if (amt == 0 || bl) _bad("claimOwed should have reverted");
            if (usdc.balanceOf(buyers[b]) - before != amt) _bad("claimOwed amount");
            hits["claimOwed"]++;
        } catch {
            if (amt != 0 && !bl) _bad("claimOwed reverted");
        }
    }

    function release(uint256 seed) external {
        uint256 e = _pick(seed, _any);
        if (e == type(uint256).max) return;
        BellwetherVault.Epoch memory ep = _ep(e);
        bool ok;
        uint256 amount;
        if (!ep.released) {
            if (ep.status == BellwetherVault.Status.Closed) {
                ok = ep.wordSet && ep.claimant == address(0) && !ep.audited && _now() >= ep.holdbackEnd;
                amount = ep.revenue;
            } else if (ep.status == BellwetherVault.Status.Settled) {
                ok = true;
                amount = ep.revenue - ep.paidOut;
            }
        }
        uint256 before = usdc.balanceOf(seller);
        try vault.release(e) {
            if (!ok) _bad("illegal release (frozen, early, no word or twice)");
            if (usdc.balanceOf(seller) - before != amount) _bad("release amount");
            ghostReleased[e] = amount;
            ghostSellerReceived += amount;
            hits[finalized[e] ? "release after court" : "release no court"]++;
        } catch {
            if (ok) _bad("legal release reverted");
        }
    }

    // ---- action: drive one epoch one legal step forward (deep-state coverage) --------------------

    /// @dev Picks closed epoch `seed % len` and performs its next lifecycle step through the same checked
    ///      actions above (their `_pick` starts at that index, so they act on this epoch).
    function advance(uint256 seed, uint256 aux) external {
        uint256 len = closed.length;
        if (len == 0 || _ep(closed[seed % len]).released) {
            uint256 nb = 1 + (aux % 7); // 1..7 sales: n < k, n == k and n > k + spares all occur
            for (uint256 j; j < nb; ++j) {
                this.buy(aux >> (8 * j));
            }
            if (aux % 4 != 0) this.commit();
            this.close(0);
            return;
        }
        uint256 i = seed % len;
        uint256 e = closed[i];
        BellwetherVault.Epoch memory ep = _ep(e);
        if (ep.status == BellwetherVault.Status.Closed) {
            if (!ep.wordSet) {
                if (reqs[e].length == 0 && ep.claimant == address(0) && aux % 3 == 0 && _now() < ep.holdbackEnd) {
                    this.claim(i, aux);
                } else if (reqs[e].length == 0 || _now() > uint256(ep.requestedAt) + 24 hours) {
                    this.requestVrf(i);
                } else {
                    this.fulfil(i, aux, 0);
                }
            } else if (ep.sampledAt == 0) {
                if (_drawable(e)) {
                    this.draw(i);
                } else if (aux % 3 == 0 && _now() < ep.holdbackEnd) {
                    this.claim(i, aux);
                } else {
                    if (_now() < ep.holdbackEnd) vm.warp(ep.holdbackEnd);
                    this.release(i);
                }
            } else if (aux % 3 == 0) {
                this.disclose(i, aux >> 8, false);
            } else {
                this.fileDisputes(i);
            }
        } else if (ep.status == BellwetherVault.Status.InCourt) {
            (uint16 primary, uint16 m, uint16 nextSpare) = vault.courts(e);
            BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
            for (uint256 s; s < primary; ++s) {
                uint256 id = sl[_activeSlot(e, s)].disputeId;
                (,, uint256 r, bool ruled) = arb.disputes(id);
                if (!ruled) {
                    _rule(id, aux % 3);
                    return;
                }
                if (r == 0 && nextSpare < m) {
                    this.replaceRefused(i, s);
                    return;
                }
            }
            this.finalize(i);
        } else if (ep.status == BellwetherVault.Status.Ruled) {
            this.distribute(i, aux);
        } else {
            this.release(i);
        }
    }

    // ---- actions: environment ------------------------------------------------------------------

    function blacklist(uint256 b, bool flag) external {
        usdc.setBlacklisted(buyers[bound(b, 0, NB - 1)], flag);
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 1e9);
        usdc.mint(address(vault), amount);
        ghostDonations += amount;
    }

    function setCost(uint256 c) external {
        arb.setCost(bound(c, 0, 0.05 ether));
    }

    function warp(uint256 dt) external {
        vm.warp(_now() + bound(dt, 0, 2 days));
    }

    function fundFees(uint256 amount) external {
        vault.fundFees{value: bound(amount, 0, 1 ether)}();
    }

    function withdrawFees(uint256 amount) external {
        amount = bound(amount, 0, vault.feePool() + 1);
        bool ok = vault.courtPending() == 0 && amount <= vault.feePool();
        try vault.withdrawFees(payable(address(0xFEE)), amount) {
            if (!ok) _bad("illegal fee withdrawal");
            ghostWithdrawn += amount;
        } catch {
            if (ok) _bad("legal fee withdrawal reverted");
        }
    }
}
