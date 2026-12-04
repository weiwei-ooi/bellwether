// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Ported to the escrow rail (docs/spec/escrow-rail.md §9.2) from test/BellwetherVault.w1.t.sol by a mechanical transform:
// BellwetherVault -> BellwetherEscrowVault, VaultFixture -> EscrowVaultFixture (every sale is a real escrowed
// auth-capture payment through BellwetherEscrowOperator), vault.distribute/release -> operator settle helpers,
// vault USDC balance -> the operator TokenStore balance. Tests of v0-only money code are dropped (listed in
// test/escrow/ported/README.md); edits beyond the transform are marked "escrow:".

import {BellwetherEscrowVault} from "../../../src/escrow/BellwetherEscrowVault.sol";
import {EscrowVaultFixture} from "../utils/EscrowVaultFixture.sol";
import {StandardMerkleTree} from "../../utils/StandardMerkleTree.sol";

/// @notice Regression tests for the confirmed findings of security review w1 (docs/security/w1-review.md).
///         Each test is the reviewer's PoC turned around: it fails on the pre-fix contract.
contract EscrowPortedW1Test is EscrowVaultFixture {
    string internal constant JUNK = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; // 46 alnum chars, not a real CID

    receive() external payable {}

    function _proofFor(BellwetherEscrowVault.SaleEntry memory s, bytes32 rh) internal view returns (bytes32[] memory) {
        return StandardMerkleTree.proof(leaves, StandardMerkleTree.leafHash(s.buyer, s.nonce, rh));
    }

    // =========================================================================================
    // F1 (high): disclose() was permissionless and first-writer-wins: the sampled buyer could lock a
    // slot with a junk CID. Now only the seller or signer may disclose.
    // =========================================================================================

    function test_F1h_buyerCannotLockSlotWithJunkCid() public {
        _makeSales(8);
        _commit();
        uint256 e = _closeAndFulfil(7); // audited
        vault.drawSample(e);
        BellwetherEscrowVault.SaleEntry memory s = _saleAtSlot(e, 0);
        bytes32 rh = respOf[s.nonce];
        bytes32[] memory p = _proofFor(s, rh);
        bytes memory receipt = _receiptSig(s.buyer, s.nonce, rh); // the buyer holds this from purchase time

        vm.prank(s.buyer);
        vm.expectRevert(BellwetherEscrowVault.NotSellerOrSigner.selector);
        vault.disclose(e, 0, rh, JUNK, receipt, p);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(BellwetherEscrowVault.NotSellerOrSigner.selector);
        vault.disclose(e, 0, rh, JUNK, receipt, p);

        // the honest seller's disclosure still lands, and jurors see the real CID
        vm.prank(seller);
        vault.disclose(e, 0, rh, RESP_CID, receipt, p);
        // the signer key may disclose too
        BellwetherEscrowVault.SaleEntry memory s1 = _saleAtSlot(e, 1);
        bytes32 rh1 = respOf[s1.nonce];
        bytes32[] memory p1 = _proofFor(s1, rh1);
        bytes memory sig1 = _receiptSig(s1.buyer, s1.nonce, rh1);
        vm.prank(signer);
        vault.disclose(e, 1, rh1, RESP_CID, sig1, p1);

        vault.fundFees{value: COST * (K + SPARES)}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        BellwetherEscrowVault.CaseData memory cd = vault.getCaseData(_disputeOf(e, 0));
        assertEq(cd.responseURI, string.concat("/ipfs/", RESP_CID));
        assertEq(cd.disclosed, "yes");
    }

    // =========================================================================================
    // F2 (medium): commitResponses had no epoch id; a close mined first moved the root to e + 1, and a
    // sale settled after the last commit was undisclosable. Now the root names its epoch and may be
    // (re)committed within COMMIT_GRACE after close; randomness waits for the grace to end.
    // =========================================================================================

    function test_F2m_commitAfterThirdPartyCloseLandsOnItsEpoch() public {
        _makeSales(8);
        uint256 e = vault.currentEpoch();
        vm.warp(block.timestamp + EPOCH);
        vm.prank(makeAddr("anyone"));
        vault.closeEpoch(); // mined before the seller's commit
        bytes32 root = StandardMerkleTree.root(leaves);
        vm.prank(signer);
        vault.commitResponses(e, root);
        assertEq(vault.epochView(e).responseRoot, root);
        assertEq(vault.epochView(e + 1).responseRoot, bytes32(0));

        // randomness cannot be requested inside the grace, even with a claim
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]);
        vault.openClaim{value: K * COST}(e);
        vm.warp(uint256(vault.epochView(e).closedAt) + vault.COMMIT_GRACE() - 1);
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.requestRandomness(e);
        vm.warp(block.timestamp + 1);
        // and the root is final once the grace is over
        vm.prank(seller);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.commitResponses(e, bytes32(uint256(1)));

        vrf.fulfill(vault.requestRandomness(e), 7);
        vault.drawSample(e);
        _disclose(e, 0);
        assertTrue(vault.slotsOf(e)[0].disclosed);
    }

    function test_F2m_saleAfterCommitCoveredByGraceCommit() public {
        _makeSales(4);
        _commit();
        bytes32 late = keccak256("late");
        late = _buy(0, late); // escrow: the sale's nonce is the payment hash; settled by anyone after the seller's commit, before close
        uint256 e = vault.currentEpoch();
        _sellerClose();
        assertEq(vault.salesCount(e), 5);
        // sales are frozen once Closed: the seller re-commits over all 5 within the grace
        bytes32 root = StandardMerkleTree.root(leaves);
        vm.prank(seller);
        vault.commitResponses(e, root);
        _warpToVrf(e);
        vrf.fulfill(vault.requestRandomness(e), 7);
        vault.drawSample(e); // n = 5 <= k: every sale sampled
        uint256 lateSlot = type(uint256).max;
        for (uint256 i; i < 5; ++i) {
            if (_saleAtSlot(e, i).nonce == late) lateSlot = i;
        }
        assertLt(lateSlot, 5);
        _disclose(e, lateSlot);
        assertTrue(vault.slotsOf(e)[lateSlot].disclosed);
    }

    function test_F2m_commitResponsesGuards() public {
        _makeSales(2);
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherEscrowVault.NotSellerOrSigner.selector);
        vault.commitResponses(0, bytes32(uint256(1)));
        // a future epoch is not Open yet
        vm.prank(seller);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.commitResponses(1, bytes32(uint256(1)));
        _sellerClose();
        // an epoch closed with no sales is Settled: no commit, even inside the grace
        vm.warp(block.timestamp + EPOCH);
        vault.closeEpoch(); // epoch 1, empty
        assertEq(uint256(_status(1)), uint256(BellwetherEscrowVault.Status.Settled));
        vm.prank(seller);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.commitResponses(1, bytes32(uint256(1)));
        // epoch 0's grace ended long ago
        vm.prank(seller);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.commitResponses(0, bytes32(uint256(1)));
        // the open epoch accepts it
        vm.prank(seller);
        vault.commitResponses(2, bytes32(uint256(2)));
        assertEq(vault.epochView(2).responseRoot, bytes32(uint256(2)));
    }

    // =========================================================================================
    // F6 (medium): no equivocation proof. Two signer Receipts for one sale with different hashes now
    // rule the epoch fully liable (r-hat = 1).
    // =========================================================================================

    function _equivocate(uint256 e)
        internal
        view
        returns (BellwetherEscrowVault.SaleEntry memory s, bytes32 h1, bytes memory sig1, bytes32 h2, bytes memory sig2)
    {
        s = vault.salesPage(e, 0, 1)[0];
        h1 = keccak256("bad response actually delivered");
        h2 = respOf[s.nonce]; // the clean one committed in the root
        sig1 = _receiptSig(s.buyer, s.nonce, h1);
        sig2 = _receiptSig(s.buyer, s.nonce, h2);
    }

    function test_F6_equivocationInCourtRulesFullyLiable() public {
        uint256 e = _toCourt(8); // audited, InCourt
        assertEq(vault.courtPending(), 1);
        (BellwetherEscrowVault.SaleEntry memory s, bytes32 h1, bytes memory sig1, bytes32 h2, bytes memory sig2) =
            _equivocate(e);

        vm.expectRevert(BellwetherEscrowVault.BadProof.selector); // same hash twice is no proof
        vault.proveEquivocation(s.buyer, s.nonce, h2, sig2, h2, sig2);
        vm.expectRevert(BellwetherEscrowVault.BadProof.selector); // unknown sale
        vault.proveEquivocation(s.buyer, keccak256("nope"), h1, sig1, h2, sig2);
        {
            (uint8 v, bytes32 r, bytes32 ss) = vm.sign(buyerPks[0], vault.receiptDigest(s.buyer, s.nonce, h1));
            bytes memory forged = abi.encodePacked(r, ss, v);
            vm.expectRevert(BellwetherEscrowVault.BadSignature.selector);
            vault.proveEquivocation(s.buyer, s.nonce, h1, forged, h2, sig2);
            vm.expectRevert(BellwetherEscrowVault.BadSignature.selector);
            vault.proveEquivocation(s.buyer, s.nonce, h1, sig1, h2, forged);
        }

        vm.prank(makeAddr("anyone"));
        vault.proveEquivocation(s.buyer, s.nonce, h1, sig1, h2, sig2);
        assertEq(uint256(_status(e)), uint256(BellwetherEscrowVault.Status.Ruled));
        (uint256 l, uint256 d) = vault.harmRate(e);
        assertEq(l, 1);
        assertEq(d, 1);
        assertEq(vault.courtPending(), 0);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.finalize(e);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.proveEquivocation(s.buyer, s.nonce, h1, sig1, h2, sig2);
        // late rulings for the filed disputes are still accepted and change nothing
        arb.giveRuling(_disputeOf(e, 0), 2);

        _distribute(e, 100);
        assertEq(_paidOut(e), 8 * PRICE);
        _release(e);
        assertEq(usdc.balanceOf(seller), 0);
        assertEq(usdc.balanceOf(_store()), 0);
    }

    function test_F6_equivocationBeforeWordAndAfterClaim() public {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(4);
        _commit();
        uint256 e = vault.currentEpoch();
        (BellwetherEscrowVault.SaleEntry memory s, bytes32 h1, bytes memory sig1, bytes32 h2, bytes memory sig2) =
            _equivocate(e);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector); // epoch still Open
        vault.proveEquivocation(s.buyer, s.nonce, h1, sig1, h2, sig2);
        _sellerClose();
        vm.deal(buyers[1], 1 ether);
        vm.prank(buyers[1]);
        vault.openClaim{value: 4 * COST}(e); // v0.1 F4: bond = min(k, n) x cost, n = 4
        assertEq(vault.courtPending(), 1);
        vault.proveEquivocation(s.buyer, s.nonce, h1, sig1, h2, sig2); // no word yet: works
        assertEq(vault.courtPending(), 0);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.requestRandomness(e);
        _distribute(e, 10);
        _release(e);
        assertEq(usdc.balanceOf(seller), 0);
        // the bond stays in the fee pool, withdrawable by the owner now that nothing is pending
        vault.withdrawFees(payable(address(this)), 4 * COST);
    }

    function test_F6_equivocationUnclaimedNotCounted() public {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(3);
        uint256 e = vault.currentEpoch();
        (BellwetherEscrowVault.SaleEntry memory s, bytes32 h1, bytes memory sig1, bytes32 h2, bytes memory sig2) =
            _equivocate(e);
        _sellerClose();
        assertEq(vault.courtPending(), 0);
        vault.proveEquivocation(s.buyer, s.nonce, h1, sig1, h2, sig2);
        assertEq(vault.courtPending(), 0); // nothing was counted, nothing underflows
        assertEq(uint256(_status(e)), uint256(BellwetherEscrowVault.Status.Ruled));
    }
}
