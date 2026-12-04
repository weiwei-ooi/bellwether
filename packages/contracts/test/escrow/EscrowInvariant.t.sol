// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {BellwetherEscrowVault} from "../../src/escrow/BellwetherEscrowVault.sol";
import {BellwetherEscrowOperator} from "../../src/escrow/BellwetherEscrowOperator.sol";
import {PaymentInfo} from "../../src/escrow/IAuthCaptureEscrow.sol";
import {AuthCaptureEscrow} from "./vendor/commerce-payments/AuthCaptureEscrow.sol";
import {EscrowVaultFixture} from "./utils/EscrowVaultFixture.sol";

/// @notice Drives random sequences on the full escrow stack: authorize (auto-roll), close, VRF, claims, draw,
///         file, rulings (0/1/2), spares, finalize, expire, settle, settleBatch, retryVoid, payer reclaim,
///         blacklisting of buyers and the seller, and time warps up to past every authorizationExpiry.
///         Ghost books: what each settle/retry/reclaim moved, from `preview` before the call.
contract EscrowHandler is EscrowVaultFixture {
    PaymentInfo[] internal all;
    uint256 public totalMinted;
    uint256 public ghostCaptured;
    uint256 public ghostVoided;
    uint256 public ghostReclaimed;
    uint256 public ghostPaid; // Σ price of authorized payments
    uint256 public violations;
    string public lastViolation;
    uint256 public settles;
    uint256 public rulings;

    constructor() {
        setUp();
        BellwetherEscrowVault.Config memory c = _cfg();
        c.k = 3;
        c.spares = 1;
        c.auditBps = 5000;
        c.epochDuration = 1 hours;
        c.holdback = 2 hours;
        vault = _deploy(c);
        vm.deal(address(this), 1_000 ether);
        totalMinted = NB * 1_000e6;
    }

    function count() external view returns (uint256) {
        return all.length;
    }

    function payAt(uint256 i) external view returns (PaymentInfo memory) {
        return all[i];
    }

    function _bad(string memory why) internal {
        violations++;
        lastViolation = why;
    }

    // ---------------------------------------------------------------- actions
    function buy(uint256 seed) external {
        uint256 b = seed % NB;
        if (usdc.isBlacklisted(buyers[b])) return;
        (PaymentInfo memory p,,) = _pay(buyerPks[b], uint256(keccak256(abi.encode(seed, all.length))));
        all.push(p);
        ghostPaid += p.maxAmount;
    }

    function close() external {
        uint256 e = vault.currentEpoch();
        if (vault.salesCount(e) >= vault.k()) {
            vm.prank(seller);
            vault.closeEpoch();
        } else if (block.timestamp >= uint256(vault.epochView(e).openedAt) + vault.epochDuration()) {
            vault.closeEpoch();
        }
    }

    function word(uint256 eSeed, uint256 w) external {
        uint256 cur = vault.currentEpoch();
        if (cur == 0) return;
        uint256 e = eSeed % cur;
        try vault.requestRandomness(e) returns (uint256 req) {
            vrf.fulfill(req, w);
        } catch {}
    }

    function claim(uint256 eSeed, uint256 bSeed) external {
        uint256 cur = vault.currentEpoch();
        if (cur == 0) return;
        uint256 e = eSeed % cur;
        address b = buyers[bSeed % NB];
        uint256 n = vault.salesCount(e);
        uint256 bond = (n < 3 ? n : 3) * COST;
        vm.deal(b, bond);
        vm.prank(b);
        try vault.openClaim{value: bond}(e) {} catch {}
    }

    function drawAndFile(uint256 eSeed) external {
        uint256 cur = vault.currentEpoch();
        if (cur == 0) return;
        uint256 e = eSeed % cur;
        try vault.drawSample(e) {} catch {}
        try vault.fundFees{value: COST * 4}() {} catch {}
        try vault.fileDisputes(e) {} catch {}
    }

    function rule(uint256 eSeed, uint256 bits) external {
        uint256 cur = vault.currentEpoch();
        if (cur == 0) return;
        uint256 e = eSeed % cur;
        if (vault.epochView(e).status != BellwetherEscrowVault.Status.InCourt) return;
        BellwetherEscrowVault.Slot[] memory sl = vault.slotsOf(e);
        for (uint256 i; i < sl.length; ++i) {
            uint256 id = sl[i].disputeId;
            if (!sl[i].filed) continue;
            uint256 r = bits % 3;
            bits /= 3;
            try arb.giveRuling(id, r) {
                rulings++;
            } catch {}
        }
        for (uint256 s; s < 3; ++s) {
            try vault.replaceRefused(e, s) {} catch {}
        }
        try vault.finalize(e) {} catch {}
    }

    function expire(uint256 eSeed) external {
        uint256 cur = vault.currentEpoch();
        if (cur == 0) return;
        try vault.expire(eSeed % cur) {} catch {}
    }

    function _settleOne(PaymentInfo memory p) internal returns (bool) {
        (uint256 c, uint256 r, bool ready) = op.preview(p);
        uint256 sellerBefore = usdc.balanceOf(seller);
        uint256 payerBefore = usdc.balanceOf(p.payer);
        try op.settle(p) {
            settles++;
            if (!ready) {
                // releasable epochs report ready; anything else must have reverted
                _bad("settle succeeded while preview said not ready");
            }
            uint256 gotC = usdc.balanceOf(seller) - sellerBefore;
            uint256 gotR = usdc.balanceOf(p.payer) - payerBefore;
            (, BellwetherEscrowOperator.PayState st) = op.pays(_hashOf(p));
            if (gotC != c) _bad("capture != preview");
            if (st == BellwetherEscrowOperator.PayState.Done && gotR != r) _bad("void != preview");
            if (st == BellwetherEscrowOperator.PayState.VoidPending && gotR != 0) _bad("pending moved money");
            ghostCaptured += gotC;
            ghostVoided += gotR;
            return true;
        } catch {
            return false;
        }
    }

    function settle(uint256 i) external {
        if (all.length == 0) return;
        _settleOne(all[i % all.length]);
    }

    function settleMany(uint256 from) external {
        if (all.length == 0) return;
        for (uint256 j; j < 8 && j < all.length; ++j) {
            _settleOne(all[(from % all.length + j) % all.length]);
        }
    }

    function retryVoid(uint256 i) external {
        if (all.length == 0) return;
        PaymentInfo memory p = all[i % all.length];
        uint256 before = usdc.balanceOf(p.payer);
        try op.retryVoid(p) {
            ghostVoided += usdc.balanceOf(p.payer) - before;
        } catch {}
    }

    function reclaim(uint256 i) external {
        if (all.length == 0) return;
        PaymentInfo memory p = all[i % all.length];
        uint256 before = usdc.balanceOf(p.payer);
        vm.prank(p.payer);
        try escrow.reclaim(_toEscrow(p)) {
            ghostReclaimed += usdc.balanceOf(p.payer) - before;
            if (block.timestamp < p.authorizationExpiry) _bad("reclaim before expiry");
        } catch {}
    }

    function blacklist(uint256 who, bool flag) external {
        address a = who % 5 == 4 ? seller : buyers[who % NB];
        usdc.setBlacklisted(a, flag);
    }

    function warp(uint256 dt) external {
        dt = bound(dt, 1, 12 days);
        vm.warp(block.timestamp + dt);
    }

    // ---------------------------------------------------------------- views for the invariants
    function store() external view returns (address) {
        return _store();
    }

    function hashOf(PaymentInfo memory p) external view returns (bytes32) {
        return _hashOf(p);
    }

    function contracts() external view returns (address, address, address, address) {
        return (address(usdc), address(op), address(vault), address(escrow));
    }

    function buyerAt(uint256 i) external view returns (address) {
        return buyers[i];
    }

    function sellerAddr() external view returns (address) {
        return seller;
    }
}

