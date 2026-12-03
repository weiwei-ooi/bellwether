// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/Test.sol";
import {BellwetherVault} from "../src/BellwetherVault.sol";
import {IEIP3009} from "../src/interfaces/IEIP3009.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";
import {OddReturnUSDC, HookUSDC, MaliciousBuyer} from "./utils/TestTokens.sol";

/// @notice Edge cases split out of BellwetherVault.fuzz.t.sol (one test contract with all of them exceeds
///         solc's via-IR 64 KiB assembly tag limit): odd-return tokens, re-entrant malicious buyers,
///         views, CID charset, disclosure tampering and config extremes; plus the mocks' own guards.
contract BellwetherVaultEdgeTest is VaultFixture {
    // =========================================================================================
    // _tryTransfer branches: empty return data (ok), short return data (fails -> owed)
    // =========================================================================================

    function _useToken(MockUSDC t) internal {
        usdc = t;
        for (uint256 i; i < NB; ++i) {
            usdc.mint(buyers[i], 1_000e6);
        }
        BellwetherVault.Config memory c = _cfg();
        c.usdc = IEIP3009(address(t));
        vault = _deploy(c);
    }

    function test_tryTransfer_emptyAndShortReturn() public {
        OddReturnUSDC t = new OddReturnUSDC();
        _useToken(t);
        uint256 e = _toCourt(6);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 1);
        }
        vault.finalize(e);
        t.setMode(1); // no return data, funds move: counts as pushed
        vault.distribute(e, 3);
        assertEq(vault.refunded(), 3 * PRICE);
        assertEq(vault.totalOwed(), 0);
        t.setMode(2); // 1-byte return data, nothing moves: credited to owed
        vault.distribute(e, 3);
        assertEq(vault.totalOwed(), 3 * PRICE);
        assertEq(usdc.balanceOf(address(vault)), 3 * PRICE);
        t.setMode(1); // safeTransfer also accepts no-return tokens
        vm.prank(buyers[3]);
        vault.claimOwed();
        assertEq(vault.owed(buyers[3]), 0);
    }

    // =========================================================================================
    // Invariant 9: re-entrant malicious buyer (hook token)
    // =========================================================================================

    MaliciousBuyer internal mb;
    HookUSDC internal hook;

    function _hookCourt() internal returns (uint256 e) {
        hook = new HookUSDC();
        _useToken(hook);
        mb = new MaliciousBuyer();
        hook.mint(address(mb), 1_000e6);
        // two sales by the contract-wallet buyer (ERC-1271 signature path)
        for (uint256 i; i < 2; ++i) {
            vault.settleX402(
                address(mb), PRICE, 0, vm.getBlockTimestamp() + 1 hours, keccak256(abi.encode("mb", i)), new bytes(65)
            );
        }
        hook.setHooked(address(mb), true);
        // three EOA sales; a root is not needed (no disclosures)
        for (uint256 i; i < 3; ++i) {
            _buy(i, keccak256(abi.encode("eoa", i)));
        }
        e = _closeAndFulfil(5);
        mb.setVault(vault, e);
        vault.drawSample(e);
        vault.fundFees{value: COST * K}();
        vm.warp(vm.getBlockTimestamp() + WINDOW);
        vault.fileDisputes(e);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 1);
        }
        vault.finalize(e);
    }

    function test_maliciousBuyer_reentersDuringPush() public {
        uint256 e = _hookCourt();
        mb.arm();
        vault.distribute(e, 5);
        assertEq(mb.attempts(), 3);
        assertEq(mb.successes(), 0, "re-entry blocked");
        assertEq(hook.balanceOf(address(mb)), 1_000e6, "refunded exactly once");
        assertEq(vault.epochView(e).paidOut, 5 * PRICE);
        assertEq(vault.totalOwed(), 0);
        vault.release(e);
        assertEq(hook.balanceOf(address(vault)), 0);
        assertEq(hook.balanceOf(seller), 0);
    }

    function test_maliciousBuyer_refusesThenReentersClaim() public {
        uint256 e = _hookCourt();
        mb.setRevertOnReceive(true);
        vault.distribute(e, 2); // the two mb sales come first: pushes fail, batch succeeds
        assertEq(vault.owed(address(mb)), 2 * PRICE);
        vault.distribute(e, 10);
        assertEq(uint256(_status(e)), uint256(BellwetherVault.Status.Settled));
        vm.expectRevert(bytes("refuse"));
        mb.claim();
        mb.setRevertOnReceive(false);
        mb.arm();
        mb.claim();
        assertEq(mb.successes(), 0, "re-entry blocked");
        assertEq(vault.owed(address(mb)), 0);
        assertEq(hook.balanceOf(address(mb)), 1_000e6);
        vm.expectRevert(BellwetherVault.NothingOwed.selector);
        mb.claim();
        vault.release(e);
        assertEq(hook.balanceOf(address(vault)), 0);
    }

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
        assertEq(vault.surplus(), 0);
        vm.expectRevert(BellwetherVault.UnknownDispute.selector);
        vault.disputeInfo(123);
        vm.expectRevert(BellwetherVault.UnknownDispute.selector);
        vault.getCaseData(123);
    }

    function test_disclose_badCidCharacter() public {
        _makeSales(5);
        _commit();
        uint256 e = _closeAndFulfil(1);
        vault.drawSample(e);
        BellwetherVault.SaleEntry memory s = _saleAtSlot(e, 0);
        bytes32 rh = respOf[s.nonce];
        bytes memory sig = _receiptSig(s.buyer, s.nonce, rh);
        bytes32[] memory p = new bytes32[](0);
        vm.startPrank(seller);
        // right length (46), one forbidden character
        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
        vault.disclose(e, 0, rh, "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbd/", sig, p);
        vm.expectRevert(BellwetherVault.InvalidCharset.selector);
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
        BellwetherVault.SaleEntry memory s = _saleAtSlot(e, slot);
        vm.assume(fake != respOf[s.nonce]);
        bytes32[] memory p = new bytes32[](0);
        bytes memory sig = _receiptSig(s.buyer, s.nonce, fake);
        vm.prank(signer);
        vm.expectRevert(BellwetherVault.BadProof.selector);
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
        BellwetherVault.Config memory c = _cfg();
        c.holdback = type(uint64).max;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c.holdback = 365 days + 1;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c.holdback = 365 days;
        c.epochDuration = 365 days + 1;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c.epochDuration = EPOCH;
        c.disclosureWindow = 365 days + 1;
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        // the maximum bound still deploys and closes
        c.disclosureWindow = 365 days;
        vault = _deploy(c);
        _makeSales(2);
        vm.prank(seller);
        vault.closeEpoch();
        assertEq(vault.epochView(0).holdbackEnd, vault.epochView(0).closedAt + 365 days);
    }

    /// @dev Regression for w1 F1 (medium): a claim could be opened after the VRF word made the court
    ///      sample public (selection bias on r-hat). Now (a) without a claim the word cannot be requested
    ///      before holdbackEnd, so the sample is unknown for the whole claim window, and (b) openClaim
    ///      reverts TooLate once the word is set.
    function test_finding_claimAfterSampleIsPublic() public {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(12);
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        uint64 hbEnd = vault.epochView(e).holdbackEnd;
        // nobody can make the sample known while claims are open
        vm.warp(hbEnd - 1);
        vm.expectRevert(BellwetherVault.TooEarly.selector);
        vault.requestRandomness(e);
        vm.expectRevert(BellwetherVault.WordNotSet.selector);
        vault.sampleIndices(e);
        // once the word can be requested, the claim window is over
        vm.warp(hbEnd);
        vrf.fulfill(vault.requestRandomness(e), 424242);
        vault.sampleIndices(e); // public now
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]);
        vm.expectRevert(BellwetherVault.TooLate.selector);
        vault.openClaim{value: K * COST}(e);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 12 * PRICE);
    }

    /// @dev Regression for w1 F3 (low): k + spares is now bounded by MAX_SAMPLE (32); the O(m^2) sampler
    ///      at that bound stays far below the block gas limit (it measured 38.8M gas at m = 510).
    function test_gas_computeSampleAtMaxConfig() public {
        BellwetherVault.Config memory c = _cfg();
        c.k = 30;
        c.spares = 3; // 33 > MAX_SAMPLE
        vm.expectRevert(BellwetherVault.InvalidConfig.selector);
        new BellwetherVault(c);
        c.spares = 2; // 32 == MAX_SAMPLE deploys
        BellwetherVault v = new BellwetherVault(c);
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
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(5);
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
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

/// @notice Coverage of the mocks' own guards (they also back the fast-forward demo vault).
contract MocksTest is VaultFixture {
    function test_mockArbitrator() public {
        assertEq(arb.disputeCount(), 0);
        vm.expectRevert();
        arb.createDispute(2, "", usdc, 1);
        vm.expectRevert();
        arb.arbitrationCost("", usdc);
        vm.expectRevert(abi.encodeWithSignature("InsufficientFee()"));
        arb.createDispute{value: COST - 1}(2, "");
        uint256 id = arb.createDispute{value: COST}(2, "");
        assertEq(arb.disputeCount(), 1);
        vm.expectRevert(abi.encodeWithSignature("UnknownDispute()"));
        arb.giveRuling(5, 1);
        vm.expectRevert(abi.encodeWithSignature("UnknownDispute()"));
        arb.currentRuling(5);
        vm.expectRevert(abi.encodeWithSignature("InvalidRuling()"));
        arb.giveRuling(id, 3);
        vm.prank(buyers[0]);
        vm.expectRevert();
        arb.giveRuling(id, 1);
        vm.prank(buyers[0]);
        vm.expectRevert();
        arb.setCost(1);
        arb.giveRuling(id, 2); // this test contract is the arbitrable; rule() is a no-op below
        (uint256 r,,) = arb.currentRuling(id);
        assertEq(r, 2);
        vm.expectRevert(abi.encodeWithSignature("AlreadyRuled()"));
        arb.giveRuling(id, 1);
        address payable to = payable(makeAddr("sweep"));
        arb.sweep(to);
        assertEq(to.balance, COST);
        BadReceiver bad = new BadReceiver();
        vm.expectRevert(bytes("sweep failed"));
        arb.sweep(payable(address(bad)));
    }

    function rule(uint256, uint256) external {}

    function test_mockUSDC() public {
        assertEq(usdc.decimals(), 6);
        bytes32 nonce = keccak256("x");
        uint256 t = vm.getBlockTimestamp();
        bytes memory sig = _sign3009(buyerPks[0], buyers[0], address(this), 1, t + 10, nonce);
        vm.expectRevert(bytes("FiatTokenV2: authorization is not yet valid"));
        usdc.transferWithAuthorization(buyers[0], address(this), 1, t, t + 10, nonce, sig);
        sig = _sign3009(buyerPks[0], buyers[0], address(this), 1, t + 10, nonce);
        usdc.transferWithAuthorization(buyers[0], address(this), 1, 0, t + 10, nonce, sig);
        vm.expectRevert(bytes("FiatTokenV2: authorization is used or canceled"));
        usdc.transferWithAuthorization(buyers[0], address(this), 1, 0, t + 10, nonce, sig);
        usdc.setBlacklisted(buyers[1], true);
        vm.prank(buyers[1]);
        vm.expectRevert(abi.encodeWithSelector(MockUSDC.Blacklisted.selector, buyers[1]));
        // forge-lint: disable-next-line(erc20-unchecked-transfer)
        usdc.transfer(buyers[2], 1);
    }

    function test_mockVrf_unknownRequest() public {
        vm.expectRevert(bytes("unknown request"));
        vrf.fulfill(12345, 1);
    }
}

contract BadReceiver {
    receive() external payable {
        revert("no");
    }
}
