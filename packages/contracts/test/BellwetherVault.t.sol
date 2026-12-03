// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BellwetherVault} from "../src/BellwetherVault.sol";
import {IArbitrableV2} from "../src/interfaces/IArbitrableV2.sol";
import {IArbitratorV2} from "../src/interfaces/IArbitratorV2.sol";
import {IEIP3009} from "../src/interfaces/IEIP3009.sol";
import {ILegacyDisputeRequest} from "../src/interfaces/ILegacyDisputeRequest.sol";
import {VRFV2PlusClient} from "../src/libraries/VRFV2PlusClient.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {MockTemplateRegistry} from "../src/mocks/MockTemplateRegistry.sol";
import {StandardMerkleTree} from "./utils/StandardMerkleTree.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @dev USDC whose transferWithAuthorization accepts the call but moves nothing (TransferMismatch test).
contract NoopUSDC is MockUSDC {
    function transferWithAuthorization(address, address, uint256, uint256, uint256, bytes32, bytes memory)
        external
        pure
        override
    {}
}

/// @dev USDC that re-enters the vault from inside transfer() (invariant 9).
contract ReentrantUSDC is MockUSDC {
    BellwetherVault public target;
    uint256 public attempts;
    uint256 public blocked;

    function arm(BellwetherVault t) external {
        target = t;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (address(target) != address(0) && msg.sender == address(target)) {
            BellwetherVault t = target;
            target = BellwetherVault(address(0)); // one shot per arm
            attempts += 3;
            try t.distribute(0, 100) {}
            catch {
                blocked++;
            }
            try t.claimOwed() {}
            catch {
                blocked++;
            }
            try t.release(0) {}
            catch {
                blocked++;
            }
        }
        return super.transfer(to, value);
    }
}

/// @dev Arbitrator returning the same dispute id twice (DuplicateDisputeId test).
contract DupArbitrator {
    function arbitrationCost(bytes calldata) external pure returns (uint256) {
        return 0;
    }

    function createDispute(uint256, bytes calldata) external payable returns (uint256) {
        return 7;
    }
}

contract NoReceive {}