/// @notice Spec §9.3 invariants for the escrow rail.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 60
/// forge-config: default.invariant.fail-on-revert = true
contract EscrowInvariantTest is Test {
    EscrowHandler internal h;

    function setUp() public {
        h = new EscrowHandler();
        bytes4[] memory sel = new bytes4[](18);
        sel[0] = EscrowHandler.buy.selector;
        sel[1] = EscrowHandler.buy.selector;
        sel[2] = EscrowHandler.buy.selector;
        sel[3] = EscrowHandler.close.selector;
        sel[4] = EscrowHandler.word.selector;
        sel[5] = EscrowHandler.claim.selector;
        sel[6] = EscrowHandler.drawAndFile.selector;
        sel[7] = EscrowHandler.rule.selector;
        sel[8] = EscrowHandler.rule.selector;
        sel[9] = EscrowHandler.expire.selector;
        sel[10] = EscrowHandler.settle.selector;
        sel[11] = EscrowHandler.settleMany.selector;
        sel[12] = EscrowHandler.retryVoid.selector;
        sel[13] = EscrowHandler.reclaim.selector;
        sel[14] = EscrowHandler.blacklist.selector;
        sel[15] = EscrowHandler.warp.selector;
        sel[16] = EscrowHandler.warp.selector;
        sel[17] = EscrowHandler.drawAndFile.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
        targetContract(address(h));
    }

    function _usdc() internal view returns (EscrowLike) {
        (address u,,,) = h.contracts();
        return EscrowLike(u);
    }

    function invariant_handlerModelHolds() public view {
        assertEq(h.violations(), 0, h.lastViolation());
    }

    /// No contract of ours ever holds USDC.
    function invariant_noUsdcInBellwetherContracts() public view {
        (address u, address op, address v,) = h.contracts();
        assertEq(EscrowLike(u).balanceOf(op), 0);
        assertEq(EscrowLike(u).balanceOf(v), 0);
    }

    /// TokenStore balance == Σ capturable; per payment captured + capturable <= price.
    function invariant_storeEqualsSumOfHolds() public view {
        (address u,,, address esc) = h.contracts();
        uint256 sum;
        for (uint256 i; i < h.count(); ++i) {
            PaymentInfo memory p = h.payAt(i);
            (, uint120 cap, uint120 captured) = AuthCaptureEscrow(esc).paymentState(h.hashOf(p));
            assertLe(uint256(cap) + captured, p.maxAmount, "per-payment over-release");
            sum += cap;
        }
        assertEq(EscrowLike(u).balanceOf(h.store()), sum);
    }

    /// Σ paid == captured + voided + reclaimed + still held; the seller got exactly the previewed captures.
    function invariant_conservation() public view {
        EscrowLike u = _usdc();
        uint256 held = u.balanceOf(h.store());
        assertEq(h.ghostPaid(), h.ghostCaptured() + h.ghostVoided() + h.ghostReclaimed() + held, "books");
        assertEq(u.balanceOf(h.sellerAddr()), h.ghostCaptured(), "seller == previewed captures");
        uint256 buyersBal;
        for (uint256 i; i < 4; ++i) {
            buyersBal += u.balanceOf(h.buyerAt(i));
        }
        assertEq(buyersBal + u.balanceOf(h.sellerAddr()) + held, h.totalMinted(), "no USDC created or lost");
    }

    /// The handler can reach settlement through the court (not only through expiry): a scripted run.
    function test_handlerReachesSettlement() public {
        for (uint256 i; i < 6; ++i) {
            h.buy(i);
        }
        h.close();
        h.warp(3 hours);
        h.word(0, 3); // auditBps 5000: word 3 % 10000 < 5000 -> audited
        h.drawAndFile(0);
        h.warp(11 minutes);
        h.drawAndFile(0);
        h.rule(0, 1 + 3 * 2 + 9 * 2); // rulings 1, 2, 2 -> 1/3
        h.settleMany(0);
        assertGt(h.settles(), 0);
        assertGt(h.ghostCaptured(), 0);
        assertGt(h.ghostVoided(), 0);
        invariant_conservation();
        invariant_storeEqualsSumOfHolds();
        assertEq(h.violations(), 0, h.lastViolation());
    }
}

interface EscrowLike {
    function balanceOf(address) external view returns (uint256);
}
