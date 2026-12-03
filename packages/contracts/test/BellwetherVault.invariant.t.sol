// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, console2} from "forge-std/Test.sol";
import {BellwetherVault} from "../src/BellwetherVault.sol";
import {VaultHandler} from "./invariant/VaultHandler.sol";

/// @notice Handler-based invariant tests for spec §8 (docs/spec/vault-v0.md). The handler drives random
///         sequences of sales, commits, closes, VRF requests/fulfilments (live, stale, foreign, repeated),
///         claims, draws, disclosures (honest and tampered), filings, rulings (0/1/2 and attacks),
///         spare replacements, finalize, batched distribute, claimOwed, release, blacklisting, donations,
///         arbitration cost changes, fee top-ups/withdrawals and time warps. The vault's USDC is a probe
///         token that tries to re-enter every money-out function on each payout.
/// forge-config: default.invariant.runs = 128
/// forge-config: default.invariant.depth = 80
/// forge-config: default.invariant.fail-on-revert = true
contract BellwetherVaultInvariantTest is Test {
    VaultHandler internal h;
    BellwetherVault internal vault;

    function setUp() public {
        h = new VaultHandler();
        vault = h.vault();
        bytes4[] memory sel = new bytes4[](30);
        sel[0] = VaultHandler.buy.selector;
        sel[1] = VaultHandler.buy.selector; // weight sales x3
        sel[2] = VaultHandler.buy.selector;
        sel[3] = VaultHandler.commit.selector;
        sel[4] = VaultHandler.close.selector;
        sel[5] = VaultHandler.requestVrf.selector;
        sel[6] = VaultHandler.fulfil.selector;
        sel[7] = VaultHandler.claim.selector;
        sel[8] = VaultHandler.draw.selector;
        sel[9] = VaultHandler.disclose.selector;
        sel[10] = VaultHandler.fileDisputes.selector;
        sel[11] = VaultHandler.giveRuling.selector;
        sel[12] = VaultHandler.attackRule.selector;
        sel[13] = VaultHandler.replaceRefused.selector;
        sel[14] = VaultHandler.finalize.selector;
        sel[15] = VaultHandler.distribute.selector;
        sel[16] = VaultHandler.claimOwed.selector;
        sel[17] = VaultHandler.release.selector;
        sel[18] = VaultHandler.blacklist.selector;
        sel[19] = VaultHandler.donate.selector;
        sel[20] = VaultHandler.setCost.selector;
        sel[21] = VaultHandler.warp.selector;
        sel[22] = VaultHandler.withdrawFees.selector;
        for (uint256 i = 23; i < 29; ++i) {
            sel[i] = VaultHandler.advance.selector; // weight lifecycle progress x6
        }
        sel[29] = VaultHandler.expire.selector; // v0.1 F8
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
        targetContract(address(h));
    }

    /// Every illegal action the handler attempted was rejected, and every legal one succeeded with the
    /// modelled effect (covers the per-call parts of invariants 1, 3, 4, 5, 6, 7, 10, 12).
    function invariant_handlerModelHolds() public view {
        assertEq(h.violations(), 0, h.lastViolation());
    }

    /// 1. Σ refunds(e) ≤ revenue(e); each refund ≤ amount (per-refund check in the handler).
    function invariant_1_refundsBounded() public view {
        for (uint256 i; i < h.closedCount(); ++i) {
            uint256 e = h.closed(i);
            BellwetherVault.Epoch memory ep = vault.epochView(e);
            assertLe(ep.paidOut, ep.revenue, "paidOut > revenue");
            assertEq(ep.paidOut, h.ghostRefundSum(e), "paidOut != sum of Refund events");
            assertEq(ep.revenue, h.ghostRevenue(e), "revenue != ghost");
        }
    }

    /// 2. Balance ≥ Σ unreleased revenue + Σ owed; surplus never paid to the seller.
    function invariant_2_solvencyAndSurplus() public view {
        uint256 bal = h.usdc().balanceOf(address(vault));
        uint256 unreleased = vault.epochView(vault.currentEpoch()).revenue;
        for (uint256 i; i < h.closedCount(); ++i) {
            BellwetherVault.Epoch memory ep = vault.epochView(h.closed(i));
            if (!ep.released) unreleased += ep.revenue - ep.paidOut;
        }
        assertGe(bal, unreleased + vault.totalOwed(), "insolvent");
        assertEq(bal, vault.accounted() - vault.released() - vault.refunded() + h.ghostDonations(), "USDC books");
        assertEq(vault.surplus(), h.ghostDonations(), "surplus");
        assertEq(h.usdc().balanceOf(h.seller()), h.ghostSellerReceived(), "seller got unmodelled USDC");
        assertEq(vault.released(), h.ghostSellerReceived());
        assertLe(vault.released(), vault.accounted(), "seller paid more than sales");
    }

    /// 3. Each sale paid at most once (handler counts Refund events per sale); cursor never passes n and a
    ///    distributed epoch has walked every sale.
    function invariant_3_eachSaleOnce() public view {
        for (uint256 i; i < h.closedCount(); ++i) {
            uint256 e = h.closed(i);
            BellwetherVault.Epoch memory ep = vault.epochView(e);
            uint256 n = vault.salesCount(e);
            assertLe(ep.distributeCursor, n);
            if (h.finalized(e) && ep.status == BellwetherVault.Status.Settled) {
                assertEq(ep.distributeCursor, n, "settled before all sales walked");
                for (uint256 j; j < n; ++j) {
                    assertEq(h.refundCount(e, j), 1, "sale not refunded exactly once");
                }
            }
        }
    }

    /// 4. Only the arbitrator sets a ruling; ruling ∈ {0,1,2}; set once; vault mirrors the arbitrator.
    function invariant_4_rulings() public view {
        uint256 count = h.arb().disputeCount();
        for (uint256 id; id < count; ++id) {
            (,, uint256 ar, bool aruled) = h.arb().disputes(id);
            (,, bool known, bool vruled, uint8 vr) = vault.disputes(id);
            assertTrue(known, "arbitrator dispute unknown to vault");
            assertEq(vruled, aruled, "ruled flag mismatch");
            assertLe(vr, 2);
            if (aruled) assertEq(vr, ar, "ruling mismatch");
        }
    }

    /// 5. Sampling only after Closed; distinct indices < n equal to the pure sampler; request map consistent.
    function invariant_5_sampling() public view {
        uint256 want = uint256(vault.k()) + vault.spares();
        for (uint256 i; i < h.closedCount(); ++i) {
            uint256 e = h.closed(i);
            BellwetherVault.Epoch memory ep = vault.epochView(e);
            if (ep.vrfRequestId != 0) assertEq(vault.requestToEpochPlus1(ep.vrfRequestId), e + 1);
            if (ep.sampledAt == 0) continue;
            assertTrue(ep.wordSet && ep.closedAt != 0 && ep.sampledAt >= ep.closedAt, "sampled before close/word");
            uint256 n = vault.salesCount(e);
            uint256[] memory idx = vault.computeSample(ep.word, n, want);
            BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
            assertEq(sl.length, idx.length);
            for (uint256 a; a < sl.length; ++a) {
                assertEq(sl[a].saleIndex, idx[a]);
                assertLt(idx[a], n);
                for (uint256 b = a + 1; b < sl.length; ++b) {
                    assertTrue(idx[a] != idx[b], "duplicate sample index");
                }
            }
        }
    }

    /// 6. Frozen epochs are never released (release model in the handler); claims only before holdbackEnd.
    ///    Here: every released epoch without court was unfrozen, and an epoch with a claimant only ever paid
    ///    the seller after a court ruling.
    function invariant_6_frozenNeverReleased() public view {
        for (uint256 i; i < h.closedCount(); ++i) {
            uint256 e = h.closed(i);
            BellwetherVault.Epoch memory ep = vault.epochView(e);
            if (!ep.released) continue;
            if (ep.claimant != address(0) || ep.audited) {
                assertTrue(h.finalized(e), "frozen epoch released without court");
            }
        }
    }

    /// 7. No sale recorded into a closed epoch; (from, nonce) unique (replays rejected in the handler).
    function invariant_7_salesOnlyWhileOpen() public view {
        uint256 total = vault.salesCount(vault.currentEpoch());
        for (uint256 i; i < h.closedCount(); ++i) {
            uint256 e = h.closed(i);
            assertEq(vault.salesCount(e), h.ghostSalesAtClose(e), "sale added after close");
            total += vault.salesCount(e);
        }
        assertEq(total, h.ghostSales());
        assertEq(vault.accounted(), h.ghostSales() * h.PRICE());
    }

    /// 8. decided == 0 (all refused) never releases revenue to the seller.
    function invariant_8_allRefusedPaysNothing() public view {
        for (uint256 i; i < h.closedCount(); ++i) {
            uint256 e = h.closed(i);
            if (!h.allRefused(e)) continue;
            (uint256 l, uint256 d) = vault.harmRate(e);
            assertEq(l, d);
            assertEq(h.ghostReleased(e), 0, "all-refused epoch paid the seller");
        }
    }

    /// 9. Re-entrancy on distribute / claimOwed / release from inside a payout never succeeds.
    function invariant_9_noReentry() public view {
        assertEq(h.usdc().reentrySuccess(), 0);
    }

    /// 10. Blacklisted buyers never block a batch (handler flags any distribute revert); owed adds up.
    function invariant_10_owedAddsUp() public view {
        uint256 sum;
        for (uint256 b; b < h.NB(); ++b) {
            sum += vault.owed(h.buyers(b));
        }
        assertEq(sum, vault.totalOwed());
    }

    /// 11. Σ paidOut + seller remainder == revenue exactly, per released epoch.
    function invariant_11_conservation() public view {
        for (uint256 i; i < h.closedCount(); ++i) {
            uint256 e = h.closed(i);
            BellwetherVault.Epoch memory ep = vault.epochView(e);
            if (!ep.released) continue;
            assertEq(h.ghostReleased(e) + ep.paidOut, ep.revenue, "paidOut + remainder != revenue");
            if (!h.finalized(e)) assertEq(ep.paidOut, 0);
        }
    }

    /// 12. Exactly arbitrationCost per dispute; ETH books balance; courtPending matches the frozen set.
    function invariant_12_feesExact() public view {
        assertEq(address(h.arb()).balance, h.ghostArbPaid(), "arbitrator paid != sum of costs");
        assertEq(address(vault).balance, vault.feePool(), "vault ETH != feePool");
        uint256 pending;
        for (uint256 i; i < h.closedCount(); ++i) {
            BellwetherVault.Epoch memory ep = vault.epochView(h.closed(i));
            bool live = ep.status == BellwetherVault.Status.Closed || ep.status == BellwetherVault.Status.InCourt;
            // v0.1 F5: counted from the claim, or from the moment an audited word is known (epochView.audited is live)
            if (live && (ep.claimant != address(0) || ep.audited)) pending++;
        }
        assertEq(vault.courtPending(), pending, "courtPending");
    }

    /// @dev Guards the handler itself: a fixed pseudo-random walk must reach the deep states (court, spares,
    ///      finalize, distribute, release after court) that the invariants are about, then all invariants hold.
    function test_handlerReachesDeepStates() public {
        for (uint256 i; i < 600; ++i) {
            uint256 r = uint256(keccak256(abi.encode(i)));
            if (r % 7 == 0) h.giveRuling(r, 0); // extra refusals so spares get used
            else if (r % 11 == 0) h.blacklist(r >> 8, (r >> 16) % 2 == 0);
            // forge-lint: disable-next-line(unsafe-typecast)
            else if (r % 13 == 0) h.attackRule(address(uint160(r >> 32)), r >> 8, r >> 16);
            // forge-lint: disable-next-line(unsafe-typecast)
            else if (r % 17 == 0) h.fulfil(r >> 8, r >> 16, uint8(r >> 24));
            else h.advance(r >> 8, r >> 128);
        }
        assertGt(h.hits("finalize"), 0, "finalize");
        assertGt(h.hits("distributed"), 0, "distributed");
        assertGt(h.hits("release after court"), 0, "release after court");
        assertGt(h.hits("release no court"), 0, "release no court");
        assertGt(h.hits("replace"), 0, "replace");
        assertGt(h.hits("claim"), 0, "claim");
        assertGt(h.hits("disclose"), 0, "disclose");
        assertGt(h.usdc().probes(), 0, "reentry probes");
        // v0.1 F8: then let every epoch still in court or waiting for a word time out, and drive the rest
        for (uint256 i; i < h.closedCount(); ++i) {
            h.expire(i, 40 days);
        }
        assertGt(h.hits("expire"), 0, "expire");
        for (uint256 i; i < 200; ++i) {
            h.advance(i, uint256(keccak256(abi.encode("post", i))));
        }
        invariant_handlerModelHolds();
        invariant_1_refundsBounded();
        invariant_2_solvencyAndSurplus();
        invariant_3_eachSaleOnce();
        invariant_4_rulings();
        invariant_5_sampling();
        invariant_6_frozenNeverReleased();
        invariant_7_salesOnlyWhileOpen();
        invariant_8_allRefusedPaysNothing();
        invariant_9_noReentry();
        invariant_10_owedAddsUp();
        invariant_11_conservation();
        invariant_12_feesExact();
        afterInvariantLog();
    }

    function afterInvariant() external view {
        afterInvariantLog();
    }

    function afterInvariantLog() internal view {
        console2.log("closed epochs", h.closedCount(), "disputes", h.arb().disputeCount());
        console2.log("claims", h.hits("claim"), "draws", h.hits("draw"));
        console2.log("disclosures", h.hits("disclose"), "refused", h.hits("refused"));
        console2.log("replacements", h.hits("replace"), "finalized", h.hits("finalize"));
        console2.log("all refused", h.hits("all refused"), "distributed", h.hits("distributed"));
        console2.log("release after court", h.hits("release after court"), "no court", h.hits("release no court"));
        console2.log("owed credits", h.hits("owed credit"), "claimOwed", h.hits("claimOwed"));
        console2.log("stale fulfils", h.hits("stale fulfil"), "re-requests", h.hits("vrf re-request"));
        console2.log("reentry probes", h.usdc().probes(), "expired", h.hits("expire"));
    }
}
