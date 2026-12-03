// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BellwetherVault} from "../src/BellwetherVault.sol";
import {IArbitrableV2} from "../src/interfaces/IArbitrableV2.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @notice Fuzz and edge-case tests for BellwetherVault v0 (spec §8 invariants 1–12, edge cases of
///         k / spares / n, rulings, VRF, holdback boundaries, blacklisted buyers). More edge cases (odd
///         tokens, re-entrant buyers, config extremes) live in BellwetherVault.edge.t.sol.
contract BellwetherVaultFuzzTest is VaultFixture {
    // shared state for the multi-stage fuzz (keeps the stack small)
    uint256 internal fE;
    uint256 internal fK;
    uint256 internal fSp;
    uint256 internal fN;
    uint256 internal fPrice;
    uint256 internal fDisputes;
    uint256 internal fLiable;
    uint256 internal fDecided;

    // =========================================================================================
    // helpers
    // =========================================================================================

    function _deployWith(uint256 k_, uint256 sp_, uint256 price_) internal {
        BellwetherVault.Config memory c = _cfg();
        // forge-lint: disable-next-line(unsafe-typecast)
        c.k = uint8(k_); // callers bound k_ and sp_ to small ranges
        // forge-lint: disable-next-line(unsafe-typecast)
        c.spares = uint8(sp_);
        c.price = price_;
        vault = _deploy(c);
        for (uint256 i; i < NB; ++i) {
            usdc.mint(buyers[i], 1e15);
        }
    }

    /// @dev sales → commit → close → audited word → draw → fund exactly (k+spares)·cost → file after window.
    function _court(uint256 n, uint256 word) internal returns (uint256 e) {
        _makeSales(n);
        _commit();
        e = _closeAndFulfil(word);
        vault.drawSample(e);
        vault.fundFees{value: COST * (uint256(vault.k()) + vault.spares())}();
        vm.warp(vm.getBlockTimestamp() + WINDOW);
        vault.fileDisputes(e);
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    function _assertDistinct(BellwetherVault.Slot[] memory sl, uint256 n) internal pure {
        for (uint256 i; i < sl.length; ++i) {
            assertLt(sl[i].saleIndex, n, "index < n");
            for (uint256 j = i + 1; j < sl.length; ++j) {
                assertTrue(sl[i].saleIndex != sl[j].saleIndex, "duplicate index");
            }
        }
    }

    function _drainDistribute(uint256 e, uint256 batch) internal {
        uint256 guard;
        while (_status(e) == BellwetherVault.Status.Ruled) {
            uint256 before = vault.epochView(e).distributeCursor;
            vault.distribute(e, batch);
            assertEq(vault.epochView(e).distributeCursor, _min(before + batch, vault.salesCount(e)), "cursor");
            require(++guard < 1000, "loop");
        }
    }

    // =========================================================================================
    // Invariants 1, 3, 5, 11, 12 over fuzzed k / spares / n / price / rulings / batch size
    // =========================================================================================

    function testFuzz_courtLifecycle(
        uint8 k8,
        uint8 sp8,
        uint8 n8,
        uint256 word,
        uint256 rseed,
        uint8 batch8,
        uint96 price96
    ) public {
        fK = bound(k8, 1, 7);
        fSp = bound(sp8, 0, 4);
        fN = bound(n8, 1, 12);
        fPrice = bound(price96, 1, 1e12);
        _deployWith(fK, fSp, fPrice);
        uint256 arbBefore = address(arb).balance;
        fE = _court(fN, word);

        // sampling: primary = min(k,n), m = min(n,k+spares), distinct indices < n (inv 5)
        (uint16 primary, uint16 m, uint16 nextSpare) = vault.courts(fE);
        assertEq(primary, _min(fK, fN));
        assertEq(m, _min(fN, fK + fSp));
        assertEq(nextSpare, primary);
        BellwetherVault.Slot[] memory sl = vault.slotsOf(fE);
        assertEq(sl.length, m);
        _assertDistinct(sl, fN);
        uint256[] memory idx = vault.sampleIndices(fE);
        for (uint256 i; i < idx.length; ++i) {
            assertEq(idx[i], sl[i].saleIndex);
        }
        // exactly arbitrationCost per filed dispute (inv 12)
        assertEq(address(arb).balance - arbBefore, primary * COST);
        assertEq(arb.disputeCount(), primary);
        fDisputes = primary;

        vm.expectRevert(BellwetherVault.NotReady.selector);
        vault.finalize(fE);

        _ruleAll(primary, rseed);

        assertEq(address(arb).balance - arbBefore, fDisputes * COST, "exact cost incl. spares");
        assertEq(vault.feePool(), (fK + fSp - fDisputes) * COST);

        vault.finalize(fE);
        (uint256 l, uint256 d) = vault.harmRate(fE);
        if (fDecided == 0) {
            assertEq(l, 1);
            assertEq(d, 1);
        } else {
            assertEq(l, fLiable);
            assertEq(d, fDecided);
        }
        assertEq(vault.courtPending(), 0);

        _drainDistribute(fE, bound(batch8, 1, 13));
        // distribute is idempotent once settled
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.distribute(fE, 1);

        BellwetherVault.Epoch memory ep = vault.epochView(fE);
        assertEq(ep.paidOut, fN * ((fPrice * l) / d), "sum refunds = n*floor(price*l/d)");
        assertLe(ep.paidOut, ep.revenue, "inv 1");
        vault.release(fE);
        assertEq(usdc.balanceOf(seller) + ep.paidOut, ep.revenue, "inv 11");
        assertEq(usdc.balanceOf(address(vault)), 0);
        assertEq(vault.released() + vault.refunded(), vault.accounted());
        if (fDecided == 0) assertEq(usdc.balanceOf(seller), 0, "inv 8");
        vm.expectRevert(BellwetherVault.AlreadyReleased.selector);
        vault.release(fE);
    }

    /// @dev Rules each primary slot from `rseed` (0/1/2), replacing refused cases with spares while any are left.
    function _ruleAll(uint256 primary, uint256 rseed) internal {
        for (uint256 s; s < primary; ++s) {
            uint256 active = s;
            while (true) {
                uint256 r = rseed % 3;
                rseed = uint256(keccak256(abi.encode(rseed)));
                uint256 id = vault.slotsOf(fE)[active].disputeId;
                arb.giveRuling(id, r);
                // set once (inv 4)
                vm.prank(address(arb));
                vm.expectRevert(BellwetherVault.AlreadyRuled.selector);
                vault.rule(id, r);
                if (r != 0) {
                    fDecided++;
                    if (r == 1) fLiable++;
                    break;
                }
                (,, uint16 nextSpare) = vault.courts(fE);
                (, uint16 m,) = vault.courts(fE);
                if (nextSpare >= m) {
                    vm.expectRevert(BellwetherVault.NoSpareLeft.selector);
                    vault.replaceRefused(fE, s);
                    break;
                }
                vault.replaceRefused(fE, s);
                active = nextSpare;
                fDisputes++;
                assertEq(vault.slotsOf(fE)[active].filed, true);
                BellwetherVault.DisputeInfo memory info = vault.disputeInfo(vault.slotsOf(fE)[active].disputeId);
                assertFalse(info.primary);
                assertEq(info.slot, active);
            }
        }
    }

    // =========================================================================================
    // n < k, n = 1, all refused (inv 8)
    // =========================================================================================

    function test_n1_singleSaleRefusedNoSpare() public {
        uint256 e = _toCourt(1);
        (uint16 primary, uint16 m,) = vault.courts(e);
        assertEq(primary, 1);
        assertEq(m, 1);
        assertEq(arb.disputeCount(), 1);
        BellwetherVault.CaseData memory cd = vault.getCaseData(_disputeOf(e, 0));
        assertEq(cd.samplePosition, "sale 1 of 1, sample slot 1 of 1");
        arb.giveRuling(_disputeOf(e, 0), 0);
        vm.expectRevert(BellwetherVault.NoSpareLeft.selector);
        vault.replaceRefused(e, 0);
        vault.finalize(e);
        (uint256 l, uint256 d) = vault.harmRate(e);
        assertEq(l, 1);
        assertEq(d, 1);
        vault.distribute(e, 0); // zero batch is a no-op
        assertEq(uint256(_status(e)), uint256(BellwetherVault.Status.Ruled));
        vault.distribute(e, type(uint256).max);
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 0);
        assertEq(usdc.balanceOf(buyers[0]), 1_000e6);
    }

    function testFuzz_allRefusedNeverPaysSeller(uint8 sp8, uint8 n8, uint8 batch8) public {
        uint256 sp = bound(sp8, 0, 6);
        uint256 n = bound(n8, 1, 12);
        _deployWith(K, sp, PRICE);
        uint256 e = _court(n, 99);
        (uint16 primary, uint16 m,) = vault.courts(e);
        uint256 spare = primary;
        for (uint256 s; s < primary; ++s) {
            uint256 active = s;
            while (true) {
                arb.giveRuling(vault.slotsOf(e)[active].disputeId, 0);
                if (spare >= m) break;
                vault.replaceRefused(e, s);
                active = spare++;
            }
        }
        vault.finalize(e);
        (uint256 l, uint256 d) = vault.harmRate(e);
        assertEq(l, d);
        _drainDistribute(e, bound(batch8, 1, 5));
        vault.release(e);
        assertEq(usdc.balanceOf(seller), 0, "decided == 0 never releases revenue");
        assertEq(vault.epochView(e).paidOut, n * PRICE);
    }

    function test_sparesEdge_kPlusSparesExceedsN() public {
        BellwetherVault.Config memory c = _cfg();
        c.k = 3;
        c.spares = 10;
        vault = _deploy(c);
        uint256 e = _court(4, 5);
        (uint16 primary, uint16 m,) = vault.courts(e);
        assertEq(primary, 3);
        assertEq(m, 4); // only one spare exists
        BellwetherVault.CaseData memory cd;
        arb.giveRuling(_disputeOf(e, 1), 0);
        vault.replaceRefused(e, 1);
        cd = vault.getCaseData(_disputeOf(e, 3));
        assertEq(bytes(cd.samplePosition).length > 0, true);
        // "spare slot 1 of 1"
        assertEq(
            keccak256(bytes(cd.samplePosition)),
            keccak256(
                bytes(
                    string.concat(
                        "sale ", vm.toString(uint256(vault.slotsOf(e)[3].saleIndex) + 1), " of 4, spare slot 1 of 1"
                    )
                )
            )
        );
        arb.giveRuling(_disputeOf(e, 3), 0);
        vm.expectRevert(BellwetherVault.NoSpareLeft.selector);
        vault.replaceRefused(e, 1);
        arb.giveRuling(_disputeOf(e, 0), 1);
        // slot 2 unruled
        vm.expectRevert(BellwetherVault.NotRefused.selector);
        vault.replaceRefused(e, 2);
        vm.expectRevert(BellwetherVault.BadSlot.selector);
        vault.replaceRefused(e, 3); // spare slots are not addressable
        vm.expectRevert(BellwetherVault.NotReady.selector);
        vault.finalize(e);
        arb.giveRuling(_disputeOf(e, 2), 2);
        vault.finalize(e);
        (uint256 l, uint256 d) = vault.harmRate(e);
        assertEq(l, 1);
        assertEq(d, 2);
    }

    function test_refusedWithSpareLeftBlocksFinalize() public {
        uint256 e = _toCourt(10);
        for (uint256 s = 1; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), 2);
        }
        arb.giveRuling(_disputeOf(e, 0), 0);
        vm.expectRevert(BellwetherVault.NotReady.selector);
        vault.finalize(e); // a spare is still available: must be used first
        vault.replaceRefused(e, 0);
        vm.expectRevert(BellwetherVault.NotRefused.selector);
        vault.replaceRefused(e, 0); // active case (the spare) is not ruled yet
    }

    function test_replaceRefused_insufficientFees() public {
        _makeSales(10);
        _commit();
        uint256 e = _closeAndFulfil(3);
        vault.drawSample(e);
        vault.fundFees{value: COST * K}(); // no money for spares
        vm.warp(vm.getBlockTimestamp() + WINDOW);
        vault.fileDisputes(e);
        arb.giveRuling(_disputeOf(e, 0), 0);
        vm.expectRevert(BellwetherVault.InsufficientFees.selector);
        vault.replaceRefused(e, 0);
        vault.fundFees{value: COST}();
        vault.replaceRefused(e, 0);
        assertEq(vault.feePool(), 0);
    }

    // =========================================================================================
    // Invariant 4: only the arbitrator, ruling ∈ {0,1,2}, set once
    // =========================================================================================

    function testFuzz_ruleGuards(address caller, uint256 badRuling, uint256 unknownId, uint8 good8) public {
        uint256 e = _toCourt(5);
        uint256 id = _disputeOf(e, 0);
        vm.assume(caller != address(arb));
        vm.prank(caller);
        vm.expectRevert(BellwetherVault.NotArbitrator.selector);
        vault.rule(id, 1);

        badRuling = bound(badRuling, 3, type(uint256).max);
        vm.prank(address(arb));
        vm.expectRevert(BellwetherVault.InvalidRuling.selector);
        vault.rule(id, badRuling);

        unknownId = bound(unknownId, K, type(uint256).max);
        vm.prank(address(arb));
        vm.expectRevert(BellwetherVault.UnknownDispute.selector);
        vault.rule(unknownId, 1);

        uint256 good = bound(good8, 0, 2);
        vm.prank(address(arb));
        vault.rule(id, good);
        (,,, bool ruled, uint8 ruling) = vault.disputes(id);
        assertTrue(ruled);
        assertEq(ruling, good);
        for (uint256 r; r <= 2; ++r) {
            vm.prank(address(arb));
            vm.expectRevert(BellwetherVault.AlreadyRuled.selector);
            vault.rule(id, r);
        }
    }

    function test_wrongArbitratorContract() public {
        // a second, unrelated arbitrator cannot rule on this vault's disputes, even with a valid id
        uint256 e = _toCourt(5);
        uint256 id = _disputeOf(e, 0);
        address other = address(new MockUSDC()); // any other contract
        vm.prank(other);
        vm.expectRevert(BellwetherVault.NotArbitrator.selector);
        vault.rule(id, 1);
        // the arbitrable cannot be ruled through IArbitrableV2 by the owner either
        vm.expectRevert(BellwetherVault.NotArbitrator.selector);
        IArbitrableV2(address(vault)).rule(id, 1);
        (,,, bool ruled,) = vault.disputes(id);
        assertFalse(ruled);
    }

    // =========================================================================================
    // Invariant 5: sampling only after Closed, one live VRF request, stale / foreign fulfilments
    // =========================================================================================

    function testFuzz_vrfStaleAndForeign(uint256 w1, uint256 w2, uint256 w3, uint256 foreignId, address stranger)
        public
    {
        vm.assume(stranger != address(vrf));
        _makeSales(3);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.requestRandomness(0); // open
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.drawSample(0); // open
        vm.prank(seller);
        vault.closeEpoch();
        _warpToVrf(0);
        uint256 r1 = vault.requestRandomness(0);
        vm.warp(vm.getBlockTimestamp() + 24 hours + 1);
        uint256 r2 = vault.requestRandomness(0);
        assertEq(vault.requestToEpochPlus1(r1), 1);
        assertEq(vault.epochView(0).vrfRequestId, r2);

        foreignId = bound(foreignId, r2 + 1, type(uint256).max);
        uint256[] memory w = new uint256[](1);
        w[0] = w3;
        vrf.fulfillRaw(address(vault), foreignId, w); // foreign id: ignored
        assertTrue(vrf.fulfill(r1, w1)); // stale: ignored, never reverts
        assertFalse(vault.epochView(0).wordSet);
        vm.prank(stranger);
        vm.expectRevert(BellwetherVault.NotCoordinator.selector);
        vault.rawFulfillRandomWords(r2, w);
        // multi-word fulfilment through the coordinator path: only words[0] is used
        uint256[] memory two = new uint256[](2);
        two[0] = w2;
        two[1] = w3;
        assertTrue(vrf.fulfillWords(r2, two));
        assertTrue(vault.epochView(0).wordSet);
        assertEq(vault.epochView(0).word, w2);
        assertEq(vault.isAudited(0), (w2 % 10_000) < 10_000);
        assertTrue(vrf.fulfill(r2, w3)); // repeated: ignored
        assertTrue(vrf.fulfill(r1, w3)); // stale after set: ignored
        assertEq(vault.epochView(0).word, w2);
        vm.expectRevert(BellwetherVault.AlreadySet.selector);
        vault.requestRandomness(0);
    }

    function test_foreignVaultRequestIgnored() public {
        // vault B's request id delivered to vault A is ignored
        BellwetherVault a = vault;
        _makeSales(2);
        vm.prank(seller);
        a.closeEpoch();
        _warpToVrf(0);
        uint256 ra = a.requestRandomness(0);
        BellwetherVault b = _deploy(_cfg());
        vault = b;
        _makeSales(2);
        vm.prank(seller);
        b.closeEpoch();
        _warpToVrf(0);
        uint256 rb = b.requestRandomness(0);
        uint256[] memory w = new uint256[](1);
        w[0] = 77;
        vrf.fulfillRaw(address(a), rb, w);
        assertFalse(a.epochView(0).wordSet);
        vrf.fulfill(ra, 1);
        vrf.fulfill(rb, 2);
        assertEq(a.epochView(0).word, 1);
        assertEq(b.epochView(0).word, 2);
    }

    function testFuzz_auditDecision(uint256 word, uint16 bps) public {
        bps = uint16(bound(bps, 0, 10_000));
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = bps;
        vault = _deploy(c);
        _makeSales(2);
        uint256 e = _closeAndFulfil(word);
        bool audited = (word % 10_000) < bps;
        assertEq(vault.isAudited(e), audited);
        assertEq(vault.epochView(e).audited, audited);
        if (audited) {
            vault.drawSample(e);
            assertTrue(vault.epochView(e).audited);
        } else {
            vm.expectRevert(BellwetherVault.NotInCourt.selector);
            vault.drawSample(e);
        }
    }

    // =========================================================================================
    // Invariant 6: claim strictly before holdbackEnd, release at/after it, frozen epochs never release
    // =========================================================================================

    function testFuzz_holdbackBoundary(uint32 dt, uint256 word) public {
        dt = uint32(bound(dt, 0, 3 * HOLDBACK));
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(3);
        vm.prank(seller);
        vault.closeEpoch();
        uint64 hbEnd = vault.epochView(0).holdbackEnd;
        vm.warp(vault.epochView(0).closedAt + uint256(dt));

        vm.deal(buyers[0], 1 ether);
        if (vm.getBlockTimestamp() < hbEnd) {
            // F1: no word before holdbackEnd without a claim, so release cannot happen yet
            vm.expectRevert(BellwetherVault.TooEarly.selector);
            vault.requestRandomness(0);
            vm.expectRevert(BellwetherVault.WordNotSet.selector);
            vault.release(0);
            vm.prank(buyers[0]);
            vault.openClaim{value: K * COST}(0);
            _warpToVrf(0);
            vrf.fulfill(vault.requestRandomness(0), word);
            vm.expectRevert(BellwetherVault.Frozen.selector);
            vault.release(0);
            vm.warp(hbEnd);
            vm.expectRevert(BellwetherVault.Frozen.selector);
            vault.release(0); // still frozen after holdback
        } else {
            vm.prank(buyers[0]);
            vm.expectRevert(BellwetherVault.TooLate.selector);
            vault.openClaim{value: K * COST}(0);
            vrf.fulfill(vault.requestRandomness(0), word);
            vault.release(0);
            assertEq(usdc.balanceOf(seller), 3 * PRICE);
        }
    }

    function test_releaseNeedsWord() public {
        BellwetherVault.Config memory c = _cfg();
        c.auditBps = 0;
        vault = _deploy(c);
        _makeSales(1);
        vm.prank(seller);
        vault.closeEpoch();
        vm.warp(vm.getBlockTimestamp() + 30 days);
        vm.expectRevert(BellwetherVault.WordNotSet.selector);
        vault.release(0);
        vm.expectRevert(BellwetherVault.WrongStatus.selector);
        vault.release(1); // open epoch
    }

    // =========================================================================================
    // Invariant 7: no sale into a closed epoch, (from, nonce) unique across epochs
    // =========================================================================================

    function testFuzz_saleUniqueness(bytes32 nonce, uint8 b8) public {
        uint256 b = bound(b8, 0, NB - 1);
        _buy(b, nonce);
        vm.prank(seller);
        vault.closeEpoch();
        assertEq(vault.salesCount(0), 1);
        uint256 vb = vm.getBlockTimestamp() + 1 hours;
        bytes memory sig = _sign3009(buyerPks[b], buyers[b], address(vault), PRICE, vb, nonce);
        vm.expectRevert(BellwetherVault.DuplicateSale.selector);
        vault.settleX402(buyers[b], PRICE, 0, vb, nonce, sig);
        // a different buyer may reuse the same nonce value (key is (from, nonce)), into the open epoch
        uint256 o = (b + 1) % NB;
        _buy(o, nonce);
        assertEq(vault.salesCount(0), 1, "closed epoch unchanged");
        assertEq(vault.salesCount(1), 1);
        (uint128 ep,) = vault.saleOf(buyers[o], nonce);
        assertEq(ep, 1);
    }

    // =========================================================================================
    // Invariant 10: blacklisted buyers in a batch
    // =========================================================================================

    // blacklist-fuzz state (keeps the stack small for the non-IR coverage build)
    uint256 internal bMask;
    uint256 internal bN;
    uint256 internal bRefund;
    uint256[NB] internal bBefore;

    function testFuzz_blacklistedBuyersBatch(uint8 mask, uint8 batch8, uint8 n8, uint8 liable8) public {
        bMask = mask;
        bN = bound(n8, 5, 16);
        uint256 e = _toCourt(bN);
        uint256 liable = bound(liable8, 0, K);
        for (uint256 s; s < K; ++s) {
            arb.giveRuling(_disputeOf(e, s), s < liable ? 1 : 2);
        }
        vault.finalize(e);
        bRefund = (PRICE * liable) / K;
        for (uint256 i; i < NB; ++i) {
            bBefore[i] = usdc.balanceOf(buyers[i]);
            if (_bl(i)) usdc.setBlacklisted(buyers[i], true);
        }
        _drainDistribute(e, bound(batch8, 1, 16));
        uint256 owedSum;
        for (uint256 i; i < NB; ++i) {
            owedSum += _checkBuyer(i);
        }
        assertEq(vault.totalOwed(), owedSum);
        vault.release(e);
        assertEq(usdc.balanceOf(address(vault)), owedSum, "owed stays in the vault");
        for (uint256 i; i < NB; ++i) {
            _pullOwed(i);
        }
        assertEq(vault.totalOwed(), 0);
        assertEq(usdc.balanceOf(address(vault)), 0);
        assertEq(vault.refunded(), bN * bRefund);
    }

    function _bl(uint256 i) internal view returns (bool) {
        return (bMask >> i) & 1 == 1;
    }

    function _checkBuyer(uint256 i) internal view returns (uint256 owed) {
        uint256 count = bN / NB + (i < bN % NB ? 1 : 0);
        owed = vault.owed(buyers[i]);
        assertEq(owed, _bl(i) ? count * bRefund : 0);
        assertEq(usdc.balanceOf(buyers[i]) - bBefore[i], _bl(i) ? 0 : count * bRefund);
    }

    function _pullOwed(uint256 i) internal {
        if (vault.owed(buyers[i]) == 0) return;
        vm.prank(buyers[i]);
        vm.expectRevert(abi.encodeWithSelector(MockUSDC.Blacklisted.selector, buyers[i]));
        vault.claimOwed(); // still blacklisted: reverts, nothing changes
        usdc.setBlacklisted(buyers[i], false);
        vm.prank(buyers[i]);
        vault.claimOwed();
        vm.prank(buyers[i]);
        vm.expectRevert(BellwetherVault.NothingOwed.selector);
        vault.claimOwed();
    }

    receive() external payable {}
}
