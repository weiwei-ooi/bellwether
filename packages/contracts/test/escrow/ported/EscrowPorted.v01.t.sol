// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Ported to the escrow rail (docs/spec/escrow-rail.md §9.2) from test/BellwetherVault.v01.t.sol by a mechanical transform:
// BellwetherVault -> BellwetherEscrowVault, VaultFixture -> EscrowVaultFixture (every sale is a real escrowed
// auth-capture payment through BellwetherEscrowOperator), vault.distribute/release -> operator settle helpers,
// vault USDC balance -> the operator TokenStore balance. Tests of v0-only money code are dropped (listed in
// test/escrow/ported/README.md); edits beyond the transform are marked "escrow:".

import {BellwetherEscrowVault} from "../../../src/escrow/BellwetherEscrowVault.sol";
import {EscrowVaultFixture} from "../utils/EscrowVaultFixture.sol";

/// @notice Regression tests for the v0.1 findings (docs/security/w1-review.md, "v0.1 findings"):
///         F8 escape hatch, F7 micro-epochs, F2 template, F5 withdrawFees gap, F4 claim bond.
contract EscrowPortedV01Test is EscrowVaultFixture {
    receive() external payable {}

    function _noAudit() internal {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
    }

    function _refundedAll(uint256 e, uint256 n) internal {
        uint256 sellerBefore = usdc.balanceOf(seller);
        _distribute(e, n);
        assertEq(_paidOut(e), n * PRICE, "full refund");
        _release(e);
        assertEq(usdc.balanceOf(seller), sellerBefore, "seller gets nothing");
    }

    // =========================================================================================
    // F8 (T10): permissionless expire() after COURT_TIMEOUT (sample drawn) or VRF_TIMEOUT (no word)
    // =========================================================================================

    function test_F8_expireAfterCourtTimeout_lateRuleChangesNothing() public {
        uint256 n = 9;
        uint256 e = _toCourt(n); // audited, filed, nothing ruled
        uint256 sampledAt = vault.epochView(e).sampledAt;
        arb.giveRuling(_disputeOf(e, 0), 2); // one ruling arrives; the court then stalls
        assertEq(vault.courtPending(), 1);
        vm.expectRevert(BellwetherEscrowVault.CourtPending.selector);
        vault.withdrawFees(payable(address(this)), 1);

        vm.warp(sampledAt + vault.COURT_TIMEOUT() - 1);
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.expire(e);
        vm.warp(sampledAt + vault.COURT_TIMEOUT());
        vm.expectEmit(address(vault));
        emit BellwetherEscrowVault.Expired(e);
        vm.expectEmit(address(vault));
        emit BellwetherEscrowVault.Finalized(e, 1, 1);
        vm.prank(makeAddr("anyone"));
        vault.expire(e);

        assertEq(uint256(_status(e)), uint256(BellwetherEscrowVault.Status.Ruled));
        (uint256 liable, uint256 decided) = vault.harmRate(e);
        assertEq(liable, 1);
        assertEq(decided, 1);
        assertEq(vault.courtPending(), 0);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.expire(e);

        // late rulings are stored (Kleros' keeper must not see a revert) but change nothing
        for (uint256 s = 1; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 2);
        }
        (, uint16 slot,, bool ruled, uint8 ruling) = vault.disputes(_disputeOf(e, 1));
        assertEq(slot, 1);
        assertTrue(ruled);
        assertEq(ruling, 2);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.finalize(e);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.replaceRefused(e, 0);
        (liable, decided) = vault.harmRate(e);
        assertEq(liable * 1000 + decided, 1001);

        // withdrawFees is no longer blocked forever
        vault.withdrawFees(payable(address(this)), vault.feePool());
        _refundedAll(e, n);
    }

    function test_F8_expireSampledButNeverFiled() public {
        _makeSales(6);
        _commit();
        uint256 e = _closeAndFulfil(7); // audited
        vault.drawSample(e); // no fees: fileDisputes would revert InsufficientFees
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(BellwetherEscrowVault.InsufficientFees.selector);
        vault.fileDisputes(e);
        vm.warp(vault.epochView(e).sampledAt + vault.COURT_TIMEOUT());
        vault.expire(e);
        assertEq(vault.courtPending(), 0);
        _refundedAll(e, 6);
    }

    function test_F8_expireAfterVrfTimeout_claimed() public {
        _noAudit();
        _makeSales(6);
        uint256 e = vault.currentEpoch();
        _sellerClose();
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]);
        vault.openClaim{value: K * COST}(e);
        assertEq(vault.courtPending(), 1);
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e); // never fulfilled
        uint256 deadline = uint256(vault.epochView(e).holdbackEnd) + vault.VRF_TIMEOUT();
        vm.warp(deadline - 1);
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.expire(e);
        vm.warp(deadline);
        vault.expire(e);
        assertEq(vault.courtPending(), 0);
        // a late word is ignored: the epoch is no longer Closed
        assertTrue(vrf.fulfill(req, 1));
        assertFalse(vault.epochView(e).wordSet);
        vault.withdrawFees(payable(address(this)), K * COST);
        _refundedAll(e, 6);
    }

    function test_F8_expireAfterVrfTimeout_unclaimedLateAuditedWordIgnored() public {
        _makeSales(5); // auditBps = 10000: any word is audited
        uint256 e = vault.currentEpoch();
        _sellerClose();
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e);
        vm.warp(uint256(vault.epochView(e).holdbackEnd) + vault.VRF_TIMEOUT());
        vault.expire(e);
        assertEq(vault.courtPending(), 0); // was never counted: nothing underflows
        assertTrue(vrf.fulfill(req, 3)); // audited, unclaimed: would have counted on a Closed epoch
        assertEq(vault.courtPending(), 0, "late audited word must not block withdrawFees");
        _refundedAll(e, 5);
    }

    /// @dev The VRF timeout counts from holdbackEnd, so a claim opened late in a long holdback cannot be
    ///      followed by an immediate expire (that would skip the court and refund everybody).
    function test_F8_lateClaimCannotExpireAtOnce() public {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.auditBps = 0;
        c.holdback = 30 days;
        vault = _deploy(c);
        _makeSales(5);
        uint256 e = vault.currentEpoch();
        _sellerClose();
        BellwetherEscrowVault.Epoch memory ep = vault.epochView(e);
        vm.warp(ep.holdbackEnd - 1);
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]);
        vault.openClaim{value: K * COST}(e);
        assertGt(block.timestamp, uint256(ep.closedAt) + vault.VRF_TIMEOUT());
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.expire(e);
    }

    function test_F8_expireGuards() public {
        _noAudit();
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.expire(0); // Open
        _makeSales(5);
        uint256 e = _closeAndFulfil(1); // word set, not audited, no claim: the release path
        vm.warp(block.timestamp + 30 days); // escrow: 400 days would pass the payments' authorizationExpiry
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.expire(e);
        _release(e);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.expire(e); // Settled
        assertEq(usdc.balanceOf(seller), 5 * PRICE);
    }

    // =========================================================================================
    // F7: the seller/signer may close early only with at least k sales
    // =========================================================================================

    function test_F7_partyEarlyCloseNeedsKSales() public {
        _makeSales(K - 1);
        vm.prank(seller);
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.closeEpoch();
        vm.prank(signer);
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.closeEpoch();
        _buy(0, keccak256("kth"));
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.closeEpoch(); // strangers still wait for epochDuration
        vm.prank(signer);
        vault.closeEpoch(); // n == k
        assertEq(vault.currentEpoch(), 1);

        // below k, anyone (the seller included) may close once epochDuration has passed
        _makeSales(1);
        vm.warp(block.timestamp + EPOCH);
        vm.prank(seller);
        vault.closeEpoch();
        assertEq(uint256(_status(1)), uint256(BellwetherEscrowVault.Status.Closed));
    }

    // =========================================================================================
    // F2: no dispute is filed before setTemplateId
    // =========================================================================================

    function test_F2_fileDisputesNeedsTemplate() public {
        vault = _deployNoTemplate(_cfg()); // escrow: vault + operator, no setTemplateId
        assertFalse(vault.templateSet());
        _makeSales(6);
        _commit();
        uint256 e = _closeAndFulfil(7);
        vault.drawSample(e);
        vault.fundFees{value: COST * (K + SPARES)}();
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(BellwetherEscrowVault.TemplateNotSet.selector);
        vault.fileDisputes(e);
        assertFalse(vault.templateLocked());
        vault.setTemplateId(0); // 0 is a valid registry id: the flag, not the value, gates filing
        assertTrue(vault.templateSet());
        vault.fileDisputes(e);
        assertEq(uint256(_status(e)), uint256(BellwetherEscrowVault.Status.InCourt));
        // replaceRefused files through the same guarded path
        arb.giveRuling(_disputeOf(e, 0), 0);
        vault.replaceRefused(e, 0);
    }

    // =========================================================================================
    // F5: withdrawFees blocked from the moment an audited word is known (no gap before drawSample)
    // =========================================================================================

    function test_F5_withdrawBlockedBetweenWordAndDraw() public {
        vault.fundFees{value: 1 ether}();
        _makeSales(6);
        _commit();
        uint256 e = _closeAndFulfil(7); // audited, unclaimed, sample not drawn yet
        assertEq(vault.courtPending(), 1);
        vm.expectRevert(BellwetherEscrowVault.CourtPending.selector);
        vault.withdrawFees(payable(address(this)), 1 ether);
        vault.drawSample(e);
        assertEq(vault.courtPending(), 1, "drawSample does not count twice");
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 2);
        }
        vault.finalize(e);
        assertEq(vault.courtPending(), 0);
        vault.withdrawFees(payable(address(this)), vault.feePool());
    }

    function test_F5_unauditedWordNotCounted() public {
        _noAudit();
        vault.fundFees{value: 1 ether}();
        _makeSales(6);
        _closeAndFulfil(7);
        assertEq(vault.courtPending(), 0);
        vault.withdrawFees(payable(address(this)), 1 ether);
    }

    // =========================================================================================
    // F4: claim bond = min(k, n) x arbitrationCost
    // =========================================================================================

    function test_F4_bondIsMinKN() public {
        _noAudit();
        _makeSales(2); // n = 2 < k = 5
        uint256 e = vault.currentEpoch();
        _sellerClose();
        vm.deal(buyers[0], 1 ether);
        vm.startPrank(buyers[0]);
        vm.expectRevert(BellwetherEscrowVault.WrongBond.selector);
        vault.openClaim{value: K * COST}(e);
        vault.openClaim{value: 2 * COST}(e);
        vm.stopPrank();
        assertEq(vault.feePool(), 2 * COST);
        // the bond pays exactly the min(k, n) primary disputes
        _warpToVrf(e);
        vrf.fulfill(vault.requestRandomness(e), 1);
        vault.drawSample(e);
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        assertEq(vault.feePool(), 0);

        // n > k: the bond is k x cost
        _makeSales(K + 3);
        uint256 e2 = vault.currentEpoch();
        _sellerClose();
        vm.startPrank(buyers[0]);
        vm.expectRevert(BellwetherEscrowVault.WrongBond.selector);
        vault.openClaim{value: (K + 3) * COST}(e2);
        vault.openClaim{value: K * COST}(e2);
        vm.stopPrank();
    }
}