contract BellwetherVaultTest is VaultFixture {
    bytes32 internal constant TOPIC_5 = keccak256("DisputeRequest(address,uint256,uint256,uint256,string)");
    bytes32 internal constant TOPIC_3 = keccak256("DisputeRequest(address,uint256,uint256)");

    // =========================================================================================
    // ABI / format fixtures
    // =========================================================================================

    function test_disputeRequestTopicsMatchKleros() public pure {
        assertEq(uint256(TOPIC_5) >> 224, 0x8bd32f43);
        assertEq(uint256(TOPIC_3) >> 224, 0xee1017dc);
        assertEq(IArbitrableV2.DisputeRequest.selector, TOPIC_5);
        assertEq(ILegacyDisputeRequest.DisputeRequest.selector, TOPIC_3);
    }

    // Root and proof computed with the OZ JS lib (npm merkle-tree 1.0.8) StandardMerkleTree.of(values,
    // ["address","bytes32","bytes32"]) for values (0x..1001+i, i, 0xabc0+i), i = 1..5.
    function test_merkleHelperMatchesOZJs() public pure {
        bytes32[] memory l = new bytes32[](5);
        for (uint256 i = 1; i <= 5; ++i) {
            // forge-lint: disable-next-line(unsafe-typecast)
            l[i - 1] = StandardMerkleTree.leafHash(address(uint160(0x1000 + i)), bytes32(i), bytes32(0xabc0 + i));
        }
        assertEq(StandardMerkleTree.root(l), 0x5e2a042dc74fd1f0fcc9679a56fc3280cbdf43a91ccbffd54a4495806c3face9);
        bytes32[] memory p = StandardMerkleTree.proof(l, l[2]);
        assertEq(p.length, 3);
        assertEq(p[0], 0x3fd2453884c7681015b0803f3ea2a50ef88574e1ba4b766597a17545576ff59e);
        assertEq(p[1], 0x854e4203da6dae3b81a404c529e249253e90454d7494a40313bfbce2dc03003c);
        assertEq(p[2], 0x8cec26f801a5930a3439d49d1f5ec15cb1ed674304653c8179c7090cfdf5fcfb);
    }

    function test_constructorState() public view {
        assertEq(vault.currentEpoch(), 0);
        assertEq(uint256(_status(0)), uint256(BellwetherVault.Status.Open));
        assertEq(vault.owner(), address(this));
        assertEq(vault.COORDINATOR(), address(vrf));
        assertEq(vault.price(), PRICE);
        assertEq(vault.k(), K);
        assertEq(vault.sellerName(), "Sage Research API");
    }

    // =========================================================================================
    // Full happy path: audited epoch, disclosures, ruling 0 + spares, uneven batches, blacklist
    // =========================================================================================

    // happy-path state shared between stages (avoids stack-too-deep)
    uint256 internal hpE;
    bytes32 internal hpRoot;
    uint256[] internal hpIdx;
    uint256 internal hpArbBefore;

    function test_fullHappyPath() public {
        _hpSellToFile();
        _hpCaseData();
        _hpRulings();
        _hpPayout();
    }

    function _hpSellToFile() internal {
        uint256 n = 11;
        _makeSales(n);
        assertEq(vault.salesCount(0), n);
        assertEq(usdc.balanceOf(address(vault)), n * PRICE);
        bytes32 root = _commit();

        // close, VRF
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        assertEq(vault.currentEpoch(), 1);
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e);
        (,,, uint16 conf, uint32 gasLimit, uint32 numWords, bytes memory extra) = vrf.requests(req);
        assertEq(conf, 3);
        assertEq(gasLimit, 100_000);
        assertEq(numWords, 1);
        assertEq(extra, VRFV2PlusClient._argsToBytes(VRFV2PlusClient.ExtraArgsV1({nativePayment: true})));
        assertTrue(vrf.fulfill(req, 123_456_789)); // through the 100k callback gas limit
        BellwetherVault.Epoch memory ep = vault.epochView(e);
        assertTrue(ep.wordSet);
        assertTrue(ep.audited);
        assertEq(ep.responseRoot, root);
        assertTrue(vault.isAudited(e));
        assertEq(vault.courtPending(), 0); // counted when the sample is drawn

        // release is frozen
        vm.warp(block.timestamp + HOLDBACK);
        vm.expectRevert(BellwetherVault.Frozen.selector);
        vault.release(e);

        // draw: 7 distinct indices < n
        vault.drawSample(e);
        assertEq(vault.courtPending(), 1);
        uint256[] memory idx = vault.sampleIndices(e);
        assertEq(idx.length, K + SPARES);
        _assertDistinct(idx, n);

        // disclose all primary slots and one spare, then file early (all primaries disclosed)
        for (uint256 s; s < K; ++s) {
            _disclose(e, s);
        }
        _disclose(e, K);
        vault.fundFees{value: COST * (K + SPARES)}();
        uint256 arbBefore = address(arb).balance;
        vm.recordLogs();
        uint256 g = gasleft();
        vault.fileDisputes(e);
        g -= gasleft();
        emit log_named_uint("fileDisputes(k=5) gas", g);
        assertLt(g, 10_000_000);
        assertEq(address(arb).balance - arbBefore, K * COST, "exact cost per dispute");
        assertEq(vault.feePool(), SPARES * COST);
        assertTrue(vault.templateLocked());
        _assertDisputeRequestLogs(vm.getRecordedLogs(), K, false);

        hpE = e;
        hpRoot = root;
        hpIdx = idx;
        hpArbBefore = arbBefore;
    }

    function _hpCaseData() internal view {
        uint256 e = hpE;
        uint256[] memory idx = hpIdx;
        bytes32 root = hpRoot;
        // case data for slot 0
        uint256 d0 = _disputeOf(e, 0);
        BellwetherVault.CaseData memory cd = vault.getCaseData(d0);
        assertEq(cd.disclosed, "yes");
        assertEq(cd.amount, "0.020000 USDC");
        assertEq(cd.responseURI, string.concat("/ipfs/", RESP_CID));
        assertEq(cd.agreementURI, string.concat("/ipfs/", CID));
        assertEq(cd.epoch, "0");
        assertEq(cd.sellerName, "Sage Research API");
        assertEq(cd.samplePosition, string.concat("sale ", vm.toString(idx[0] + 1), " of 11, sample slot 1 of 5"));
        assertEq(cd.responseRoot, vm.toString(root));
    }

    function _hpRulings() internal {
        uint256 e = hpE;
        uint256[] memory idx = hpIdx;
        uint256 arbBefore = hpArbBefore;
        uint256 d0 = _disputeOf(e, 0);
        // rulings: slot0 refused twice then 2; slot1 refused, no spare left; slots 2..4 = 1,1,2
        arb.giveRuling(d0, 0);
        vm.expectRevert(BellwetherVault.NotReady.selector);
        vault.finalize(e); // slot 0 refused with spares left (and others unruled)
        arb.setCost(COST * 3); // exact cost read at call time (pool holds 2 × COST)
        vm.expectRevert(BellwetherVault.InsufficientFees.selector);
        vault.replaceRefused(e, 0);
        arb.setCost(COST);
        vault.replaceRefused(e, 0); // files spare slot 5 (already disclosed)
        uint256 dS5 = _disputeOf(e, K);
        assertEq(vault.getCaseData(dS5).disclosed, "yes");
        assertEq(
            vault.getCaseData(dS5).samplePosition,
            string.concat("sale ", vm.toString(idx[K] + 1), " of 11, spare slot 1 of 2")
        );
        arb.giveRuling(dS5, 0);
        _disclose(e, K + 1); // spares disclosable until filed
        vault.replaceRefused(e, 0); // spare slot 6
        uint256 dS6 = _disputeOf(e, K + 1);
        arb.giveRuling(dS6, 2);
        assertEq(vault.feePool(), 0);
        assertEq(address(arb).balance - arbBefore, (K + SPARES) * COST);

        arb.giveRuling(_disputeOf(e, 1), 0);
        vm.expectRevert(BellwetherVault.NoSpareLeft.selector);
        vault.replaceRefused(e, 1);
        arb.giveRuling(_disputeOf(e, 2), 1);
        arb.giveRuling(_disputeOf(e, 3), 1);
        vm.expectRevert(BellwetherVault.NotReady.selector);
        vault.finalize(e); // slot 4 unruled
        arb.giveRuling(_disputeOf(e, 4), 2);

        vault.finalize(e);
        (uint256 liable, uint256 decided) = vault.harmRate(e);
        assertEq(liable, 2);
        assertEq(decided, 4);
        assertEq(vault.courtPending(), 0);
    }

    function _hpPayout() internal {
        uint256 e = hpE;
        uint256 n = 11;
        BellwetherVault.Epoch memory ep;
        // distribute in uneven batches with a blacklisted buyer
        usdc.setBlacklisted(buyers[1], true);
        uint256 b0 = usdc.balanceOf(buyers[0]);
        vault.distribute(e, 3);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.release(e); // not Settled yet
        vault.distribute(e, 1);
        vault.distribute(e, 100);
        assertEq(uint256(_status(e)), uint256(BellwetherVault.Status.Settled));
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.distribute(e, 1); // idempotent

        uint256 refund = PRICE * 2 / 4;
        // buyers 0..3 get sales i%4: buyer0 → i=0,4,8 (3 sales), buyer1 → 1,5,9 (3 sales)
        assertEq(usdc.balanceOf(buyers[0]) - b0, 3 * refund);
        assertEq(vault.owed(buyers[1]), 3 * refund);
        ep = vault.epochView(e);
        assertEq(ep.paidOut, n * refund);

        // release seller remainder
        vault.release(e);
        assertEq(usdc.balanceOf(seller), n * PRICE - n * refund);
        vm.expectRevert(BellwetherVault.AlreadyReleased.selector);
        vault.release(e);

        // blacklisted buyer pulls after unblacklisting
        usdc.setBlacklisted(buyers[1], false);
        uint256 b1 = usdc.balanceOf(buyers[1]);
        vm.prank(buyers[1]);
        vault.claimOwed();
        assertEq(usdc.balanceOf(buyers[1]) - b1, 3 * refund);
        vm.prank(buyers[1]);
        vm.expectRevert(BellwetherVault.NothingOwed.selector);
        vault.claimOwed();

        // invariant 2 / 11: nothing left, books balance
        assertEq(usdc.balanceOf(address(vault)), 0);
        assertEq(vault.accounted(), vault.released() + vault.refunded());
        assertEq(vault.totalOwed(), 0);
    }

    // =========================================================================================
    // Claim path (not audited) and no-court release path
    // =========================================================================================

    function test_claimPath_noDisclosure_allLiable() public {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(6);
        _commit();
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        assertEq(vault.courtPending(), 0);

        // the claim comes before the word (F1: no claim once the sample is public)
        vm.deal(buyers[2], 1 ether);
        vm.prank(buyers[2]);
        vault.openClaim{value: K * COST}(e);
        assertEq(vault.feePool(), K * COST);
        assertEq(vault.courtPending(), 1);
        vm.expectRevert(BellwetherVault.CourtPending.selector);
        vault.withdrawFees(payable(address(this)), 1);
        // with a claim, randomness may be requested before holdbackEnd (after the commit grace)
        vm.warp(block.timestamp + vault.COMMIT_GRACE());
        assertLt(block.timestamp, vault.epochView(e).holdbackEnd);
        vrf.fulfill(vault.requestRandomness(e), 999);
        assertFalse(vault.epochView(e).audited);
        assertEq(vault.courtPending(), 1);

        vault.drawSample(e);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.fileDisputes(e);
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        assertEq(vault.feePool(), 0);
        BellwetherVault.CaseData memory cd = vault.getCaseData(_disputeOf(e, 0));
        assertEq(cd.disclosed, "no");
        assertEq(cd.responseHash, "NOT DISCLOSED");
        assertEq(cd.responseURI, "NOT DISCLOSED");

        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 1);
        }
        vault.finalize(e);
        vault.distribute(e, 6);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 0);
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    function test_noCourt_releaseAfterHoldback() public {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(3);
        uint256 e = vault.currentEpoch();
        vm.prank(signer);
        vault.closeEpoch();

        vm.expectRevert(BellwetherVault.WordNotSet.selector);
        vault.release(e);
        // F1: without a claim the word cannot be requested before holdbackEnd
        vm.warp(block.timestamp + HOLDBACK - 1);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.requestRandomness(e);
        vm.warp(block.timestamp + 1);
        uint256 req = vault.requestRandomness(e);
        vrf.fulfill(req, 5);
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherVault.TooLate.selector);
        vault.openClaim{value: 0}(e);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 3 * PRICE);
        assertEq(uint256(_status(e)), uint256(BellwetherVault.Status.Settled));
        vm.expectRevert(BellwetherVault.AlreadyReleased.selector);
        vault.release(e);
    }

    function test_auditThreshold() public {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 5000;
        vault = _deploy(c);
        _makeSales(1);
        uint256 e0 = _closeAndFulfil(20_000 + 4999);
        assertTrue(vault.epochView(e0).audited);
        _makeSales(1);
        uint256 e1 = _closeAndFulfil(20_000 + 5000);
        assertFalse(vault.epochView(e1).audited);
    }

    function test_allRefused_failSafeFullRefund() public {
        BellwetherVault.Config memory c = _cfg();
        c.spares = 0;
        vault = _deploy(c);
        uint256 e = _toCourt(5);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 0);
        }
        vault.finalize(e);
        (uint256 l, uint256 d) = vault.harmRate(e);
        assertEq(l, 1);
        assertEq(d, 1);
        vault.distribute(e, 10);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 0, "decided==0 never pays the seller");
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    function test_claimOnAuditedEpoch_countedOnce() public {
        _makeSales(5);
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]);
        vault.openClaim{value: K * COST}(e); // bond funds the (later audited) epoch's disputes
        assertEq(vault.courtPending(), 1);
        _warpToVrf(e);
        vrf.fulfill(vault.requestRandomness(e), 3);
        assertTrue(vault.isAudited(e));
        vault.drawSample(e); // claimed and audited: counted once
        assertEq(vault.courtPending(), 1);
        assertEq(vault.epochView(e).claimant, buyers[0]);
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        assertEq(vault.feePool(), 0);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 2);
        }
        vault.finalize(e);
        assertEq(vault.courtPending(), 0);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.finalize(e);
        vault.distribute(e, 5);
        assertEq(vault.epochView(e).paidOut, 0);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 5 * PRICE);
    }

    function test_fewerSalesThanK() public {
        uint256 e = _toCourt(2);
        BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
        assertEq(sl.length, 2);
        (uint16 primary, uint16 m,) = vault.courts(e);
        assertEq(primary, 2);
        assertEq(m, 2);
        arb.giveRuling(_disputeOf(e, 0), 1);
        arb.giveRuling(_disputeOf(e, 1), 2);
        vault.finalize(e);
        vault.distribute(e, 1);
        vault.distribute(e, 1);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), PRICE);
    }

    function test_legacyDisputeRequest() public {
        BellwetherVault.Config memory c = _cfg();
        c.legacyDisputeRequest = true;
        vault = _deploy(c);
        vault.setTemplateId(9);
        _makeSales(5);
        _commit();
        uint256 e = _closeAndFulfil(1);
        vault.drawSample(e);
        vault.fundFees{value: COST * K}();
        vm.warp(block.timestamp + WINDOW);
        vm.recordLogs();
        vault.fileDisputes(e);
        _assertDisputeRequestLogs(vm.getRecordedLogs(), K, true);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 2);
        }
        vault.finalize(e);
        vault.distribute(e, 5);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 5 * PRICE);
    }

    function test_templateRegistryMock() public {
        MockTemplateRegistry reg = new MockTemplateRegistry();
        assertEq(reg.setDisputeTemplate("", "{}", "[]"), 0);
        assertEq(reg.setDisputeTemplate("", "{}", "[]"), 1);
    }

    // =========================================================================================
    // Gas
    // =========================================================================================

    function test_ruleGasUnder100k() public {
        uint256 e = _toCourt(5);
        uint256 id = _disputeOf(e, 3);
        vm.cool(address(vault)); // measure with cold storage, as in a real keeper tx
        vm.prank(address(arb));
        uint256 g = gasleft();
        vault.rule(id, 1);
        g -= gasleft();
        emit log_named_uint("rule() gas", g);
        assertLt(g, 100_000);
    }

    function test_fulfilGasUnder100k() public {
        _makeSales(1);
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e);
        uint256[] memory w = new uint256[](1);
        w[0] = 1;
        vm.cool(address(vault));
        vm.prank(address(vrf));
        uint256 g = gasleft();
        vault.rawFulfillRandomWords(req, w);
        g -= gasleft();
        emit log_named_uint("rawFulfillRandomWords gas", g);
        assertLt(g, 100_000);
    }

    // =========================================================================================
    // Constructor / owner negatives
    // =========================================================================================

    function test_revert_constructor() public {
        BellwetherVault.Config memory c = _cfg();
        c.price = 0;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.price = uint256(type(uint96).max) + 1;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.auditBps = 10_001;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.k = 0;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.seller = address(0);
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.epochDuration = 0;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.agreementCid = "Qm/../evil";
        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.agreementCid = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbd"; // 45 chars
        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.sellerName = "{{evil}}";
        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.sellerName = "";
        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
        new BellwetherVault(c);
        c = _cfg();
        c.sellerName = "Sage Research API Sage Research API Sage1"; // 41
        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
        new BellwetherVault(c);
    }

    function test_revert_setTemplateId() public {
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, seller));
        vault.setTemplateId(1);
        vault.setTemplateId(3);
        assertEq(vault.templateId(), 3);
        _toCourt(5);
        vm.expectRevert(BellwetherVault.TemplateLocked.selector);
        vault.setTemplateId(4);
    }

    function test_withdrawFees() public {
        vault.fundFees{value: 1 ether}();
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, seller));
        vault.withdrawFees(payable(seller), 1);
        vm.expectRevert(BellwetherVault.InsufficientFees.selector);
        vault.withdrawFees(payable(seller), 2 ether);
        address nr = address(new NoReceive());
        vm.expectRevert(BellwetherVault.EthTransferFailed.selector);
        vault.withdrawFees(payable(nr), 1);
        vault.withdrawFees(payable(seller), 0.4 ether);
        assertEq(seller.balance, 0.4 ether);
        assertEq(vault.feePool(), 0.6 ether);
    }

    function test_ownable2Step() public {
        vault.transferOwnership(seller);
        assertEq(vault.owner(), address(this));
        vm.prank(seller);
        vault.acceptOwnership();
        assertEq(vault.owner(), seller);
    }

    // =========================================================================================
    // Sales negatives
    // =========================================================================================

    function test_revert_settleX402() public {
        bytes32 nonce = keccak256("n");
        uint256 vb = 1_000_000 + 1 hours; // literal: via-IR may re-read block.timestamp after vm.warp
        bytes memory sig = _sign3009(buyerPks[0], buyers[0], address(vault), PRICE, vb, nonce);

        vm.expectRevert(BellwetherVault.WrongPrice.selector);
        vault.settleX402(buyers[0], PRICE + 1, 0, vb, nonce, sig);

        vm.expectRevert(BellwetherVault.ForbiddenPayer.selector);
        vault.settleX402(seller, PRICE, 0, vb, nonce, sig);
        vm.expectRevert(BellwetherVault.ForbiddenPayer.selector);
        vault.settleX402(signer, PRICE, 0, vb, nonce, sig);
        vm.expectRevert(BellwetherVault.ForbiddenPayer.selector);
        vault.settleX402(address(vault), PRICE, 0, vb, nonce, sig);

        // bad signature (signed by another buyer)
        bytes memory bad = _sign3009(buyerPks[1], buyers[0], address(vault), PRICE, vb, nonce);
        vm.expectRevert("FiatTokenV2: invalid signature");
        vault.settleX402(buyers[0], PRICE, 0, vb, nonce, bad);
        // expired
        vm.warp(vb);
        vm.expectRevert("FiatTokenV2: authorization is expired");
        vault.settleX402(buyers[0], PRICE, 0, vb, nonce, sig);
        vm.warp(vb - 1);

        vault.settleX402(buyers[0], PRICE, 0, vb, nonce, sig);
        (uint128 ep, uint128 ip1) = vault.saleOf(buyers[0], nonce);
        assertEq(ep, 0);
        assertEq(ip1, 1);
        assertTrue(vault.isBuyer(0, buyers[0]));
        assertTrue(usdc.authorizationState(buyers[0], nonce));
        vm.expectRevert(BellwetherVault.DuplicateSale.selector);
        vault.settleX402(buyers[0], PRICE, 0, vb, nonce, sig);

        // after close: same nonce is still rejected (USDC nonce + saleOf), new sales go to epoch 1
        vm.prank(seller);
        vault.closeEpoch();
        vm.expectRevert(BellwetherVault.DuplicateSale.selector);
        vault.settleX402(buyers[0], PRICE, 0, vb, nonce, sig);
        _buy(0, keccak256("n2"));
        (ep,) = vault.saleOf(buyers[0], keccak256("n2"));
        assertEq(ep, 1);
        assertEq(vault.salesCount(0), 1);
    }

    function test_revert_settleX402_transferMismatch() public {
        NoopUSDC noop = new NoopUSDC();
        BellwetherVault.Config memory c = _cfg();
        c.usdc = IEIP3009(address(noop));
        BellwetherVault v = new BellwetherVault(c);
        vm.expectRevert(BellwetherVault.TransferMismatch.selector);
        v.settleX402(buyers[0], PRICE, 0, block.timestamp + 1, bytes32(0), "");
    }

    function test_revert_commitResponses() public {
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherVault.NotSellerOrSigner.selector);
        vault.commitResponses(0, bytes32(uint256(1)));
        vm.prank(seller);
        vault.commitResponses(0, bytes32(uint256(1)));
        vm.prank(signer);
        vault.commitResponses(0, bytes32(uint256(2)));
        assertEq(vault.epochView(0).responseRoot, bytes32(uint256(2)));
    }

    function test_closeEpoch_rules() public {
        // seller cannot close an empty epoch early; stranger cannot close early
        vm.prank(seller);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.closeEpoch();
        _makeSales(1);
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.closeEpoch();
        // anyone after duration
        vm.warp(block.timestamp + EPOCH);
        vm.prank(buyers[0]);
        vault.closeEpoch();
        BellwetherVault.Epoch memory ep = vault.epochView(0);
        assertEq(uint256(ep.status), uint256(BellwetherVault.Status.Closed));
        assertEq(ep.holdbackEnd, ep.closedAt + HOLDBACK);
        // empty epoch closed after duration is Settled immediately
        vm.warp(block.timestamp + EPOCH);
        vault.closeEpoch();
        assertEq(uint256(_status(1)), uint256(BellwetherVault.Status.Settled));
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.requestRandomness(1);
        vm.expectRevert(BellwetherVault.AlreadyReleased.selector);
        vault.release(1);
        assertEq(uint256(_status(2)), uint256(BellwetherVault.Status.Open));
    }

    // =========================================================================================
    // Randomness negatives
    // =========================================================================================

    function test_revert_requestRandomness() public {
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.requestRandomness(0); // still open
        _makeSales(2);
        vm.prank(seller);
        vault.closeEpoch();
        _warpToVrf(0);
        uint256 r1 = vault.requestRandomness(0);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.requestRandomness(0);
        vm.warp(block.timestamp + 24 hours);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.requestRandomness(0); // must be > 24 h
        vm.warp(block.timestamp + 1);
        uint256 r2 = vault.requestRandomness(0);
        assertTrue(r2 != r1);
        // stale fulfilment ignored
        vrf.fulfill(r1, 11);
        assertFalse(vault.epochView(0).wordSet);
        vrf.fulfill(r2, 22);
        assertEq(vault.epochView(0).word, 22);
        // repeated fulfilment ignored
        vrf.fulfill(r2, 33);
        assertEq(vault.epochView(0).word, 22);
        vm.expectRevert(BellwetherVault.AlreadySet.selector);
        vault.requestRandomness(0);
    }

    function test_rawFulfill_guards() public {
        uint256[] memory w = new uint256[](1);
        w[0] = 5;
        vm.expectRevert(BellwetherVault.NotCoordinator.selector);
        vault.rawFulfillRandomWords(1, w);
        // unknown request id ignored, empty words ignored
        vrf.fulfillRaw(address(vault), 999, w);
        _makeSales(1);
        vm.prank(seller);
        vault.closeEpoch();
        _warpToVrf(0);
        uint256 r = vault.requestRandomness(0);
        vrf.fulfillRaw(address(vault), r, new uint256[](0));
        assertFalse(vault.epochView(0).wordSet);
        // word 0 is a valid word
        w[0] = 0;
        vrf.fulfillRaw(address(vault), r, w);
        assertTrue(vault.epochView(0).wordSet);
        assertTrue(vault.epochView(0).audited);
    }

    function test_revert_sampleIndices_wordNotSet() public {
        vm.expectRevert(BellwetherVault.WordNotSet.selector);
        vault.sampleIndices(0);
    }

    function testFuzz_sampleDistinct(uint256 word, uint8 n8, uint8 want8) public view {
        uint256 n = bound(n8, 1, 200);
        uint256 want = bound(want8, 1, 40);
        uint256[] memory idx = vault.computeSample(word, n, want);
        assertEq(idx.length, n < want ? n : want);
        _assertDistinct(idx, n);
        // pure function of (word, n)
        uint256[] memory again = vault.computeSample(word, n, want);
        assertEq(keccak256(abi.encode(idx)), keccak256(abi.encode(again)));
    }

    // =========================================================================================
    // Claim / draw negatives
    // =========================================================================================

    function test_revert_openClaim() public {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(4);
        vm.deal(buyers[0], 1 ether);
        vm.deal(buyers[1], 1 ether);
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.openClaim{value: K * COST}(0);
        vm.prank(seller);
        vault.closeEpoch();
        vm.prank(relayer);
        vm.expectRevert(BellwetherVault.NotBuyer.selector);
        vault.openClaim{value: 0}(0);
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherVault.WrongBond.selector);
        vault.openClaim{value: K * COST - 1}(0);
        // claim before the word is known is allowed
        vm.prank(buyers[0]);
        vault.openClaim{value: K * COST}(0);
        vm.prank(buyers[1]);
        vm.expectRevert(BellwetherVault.AlreadyClaimed.selector);
        vault.openClaim{value: K * COST}(0);
        assertEq(vault.courtPending(), 1);
        // later word that is not audited keeps the claim; release stays frozen
        _warpToVrf(0);
        uint256 r = vault.requestRandomness(0);
        vrf.fulfill(r, 1);
        assertEq(vault.courtPending(), 1);
        vm.warp(block.timestamp + HOLDBACK);
        vm.expectRevert(BellwetherVault.Frozen.selector);
        vault.release(0);
    }

    function test_revert_drawSample() public {
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.drawSample(0);
        _makeSales(3);
        vm.prank(seller);
        vault.closeEpoch();
        vm.expectRevert(BellwetherVault.WordNotSet.selector);
        vault.drawSample(0);
        _warpToVrf(0);
        uint256 r = vault.requestRandomness(0);
        vrf.fulfill(r, 3);
        vault.drawSample(0);
        vm.expectRevert(BellwetherVault.AlreadySet.selector);
        vault.drawSample(0);
    }

    // =========================================================================================
    // Disclose negatives
    // =========================================================================================

    function test_revert_disclose() public {
        _makeSales(6);
        _commit();
        uint256 e = vault.currentEpoch();
        vm.startPrank(seller); // F1: disclose is seller- or signer-only
        vault.closeEpoch();
        bytes32[] memory none;
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.disclose(e, 0, bytes32(0), RESP_CID, "", none);
        _warpToVrf(e);
        vrf.fulfill(vault.requestRandomness(e), 77);
        vault.drawSample(e);

        vm.expectRevert(BellwetherVault.BadSlot.selector);
        vault.disclose(e, K + SPARES, bytes32(0), RESP_CID, "", none);

        BellwetherVault.SaleEntry memory s = _saleAtSlot(e, 0);
        bytes32 rh = respOf[s.nonce];
        bytes32[] memory p = StandardMerkleTree.proof(leaves, StandardMerkleTree.leafHash(s.buyer, s.nonce, rh));
        bytes memory sig = _receiptSig(s.buyer, s.nonce, rh);

        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
        vault.disclose(e, 0, rh, "bad/cid", sig, p);

        // signature by a non-signer
        {
            (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(buyerPks[0], vault.receiptDigest(s.buyer, s.nonce, rh));
            bytes memory badSig = abi.encodePacked(rr, ss, v);
            vm.expectRevert(BellwetherVault.BadSignature.selector);
            vault.disclose(e, 0, rh, RESP_CID, badSig, p);
        }

        // signer signed a different response than the committed one: proof fails
        {
            bytes32 other = keccak256("other response");
            bytes memory otherSig = _receiptSig(s.buyer, s.nonce, other);
            vm.expectRevert(BellwetherVault.BadProof.selector);
            vault.disclose(e, 0, other, RESP_CID, otherSig, p);
        }

        // proof for another slot's sale
        {
            BellwetherVault.SaleEntry memory s1 = _saleAtSlot(e, 1);
            bytes32[] memory p1 =
                StandardMerkleTree.proof(leaves, StandardMerkleTree.leafHash(s1.buyer, s1.nonce, respOf[s1.nonce]));
            vm.expectRevert(BellwetherVault.BadProof.selector);
            vault.disclose(e, 0, rh, RESP_CID, sig, p1);
        }

        vault.disclose(e, 0, rh, RESP_CID, sig, p);
        vm.expectRevert(BellwetherVault.AlreadySet.selector);
        vault.disclose(e, 0, rh, RESP_CID, sig, p);
        vm.stopPrank();
    }

    function test_revert_disclose_afterFiled() public {
        _makeSales(6);
        _commit();
        uint256 e = _closeAndFulfil(77);
        vault.drawSample(e);
        _disclose(e, 0);
        vault.fundFees{value: K * COST}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        BellwetherVault.SaleEntry memory s2 = _saleAtSlot(e, 1);
        bytes32 rh2 = respOf[s2.nonce];
        bytes32[] memory p2 = StandardMerkleTree.proof(leaves, StandardMerkleTree.leafHash(s2.buyer, s2.nonce, rh2));
        bytes memory sig2 = _receiptSig(s2.buyer, s2.nonce, rh2);
        vm.prank(seller);
        vm.expectRevert(BellwetherVault.AlreadyFiled.selector);
        vault.disclose(e, 1, rh2, RESP_CID, sig2, p2);
        _disclose(e, K); // spare still disclosable
    }

    function test_revert_disclose_noRoot() public {
        _makeSales(3);
        uint256 e = _closeAndFulfil(1);
        vault.drawSample(e);
        BellwetherVault.SaleEntry memory s = _saleAtSlot(e, 0);
        bytes32[] memory none;
        bytes memory sig = _receiptSig(s.buyer, s.nonce, respOf[s.nonce]);
        vm.prank(seller);
        vm.expectRevert(BellwetherVault.NoRoot.selector);
        vault.disclose(e, 0, respOf[s.nonce], RESP_CID, sig, none);
        vault.fundFees{value: K * COST}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        assertEq(vault.getCaseData(_disputeOf(e, 0)).responseRoot, "none committed");
    }

    // =========================================================================================
    // File / rule / replace / finalize negatives
    // =========================================================================================

    function test_revert_fileDisputes() public {
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.fileDisputes(0);
        _makeSales(5);
        _commit();
        uint256 e = _closeAndFulfil(4);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.fileDisputes(e); // not sampled
        vault.drawSample(e);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.fileDisputes(e);
        vm.warp(block.timestamp + WINDOW);
        vault.fundFees{value: K * COST - 1}();
        vm.expectRevert(BellwetherVault.InsufficientFees.selector);
        vault.fileDisputes(e);
        vault.fundFees{value: 1}();
        vault.fileDisputes(e);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.fileDisputes(e);
    }

    function test_revert_duplicateDisputeId() public {
        DupArbitrator dup = new DupArbitrator();
        BellwetherVault.Config memory c = _cfg();
        c.arbitrator = IArbitratorV2(address(dup));
        vault = _deploy(c);
        _makeSales(5);
        uint256 e = _closeAndFulfil(1);
        vault.drawSample(e);
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(BellwetherVault.DuplicateDisputeId.selector);
        vault.fileDisputes(e);
    }

    function test_revert_rule() public {
        uint256 e = _toCourt(5);
        uint256 id = _disputeOf(e, 0);
        vm.expectRevert(BellwetherVault.NotArbitrator.selector);
        vault.rule(id, 1);
        vm.startPrank(address(arb));
        vm.expectRevert(BellwetherVault.UnknownDispute.selector);
        vault.rule(12_345, 1);
        vm.expectRevert(BellwetherVault.InvalidRuling.selector);
        vault.rule(id, 3);
        vault.rule(id, 2);
        vm.expectRevert(BellwetherVault.AlreadyRuled.selector);
        vault.rule(id, 1);
        vm.stopPrank();
        (,,, bool ruled, uint8 ruling) = vault.disputes(id);
        assertTrue(ruled);
        assertEq(ruling, 2);
        BellwetherVault.DisputeInfo memory info = vault.disputeInfo(id);
        assertTrue(info.primary);
        assertEq(info.ruling, 2);
        vm.expectRevert(BellwetherVault.UnknownDispute.selector);
        vault.disputeInfo(12_345);
        vm.expectRevert(BellwetherVault.UnknownDispute.selector);
        vault.getCaseData(12_345);
    }

    function test_revert_replaceRefused() public {
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.replaceRefused(0, 0);
        uint256 e = _toCourt(8);
        vm.expectRevert(BellwetherVault.BadSlot.selector);
        vault.replaceRefused(e, K);
        vm.expectRevert(BellwetherVault.NotRefused.selector);
        vault.replaceRefused(e, 0); // unruled
        arb.giveRuling(_disputeOf(e, 0), 1);
        vm.expectRevert(BellwetherVault.NotRefused.selector);
        vault.replaceRefused(e, 0); // ruled 1
    }

    function test_revert_finalize_and_distribute_status() public {
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.finalize(0);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.distribute(0, 1);
        uint256 e = _toCourt(5);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.distribute(e, 1);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.release(e); // InCourt
        vm.expectRevert(BellwetherVault.NotReady.selector);
        vault.finalize(e);
    }

    // =========================================================================================
    // Money-out edge cases
    // =========================================================================================

    function test_distribute_falseReturnCreditsOwed() public {
        uint256 e = _toCourt(5);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 1);
        }
        vault.finalize(e);
        usdc.setReturnFalse(true);
        vault.distribute(e, 5);
        usdc.setReturnFalse(false);
        assertEq(vault.totalOwed(), 5 * PRICE);
        assertEq(vault.owed(buyers[0]), 2 * PRICE); // sales 0 and 4
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 0);
        assertEq(usdc.balanceOf(address(vault)), 5 * PRICE);
        vm.prank(buyers[0]);
        vault.claimOwed();
        assertEq(vault.totalOwed(), 3 * PRICE);
    }

    function test_surplusNeverPaidToSeller() public {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(2);
        usdc.mint(address(vault), 777); // donation
        assertEq(vault.surplus(), 777);
        uint256 e = _closeAndFulfil(1);
        vm.warp(block.timestamp + HOLDBACK);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 2 * PRICE);
        assertEq(usdc.balanceOf(address(vault)), 777);
        assertEq(vault.surplus(), 777);
    }

    function test_reentrancyChangesNothing() public {
        ReentrantUSDC r = new ReentrantUSDC();
        usdc = r;
        for (uint256 i; i < NB; ++i) {
            usdc.mint(buyers[i], 1_000e6);
        }
        BellwetherVault.Config memory c = _cfg();
        c.usdc = IEIP3009(address(r));
        vault = _deploy(c);
        uint256 e = _toCourt(5);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), s < 2 ? 1 : 2);
        }
        vault.finalize(e);
        r.arm(vault);
        vault.distribute(e, 5);
        assertEq(r.attempts(), 3);
        assertEq(r.blocked(), 3);
        assertEq(vault.epochView(e).paidOut, 5 * (PRICE * 2 / 5));
        r.arm(vault);
        vault.release(e);
        assertEq(r.blocked(), 6);
        assertEq(usdc.balanceOf(seller), 5 * PRICE - 5 * (PRICE * 2 / 5));
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    /// Invariants 1, 3, 11: Σ paidOut + seller remainder == revenue, each refund ≤ amount, any batch size.
    function testFuzz_conservation(uint8 n8, uint8 rulingBits, uint8 batch8) public {
        uint256 n = bound(n8, 1, 16);
        uint256 batch = bound(batch8, 1, 7);
        uint256 e = _toCourt(n);
        (uint16 primary,,) = vault.courts(e);
        uint256 liable;
        for (uint256 s; s < primary; ++s) {
            uint256 ruling = ((rulingBits >> s) & 1) == 1 ? 1 : 2;
            if (ruling == 1) liable++;
            arb.giveRuling(_disputeOf(e, s), ruling);
        }
        vault.finalize(e);
        (uint256 l, uint256 d) = vault.harmRate(e);
        assertEq(l, liable);
        assertEq(d, primary);
        while (_status(e) == BellwetherVault.Status.Ruled) {
            vault.distribute(e, batch);
        }
        vault.release(e);
        BellwetherVault.Epoch memory ep = vault.epochView(e);
        assertLe(ep.paidOut, ep.revenue);
        assertEq(ep.paidOut, n * (PRICE * l / d));
        assertEq(usdc.balanceOf(seller) + ep.paidOut, ep.revenue);
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    // =========================================================================================
    // helpers
    // =========================================================================================

    function _assertDistinct(uint256[] memory idx, uint256 n) internal pure {
        for (uint256 i; i < idx.length; ++i) {
            assertLt(idx[i], n);
            for (uint256 j = i + 1; j < idx.length; ++j) {
                assertTrue(idx[i] != idx[j], "duplicate index");
            }
        }
    }

    function _assertDisputeRequestLogs(Vm.Log[] memory logs, uint256 expected, bool legacy) internal view {
        uint256 c5;
        uint256 c3;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(vault)) continue;
            if (logs[i].topics[0] == TOPIC_5) {
                c5++;
                assertEq(logs[i].topics[1], bytes32(uint256(uint160(address(arb)))));
                (uint256 ext, uint256 tpl, string memory uri) = abi.decode(logs[i].data, (uint256, uint256, string));
                assertEq(ext, uint256(logs[i].topics[2]), "externalDisputeID == core id");
                assertEq(tpl, vault.templateId());
                assertEq(bytes(uri).length, 0);
            } else if (logs[i].topics[0] == TOPIC_3) {
                c3++;
                assertEq(abi.decode(logs[i].data, (uint256)), vault.templateId());
            }
        }
        assertEq(c5, legacy ? 0 : expected);
        assertEq(c3, legacy ? expected : 0);
    }

    receive() external payable {}
}
