// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Ported to the escrow rail (docs/spec/escrow-rail.md §9.2) from test/BellwetherVault.night2.t.sol by a mechanical transform:
// BellwetherVault -> BellwetherEscrowVault, VaultFixture -> EscrowVaultFixture (every sale is a real escrowed
// auth-capture payment through BellwetherEscrowOperator), vault.distribute/release -> operator settle helpers,
// vault USDC balance -> the operator TokenStore balance. Tests of v0-only money code are dropped (listed in
// test/escrow/ported/README.md); edits beyond the transform are marked "escrow:".

import {Vm} from "forge-std/Test.sol";
import {BellwetherEscrowVault} from "../../../src/escrow/BellwetherEscrowVault.sol";
import {EscrowVaultFixture} from "../utils/EscrowVaultFixture.sol";

/// Night-2 review, N2-M1: a sale settled straight into the vault (settleX402 is permissionless) never reaches the
/// seller, so it has no response to disclose. Before the fix it gave its maker a free fail-safe: on a vault that is
/// never audited the epoch expired at VRF_TIMEOUT as 1/1 (100% back, and an "Expired" harm outcome for the seller);
/// on an audited vault the sale was undisclosable and so ruled liable when sampled.
contract EscrowPortedNight2Test is EscrowVaultFixture {
    /// @dev A sale the seller never saw: settled by the buyer's own relayer, no leaf in the seller's tree.
    function _directBuy(uint256 b, bytes32 nonce) internal {
        _pay(buyerPks[b], uint256(nonce)); // escrow: the buyer relays its own auth-capture payload to the operator
    }

    function _emitted(Vm.Log[] memory logs, bytes32 topic) internal view returns (bool) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(vault) && logs[i].topics[0] == topic) return true;
        }
        return false;
    }

    function _unaudited() internal {
        BellwetherEscrowVault.Config memory c = _cfg();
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
        assertTrue(_emitted(logs, BellwetherEscrowVault.Lapsed.selector), "Lapsed emitted");
        assertFalse(_emitted(logs, BellwetherEscrowVault.Expired.selector), "not Expired: no court or claim measured anything");
        // the refund itself is unchanged (buyers are made whole when the word never came)
        _distribute(e, 10);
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
        emit BellwetherEscrowVault.Expired(e);
        vault.expire(e);
    }

    function test_N2M1_courtTimeoutStaysExpired() public {
        uint256 e = _toCourt(10);
        vm.warp(uint256(vault.epochView(e).sampledAt) + vault.COURT_TIMEOUT());
        vm.recordLogs();
        vault.expire(e);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_emitted(logs, BellwetherEscrowVault.Expired.selector));
        assertFalse(_emitted(logs, BellwetherEscrowVault.Lapsed.selector));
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
        _release(e);
        assertEq(uint256(_status(e)), uint256(BellwetherEscrowVault.Status.Settled));
        assertEq(start - usdc.balanceOf(attacker), PRICE, "the direct sale is a sale: paid to the seller");
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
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
        vm.expectRevert(BellwetherEscrowVault.NoRoot.selector);
        vm.prank(seller);
        vault.disclose(e, 0, bytes32(uint256(1)), RESP_CID, "", new bytes32[](0));
    }
}
