// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Ported to the escrow rail (docs/spec/escrow-rail.md §9.2) from test/BellwetherVault.edge.t.sol by a mechanical transform:
// BellwetherVault -> BellwetherEscrowVault, VaultFixture -> EscrowVaultFixture (every sale is a real escrowed
// auth-capture payment through BellwetherEscrowOperator), vault.distribute/release -> operator settle helpers,
// vault USDC balance -> the operator TokenStore balance. Tests of v0-only money code are dropped (listed in
// test/escrow/ported/README.md); edits beyond the transform are marked "escrow:".

import {console2} from "forge-std/Test.sol";
import {BellwetherEscrowVault} from "../../../src/escrow/BellwetherEscrowVault.sol";
import {IEIP3009} from "../../../src/interfaces/IEIP3009.sol";
import {MockUSDC} from "../../../src/mocks/MockUSDC.sol";
import {EscrowVaultFixture} from "../utils/EscrowVaultFixture.sol";

/// @notice Edge cases split out of BellwetherEscrowVault.fuzz.t.sol (one test contract with all of them exceeds
///         solc's via-IR 64 KiB assembly tag limit): odd-return tokens, re-entrant malicious buyers,
///         views, CID charset, disclosure tampering and config extremes; plus the mocks' own guards.
contract EscrowPortedEdgeTest is EscrowVaultFixture {
    // =========================================================================================
    // Invariant 9: re-entrant malicious buyer (hook token)
    // =========================================================================================

    // =========================================================================================
    // Small views / charset / owner paths not covered elsewhere
    // =========================================================================================

    function test_views_misc() public {
        _makeSales(3);
        assertEq(vault.salesPage(0, 3, 5).length, 0);
        assertEq(vault.salesPage(0, 99, 5).length, 0);
        assertEq(vault.salesPage(0, 1, 99).length, 2);
        bytes32 expected = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Bellwether"),
                keccak256("1"),
                block.chainid,
                address(vault)
            )
        );
        assertEq(vault.domainSeparator(), expected);
        assertEq(usdc.balanceOf(vault.recorder()), 0); // escrow: no surplus(); neither contract holds USDC
        assertEq(usdc.balanceOf(address(vault)), 0);
        vm.expectRevert(BellwetherEscrowVault.UnknownDispute.selector);
        vault.disputeInfo(123);
        vm.expectRevert(BellwetherEscrowVault.UnknownDispute.selector);
        vault.getCaseData(123);
    }

    function test_disclose_badCidCharacter() public {
        _makeSales(5);
        _commit();
        uint256 e = _closeAndFulfil(1);
        vault.drawSample(e);
        BellwetherEscrowVault.SaleEntry memory s = _saleAtSlot(e, 0);
        bytes32 rh = respOf[s.nonce];
        bytes memory sig = _receiptSig(s.buyer, s.nonce, rh);
        bytes32[] memory p = new bytes32[](0);
        vm.startPrank(seller);
        // right length (46), one forbidden character
        vm.expectRevert(BellwetherEscrowVault.InvalidCharset.selector);
        vault.disclose(e, 0, rh, "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbd/", sig, p);
        vm.expectRevert(BellwetherEscrowVault.InvalidCharset.selector);
        vault.disclose(e, 0, rh, "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPb\"G", sig, p);
        vm.stopPrank();
    }

    /// @dev A disclosure for a different response than the committed one must revert, even with a valid
    ///      signer Receipt (fuzzed fake hash).
    function testFuzz_discloseOnlyCommitted(bytes32 fake, uint8 slot8) public {
        _makeSales(9);
        _commit();
        uint256 e = _closeAndFulfil(4);
        vault.drawSample(e);
        uint256 slot = bound(slot8, 0, K + SPARES - 1);
        BellwetherEscrowVault.SaleEntry memory s = _saleAtSlot(e, slot);
        vm.assume(fake != respOf[s.nonce]);
        bytes32[] memory p = new bytes32[](0);
        bytes memory sig = _receiptSig(s.buyer, s.nonce, fake);
        vm.prank(signer);
        vm.expectRevert(BellwetherEscrowVault.BadProof.selector);
        vault.disclose(e, slot, fake, RESP_CID, sig, p);
        _disclose(e, slot);
        assertTrue(vault.slotsOf(e)[slot].disclosed);
    }

    // =========================================================================================
    // Config extremes
    // =========================================================================================

    /// @dev Regression for w1 F2 (low): an unbounded `holdback` made closeEpoch() overflow
    ///      (`uint64(block.timestamp) + holdback`) and revert forever, locking the open epoch's USDC.
    ///      The constructor now bounds holdback, epochDuration and disclosureWindow by MAX_PERIOD.
    function test_finding_holdbackOverflowBricksClose() public {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.holdback = type(uint64).max;
        vm.expectRevert(BellwetherEscrowVault.InvalidConfig.selector);
        new BellwetherEscrowVault(c);
        c.holdback = 365 days + 1;
        vm.expectRevert(BellwetherEscrowVault.InvalidConfig.selector);
        new BellwetherEscrowVault(c);
        c.holdback = 365 days;
        c.epochDuration = 365 days + 1;
        vm.expectRevert(BellwetherEscrowVault.InvalidConfig.selector);
        new BellwetherEscrowVault(c);
        c.epochDuration = EPOCH;
        c.disclosureWindow = 365 days + 1;
        vm.expectRevert(BellwetherEscrowVault.InvalidConfig.selector);
        new BellwetherEscrowVault(c);
        // the maximum bound still deploys and closes
        c.disclosureWindow = 365 days;
        vault = _deploy(c);
        _makeSales(2);
        _sellerClose();
        assertEq(vault.epochView(0).holdbackEnd, vault.epochView(0).closedAt + 365 days);
    }

    /// @dev Regression for w1 F1 (medium): a claim could be opened after the VRF word made the court
    ///      sample public (selection bias on r-hat). Now (a) without a claim the word cannot be requested
    ///      before holdbackEnd, so the sample is unknown for the whole claim window, and (b) openClaim
    ///      reverts TooLate once the word is set.
    function test_finding_claimAfterSampleIsPublic() public {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(12);
        uint256 e = vault.currentEpoch();
        _sellerClose();
        uint64 hbEnd = vault.epochView(e).holdbackEnd;
        // nobody can make the sample known while claims are open
        vm.warp(hbEnd - 1);
        vm.expectRevert(BellwetherEscrowVault.TooEarly.selector);
        vault.requestRandomness(e);
        vm.expectRevert(BellwetherEscrowVault.WordNotSet.selector);
        vault.sampleIndices(e);
        // once the word can be requested, the claim window is over
        vm.warp(hbEnd);
        vrf.fulfill(vault.requestRandomness(e), 424242);
        vault.sampleIndices(e); // public now
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherEscrowVault.TooLate.selector);
        vault.openClaim{value: K * COST}(e);
        _release(e);
        assertEq(usdc.balanceOf(seller), 12 * PRICE);
    }

    /// @dev Regression for w1 F3 (low): k + spares is now bounded by MAX_SAMPLE (32); the O(m^2) sampler
    ///      at that bound stays far below the block gas limit (it measured 38.8M gas at m = 510).
    function test_gas_computeSampleAtMaxConfig() public {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.k = 30;
        c.spares = 3; // 33 > MAX_SAMPLE
        vm.expectRevert(BellwetherEscrowVault.InvalidConfig.selector);
        new BellwetherEscrowVault(c);
        c.spares = 2; // 32 == MAX_SAMPLE deploys
        BellwetherEscrowVault v = new BellwetherEscrowVault(c);
        assertEq(uint256(v.k()) + v.spares(), v.MAX_SAMPLE());
        uint256 g = gasleft();
        vault.computeSample(1, 10_000, 32);
        g -= gasleft();
        console2.log("computeSample(n=10000, m=32) gas", g);
        assertLt(g, 1_000_000);
        g = gasleft();
        vault.computeSample(1, 10_000, 7);
        g -= gasleft();
        console2.log("computeSample(n=10000, m=7) gas", g);
    }

    function test_zeroCostArbitrator_freeClaim() public {
        arb.setCost(0);
        BellwetherEscrowVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(5);
        uint256 e = vault.currentEpoch();
        _sellerClose();
        vm.prank(buyers[0]);
        vault.openClaim(e); // before the word (F1)
        _warpToVrf(e);
        vrf.fulfill(vault.requestRandomness(e), 1);
        vault.drawSample(e);
        vm.warp(vm.getBlockTimestamp() + WINDOW);
        vault.fileDisputes(e);
        assertEq(vault.feePool(), 0);
        assertEq(arb.disputeCount(), K);
    }

    receive() external payable {}
}

