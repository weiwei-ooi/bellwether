// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Test.sol";
import {BellwetherVault} from "../src/BellwetherVault.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// Night-2 review, N2-M1: a sale settled straight into the vault (settleX402 is permissionless) never reaches the
/// seller, so it has no response to disclose. Before the fix it gave its maker a free fail-safe: on a vault that is
/// never audited the epoch expired at VRF_TIMEOUT as 1/1 (100% back, and an "Expired" harm outcome for the seller);
/// on an audited vault the sale was undisclosable and so ruled liable when sampled.
contract BellwetherVaultNight2Test is VaultFixture {
    /// @dev A sale the seller never saw: settled by the buyer's own relayer, no leaf in the seller's tree.
    function _directBuy(uint256 b, bytes32 nonce) internal {
        uint256 p = vault.price();
        bytes memory sig = _sign3009(buyerPks[b], buyers[b], address(vault), p, block.timestamp + 1 hours, nonce);
        vm.prank(buyers[b]);
        vault.settleX402(buyers[b], p, 0, block.timestamp + 1 hours, nonce, sig);
    }

    function _emitted(Vm.Log[] memory logs, bytes32 topic) internal view returns (bool) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(vault) && logs[i].topics[0] == topic) return true;
        }
        return false;
    }

    function _unaudited() internal {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0; // vault A's config
        vault = _deploy(c);
    }

    // ------------------------------------------------------------------ expire: Lapsed vs Expired

    function test_N2M1_unclaimedVrfTimeoutIsLapsedNotExpired() public {
        _unaudited();
        uint256 e = vault.currentEpoch();
        address attacker = buyers[3];
        uint256 start = usdc.balanceOf(attacker);
        _directBuy(3, keccak256("direct, never asked the seller"));
        vm.warp(block.timestamp + EPOCH);
        vm.prank(attacker);
        vault.closeEpoch();
        vm.warp(uint256(vault.epochView(e).holdbackEnd) + vault.VRF_TIMEOUT());
        vm.recordLogs();
        vm.prank(attacker);
        vault.expire(e);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_emitted(logs, BellwetherVault.Lapsed.selector), "Lapsed emitted");
        assertFalse(_emitted(logs, BellwetherVault.Expired.selector), "not Expired: no court or claim measured anything");
        // the refund itself is unchanged (buyers are made whole when the word never came)
        vault.distribute(e, 10);
        assertEq(usdc.balanceOf(attacker), start);
    }

    function test_N2M1_claimedVrfTimeoutStaysExpired() public {
        _makeSales(6);
        _commit();
        uint256 e = vault.currentEpoch();
        _sellerClose();
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]);
        vault.openClaim{value: K * COST}(e);
        vm.warp(uint256(vault.epochView(e).holdbackEnd) + vault.VRF_TIMEOUT());
        vm.expectEmit(address(vault));
        emit BellwetherVault.Expired(e);
        vault.expire(e);
    }

    function test_N2M1_courtTimeoutStaysExpired() public {
        uint256 e = _toCourt(10);
        vm.warp(uint256(vault.epochView(e).sampledAt) + vault.COURT_TIMEOUT());
        vm.recordLogs();
        vault.expire(e);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_emitted(logs, BellwetherVault.Expired.selector));
        assertFalse(_emitted(logs, BellwetherVault.Lapsed.selector));
    }

    // ------------------------------------------------------------------ the operator's mitigation (keeper plan.ts)

    /// On a never-audited vault the keeper now requests the word for an unclaimed foreign epoch (one VRF fee, no
    /// court fee). The word releases the epoch: the direct sale's money goes to the seller, so the trick is no
    /// longer a free refund, and no expire() can follow.
    function test_N2M1_keeperRequestsWordOnUnauditedForeignEpochAndReleases() public {
        _unaudited();
        uint256 e = vault.currentEpoch();
        address attacker = buyers[3];
        uint256 start = usdc.balanceOf(attacker);
        _directBuy(3, keccak256("direct"));
        vm.warp(block.timestamp + EPOCH);
        vm.prank(attacker);
        vault.closeEpoch();
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e);
        assertTrue(vrf.fulfill(req, 7));
        assertFalse(vault.isAudited(e));
        vault.release(e);
        assertEq(uint256(_status(e)), uint256(BellwetherVault.Status.Settled));
        assertEq(start - usdc.balanceOf(attacker), PRICE, "the direct sale is a sale: paid to the seller");
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.expire(e);
    }

    /// Residual (documented in docs/security/night2-review.md): on an audited vault a sampled direct sale has no
    /// committed response, so it cannot be disclosed and the policy counts it as not as promised. A seller-side
    /// voidSale() was designed for this but does not fit under EIP-170 next to the current vault (see the review).
    function test_N2M1_residual_auditedDirectSaleIsUndisclosable() public {
        uint256 e = vault.currentEpoch();
        _directBuy(3, keccak256("direct"));
        vm.warp(block.timestamp + EPOCH);
        vault.closeEpoch();
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e);
        vrf.fulfill(req, 7);
        vault.drawSample(e);
        vm.expectRevert(BellwetherVault.NoRoot.selector);
        vm.prank(seller);
        vault.disclose(e, 0, bytes32(uint256(1)), RESP_CID, "", new bytes32[](0));
    }
}
