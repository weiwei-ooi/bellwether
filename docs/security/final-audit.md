# Final audit (Fri 4 Dec 2026, before class D)

A whole-system review run the day before class D (vault A, Sat 5 Dec 13:00 UTC). It covers the live Arbitrum Sepolia deployment, every off-chain package, the dashboard and the docs. Nothing was sent to a real network: reads only, plus anvil forks of Arbitrum Sepolia.

"The runbook" below means the operator runbooks for the class D and escrow runs; they were removed from the repo after the runs, and their results are in [docs/showcase.md](../showcase.md).

## Scope

- **Contracts:** `BellwetherVault` as deployed (smoke, A, B), the fast-forward vault and `MockArbitrator`, `BellwetherENSWriter`, and `BellwetherRefundConverter`.
- **Off-chain:** the facilitator, seller, buyers, watchdog, keeper, ops scripts, ENS sync and guard, the Uniswap signer and relayer, and the ffwd demo.
- **Dashboard:** `packages/web`, as source and as the static export.
- **Docs:** README, submission, TESTING, FEEDBACK, the class D run plan, the specs, and the earlier reviews.
- **Out of scope:** the escrow rail (`packages/escrow`, `src/escrow/*`), reviewed separately in [escrow-review.md](escrow-review.md).

Earlier reviews (w1, w2, ens, uniswap, night2) were read first. A fixed item was re-reported only if its fix was wrong or incomplete.

## Method

1. **Baseline.** Every suite was run before any change (results below).
2. **Finding rounds.** Finder agents worked in parallel, each through one lens:
   - funds and on-chain liveness;
   - keeper and ops state;
   - agents (seller, buyers, watchdog);
   - the dashboard: numbers against the chain, and robustness;
   - the docs' claims against the code and the chain.

   Each candidate came with a scenario, evidence (code lines, a chain read or a PoC) and a proposed fix.
3. **Three-vote verification.** Each candidate went to three independent skeptics, each told to refute it. It counts as **confirmed** only if at least 2 of the 3 could not. That gave 56 confirmed and 18 rejected (listed at the end).
4. **Fixes.** Each confirmed finding was fixed under these rules:
   - **Off-chain code:** fixed, with a regression test that fails on the pre-audit source and passes after. Checked by running each new test file in a worktree of `HEAD` with only the tests copied in.
   - **Docs:** corrected.
   - **On-chain defects:** the vault is 75 bytes under EIP-170, the live vaults are immutable, and the escrow diff guard (`test/escrow/EscrowVaultDiffGuard.t.sol`) pins `BellwetherVault.sol` byte for byte. So `src/BellwetherVault.sol` is unchanged. Each on-chain finding gets an off-chain or operational mitigation for the live demo, plus a v1 patch written below.

   Class D code paths (keeper, seller, facilitator, buyers, watchdog) got only minimal fixes, and none changes a step the runbook relies on, unless that step was the defect.

## Baseline (before any change)

| Check | Result |
|---|---|
| `forge test` (non-escrow) | 165 passed, 39 skipped (fork tests), 13 suites |
| Uniswap fork tests (`FORK_RPC_URL` = public RPC) | 39/39 |
| Fuzz 20,000 runs; invariants 2,000 × depth 50 | pass (14/14 invariants, 0 reverts) |
| vitest | facilitator 13, seller 28 (+1 skip), buyers 13 (+1), watchdog 16 (+1), keeper 40, ens 56, web 108, ffwd 16, uniswap 39 |
| `tsc --noEmit`, 12 packages | 0 errors |
| showcase verify, template check, ENS prove:acl, check:labels | pass |
| Fork e2e at the runbook's settings (concurrency 3) | **hung twice** (after 9 and 57 of 60 sales) |
| Fork e2e at concurrency 1 | pass 3 of 3: plain, with ffwd, and with a refused case (`E2E_REFUSE`) |
| Watchdog live-model test | not run (it reads the Anthropic key; needs Wei Wei's approval) |

## After the fixes

| Check | Result |
|---|---|
| `forge test` (whole repo, incl. escrow) | 283 passed, 0 failed, 51 skipped, 23 suites |
| `forge test --no-match-path 'test/escrow/*'` | 165 passed, 39 skipped (unchanged: no contract source changed) |
| vitest | facilitator 13, seller 30 (+1 skip), buyers 13 (+1), watchdog 21 (+1), keeper 56, ens 59, web 119, ffwd 22, uniswap 41 |
| `tsc --noEmit` | 0 errors in all 12 packages |
| New regression tests on the pre-audit source | **fail**, as intended. keeper: 9 of 9 behaviour tests fail (2 compatibility tests pass on both). seller 2/2, watchdog 5/5, uniswap 2/2, ens 2/3 (the third pins the old reading with `failsafeWeight: 1`), web 10/11 (the 11th is a pure function whose fix is in the component). ffwd and the harden/lookalike plans are new modules. |
| Dashboard | Built with `NEXT_PUBLIC_BASE_PATH=/bellwether`; `out/.nojekyll` present. Playwright smoke (`/`, `/mechanism`, `/seller/sage.bellwether.eth`, A epoch 1, smoke epoch 1, `/me`): all HTTP 200, 0 page errors, live chain reads render. The seller page says "the ENS record matches (rate, interval, epochs and sales)" for Sage's live record. |
| `harden.ts` on an anvil fork of the live deployments (`--impersonate`) | Removed smoke, B and ffwd as consumers; withdrew 0.00081 ETH (smoke) and 0.00162 ETH (B); closed A epoch 2 (empty), opening epoch 3; `--restore` added the consumers back. Against the public RPC with `--network fork`, it is refused by the new RPC guard. |
| `lookalike.ts` on the fork (disputes 226, 227) | 2 evidence items, 0 look-alikes |
| Fork e2e at concurrency 1 with the ffwd loop (final code; anvil :8830, 12 buyers + 5 watchdog buys, live Haiku watchdog) | **all checks passed**. 17/17 sales in the seller store (the store now also holds the pre-settle record), 17/17 receipts; the watchdog judged 3 supported and 2 unsupported and claimed after the close; 5 cases with one deployer Case file each; harm 4/5, 0.016 USDC per sale pushed; released. Fast-forward loop complete (1/3). |

## Confirmed findings

Status key:
- **Fixed:** code plus a regression test.
- **Docs:** text corrected.
- **Mitigated:** the on-chain behaviour is unchanged on the live vaults; an operational or off-chain measure removes or bounds the impact for the demo.
- **Open:** a residual risk, listed again at the end.

### On-chain (live vaults immutable)

| # | Sev | Finding | Status |
|---|---|---|---|
| F1 | medium | An outsider can force a court-ruled "liable" case on the audited vaults (smoke, B): a direct sale, then a permissionless close, VRF, draw and file, paid from the operator's VRF subscription and fee pool. The night-2 review said such epochs lapse. | **Mitigated.** `packages/ops/scripts/harden.ts` (plan in `ops/lib/harden.ts`, tests in keeper `final-audit.test.ts`) removes smoke, B and ffwd from the shared VRF subscription, so their `requestRandomness` reverts, and withdraws their fee pools, so no case can be paid. This holds only from the harden send, and only for a vault whose `courtPending` was 0 at that moment. An outsider who got an audited word on smoke or B earlier (a direct sale, a close, then `requestRandomness` while the vault was still a consumer) keeps `withdrawFees` blocked and can still draw and file. So the VRF and fee half is sent early on 5 Dec, and harden prints `NOT RETIRED` for such a vault, which the site then does not mark retired. The night-2 review is corrected. v1: gate `requestRandomness`/`fileDisputes` for epochs with no claim behind the audit route, or charge the caller. |
| F2 | medium | Vault A's epoch 2 is past `epochDuration`, so anyone can close it mid-swarm and split class D. | **Mitigated.** `harden.ts --close-empty-epoch` closes it while it is still empty (it refuses an epoch that has sales, or one only the seller may close yet). Class D then runs on epoch 3, which only the seller can close for an hour. |
| F20 | high | One VRF subscription is shared by four vaults, and `requestRandomness` is permissionless, so an outsider can drain it with cheap one-sale epochs on ffwd, smoke or B, and class D's claim never gets a word. | **Mitigated** by `harden.ts` (removeConsumer for every vault but A). It refuses while `pendingRequestExists` is true, because removeConsumer would revert. No `--restore` on Sat 5 Dec: the ffwd demo re-adds its own consumer when it next runs, after the escrow run's word. v1: one subscription per vault, or a fee charged to the requester. |
| F21, F25 | medium | Direct `settleX402` sales mixed into the class epoch are left out of the root. When sampled they cannot be disclosed and are ruled liable, which inflates Sage's harm rate and every refund. | **Fixed (keeper) + Mitigated.** `plan.ts`: an Open epoch holding sales the seller store does not cover is not closed (`--allow-foreign` overrides); only store-backed sales count toward `--min-sales`; the commit still goes out. Tests: keeper `final-audit.test.ts`. The runbook says to check with verify-epoch. On chain the vault still accepts such sales (v1: seller-only `voidSale`, which needs room under EIP-170; see night2). |
| F17 | medium | "An undisclosed sale counts as liable" is not enforced: if the juror refuses (ruling 0) an undisclosed sale's case, `replaceRefused` swaps in a spare, and the withheld cheat drops out of r̂. | **Docs** (README, mechanism page, vault-v0, w1 B-F1). **Open on chain**, v1 patch below. The patch fits under EIP-170 (5 bytes spare), but it changes 10 existing tests and breaks the escrow diff guard, so it was not applied the day before class D. |
| F49 | medium | A seller can prove its own equivocation to turn a court-ruled k/k liable epoch into a 1/1 fail-safe, which lowers its ENS harm rate. | **Fixed (guard).** `packages/ens/src/guard.ts` `guardRate` (mirrored in `web/src/lib/guard.ts`) counts each fail-safe epoch as `failsafeWeight` (default 5 = k) liable cases before comparing with the max. Tests: ens and web `final-audit.test.ts`. The ENS record itself is unchanged (writer `_checkConsistent`). v1: `_failSafe` sets liable = decided = min(k, n). |

### Keeper, seller, watchdog, ops (class D code)

| # | Sev | Finding | Status |
|---|---|---|---|
| F3 | medium | The keeper rewrites `docs/showcase.md` on every tick and deletes the hand-written class C and D sections. | **Fixed.** `ops/lib/flow.ts` `mergeShowcase` keeps everything from the first `## ` heading on, and the keeper writes the showcase only on a tick that changed a night-1 state. Test: merging into the real `docs/showcase.md` is byte-identical. |
| F4 | low | A re-commit that does not land overwrites `rec.committed`, so the root on chain has no saved tree. | **Fixed.** `store.ts` `recordCommit`/`committedFor`: one tree per root, looked up by `ep.responseRoot`. State written by the old keeper is still read. |
| F7 | low | The watchdog dies on a transient RPC error while waiting for the close; a plain re-run then targets the next epoch. | **Fixed.** `planClaimRetrying` retries until the deadline and logs the epoch. The runbook says to re-run with `--epoch`. |
| F8 | medium | `--network fork` trusted any RPC (a leftover `FORK_RPC_URL` from the forge fork tests is the public RPC). | **Fixed.** `ops/lib/config.ts`: `checkRpcUrl` in `networkFromArgs` (a fork must be loopback, a real network must not be) and `assertRpcMatches` (chain id; anvil for a fork; no dev node for a real network), awaited at startup in keeper, facilitator, seller, buyers fund and swarm, watchdog, fake-store, fund-fees and harden. Uniswap README note. |
| F22, F39 | low/medium | A seller killed mid-settle, or a buyer that disconnects during settlement, leaves a sale on chain with no store record: it cannot be committed or disclosed. | **Fixed.** `seller/src/app.ts` appends an unserved record before the facilitator settles, and records exactly once on `finish` or `close` (`served:false` if the response was not delivered). Tests: seller `final-audit.test.ts`. **Open:** the swarm may still pay a second time after such a disconnect (buyer-side; the first sale is now disclosable). |
| F24 | medium | Anyone can post a look-alike "Case file" on a dispute; the policy's tie-break cannot tell them apart. | **Mitigated.** `ops/scripts/lookalike.ts` (`ops/lib/lookalike.ts`, tested) lists every Case-file-named item not from the operator, and with `--send` posts a notice from the deployer that names the forgery and the genuine tx. The runbook runs it during the court phase. The dashboard already shows only the owner's. v1: put the owner in the template and the policy. |
| F26 | low | The watchdog's "verbatim quote" gate accepts any 12-character fragment of the section, so it does not stop an injected supporting quote. | **Docs.** The agent comment and the runbook now say the gate proves only that the quote is real source text. Stronger gates (quote must share the claim's key tokens; a second model call) were not added the day before class D. **Open.** |
| F45, F50 | low | The claim depended on the model calling `open_claim`, and a later change of verdict still sent it. | **Fixed.** `WatchdogTools.finalClaim()`: after the run, code claims if and only if every receipt is judged and one is unsupported; the model's call is logged. Tests: watchdog `final-audit.test.ts`. |
| F5, F23 | low | The ffwd demo is wedged by a third-party sale or close, or by one lost VRF fulfilment. | **Fixed.** `ffwd/lib/runs.ts` (`checkRun`, `freshEpochStep`, `vrfStep`) and `demo.ts`: unusable runs are abandoned, and a new run starts on a fresh epoch; re-request after `VRF_RETRY_AFTER`, and `expire()` at `holdbackEnd + VRF_TIMEOUT`. Tests: ffwd `final-audit.test.ts`. |
| F6 | low | One partial line in the orders JSONL crash-loops the Uniswap signer and relayer. | **Fixed.** `readOrders` skips malformed lines with a warning, and appends start on a fresh line. Tests: `uniswap/test/orders-partial.test.ts`. |
| F14 | low | The runbook says `cheatKind` for ground-truth.json; the file has `kind`. | **Docs.** |

### Dashboard

| # | Sev | Finding | Status |
|---|---|---|---|
| F9 | medium | A fail-safe epoch shows "0.00 USDC back per sale". | **Fixed** (per-buyer refund computed apart from `final`). |
| F10 | medium | Home hero, cards and the smoke line call a fail-safe epoch "Kleros judged". | **Fixed.** `epochOutcomes()` gives each vault's outcomes; Home uses `failSafeCard`, and fail-safe epochs are never featured. |
| F11 | low | Lapsed (N2-M1) epochs are counted as harm, and the ENS check says the record is stale. | **Fixed.** `lapsedEpoch`; totals and the seller page leave lapsed epochs out. |
| F56 | low | "ENS record matches" compared only the 2-digit rate. | **Fixed.** `vaultCheckFacts` compares rate, CI, epochs and sales, and says "differs from the vault" (not "has not caught up"). |
| F12 | low | A fake vault whose `arbitrator()` claims KlerosCore still got real Kleros content. | **Fixed.** `verifiedCourt`: unlisted vaults are "kleros" only if KlerosCore knows every dispute id; the Case-file filer for unlisted vaults is `SITE_DEPLOYER`. |
| F52 | low | An unlisted vault's `currentEpoch()` sized an array (tab hang). | **Fixed.** `otherEpochs`: at most 20 links. |
| F40 | medium | U+2028/U+2029 after `#` looped `parseBlocks` forever. | **Fixed.** |
| F27 | low | With no owner Case file, a stranger's evidence tx was linked as "Case file". | **Fixed** (SalePanel links it only when a Case file was parsed). |
| F28 | low | `vote:`/`evid:` cache keys ignored `fromBlock`. | **Fixed.** |
| F29, F42 | low | The timeline of an equivocation or VRF-timeout epoch showed wrong steps and hid refunds. | **Fixed.** The Distributed step uses the refunds; steps a no-sample fail-safe never had are "skipped". |
| F30 | low | An empty settled epoch read "seller was paid after the holdback". | **Fixed** (phase `empty`). |
| F31 | low | "Open to a claim" was shown after `holdbackEnd`. | **Fixed** (phase `claims-closed`). |
| F32 | low | RPC failures were shown as "Not in the case file" or "No juror justification". | **Fixed** (error states). |
| F33 | low | `OwedClaimed` was missing, so credited refunds were "to claim" forever. | **Fixed** (ABI and wording). |
| F41 | low | The ffwd page said labels were published only after the ruling. | **Fixed** (text). |
| F51 | low | The watchdog strip said "not in the sample" for a refused case. | **Fixed.** It shows the refused case; only counting slots count as sampled. |
| F53 | low | "Appeal window open" was shown during the Execution period. | **Fixed.** |
| F54 | low | The home hero skeleton stayed forever on a read error. | **Fixed** (ErrorBox with retry). |
| F13 | low | There was no `.nojekyll` for gh-pages. | **Fixed** (`public/.nojekyll`; the runbook checks `out/.nojekyll`). |

Tests: `packages/web/test/final-audit.test.ts` (11 tests).

### Docs

| # | Sev | Finding | Status |
|---|---|---|---|
| F15, F34 | medium | "A stolen keeper/writer key cannot whitewash" the record; the keeper daemon also loads the writer owner key. | **Docs** (README, submission). The keeper key can lower the rate by raising `decided`, and the owner key can move the payee. **Open:** run the ENS sync from a machine that does not hold the owner key. |
| F16 | medium | "Every step after a sale is permissionless". | **Docs.** Commit, early close and disclose need the seller key. |
| F18 | low | Stale test counts. | **Docs** (README, submission, TESTING). |
| F19 | low | The ENSIP-26 endpoint is `127.0.0.1`. | **Docs** (it is a placeholder). Changing the record is a real ENS write: Wei Wei's call. |
| F35 | low | The review list omitted night-2; "every finding fixed" is not true of the live bytecode. | **Docs.** |
| F36 | low | "Every cheat cites the wrong section" is not true of class D. | **Docs.** |
| F37, F46 | low | FEEDBACK: 180k gas; "no usable reference pool". | **Docs.** |
| F38 | low | "Every number is read from the chain". | **Docs** (baked exceptions named; footer). |
| F43 | medium | "Buyer agents read ENS before paying"; no live buyer does. | **Docs.** |
| F44 | medium | "Opts in by changing one address". | **Docs.** |
| F47 | low | The README class C narrative put the claim before the close. | **Docs.** |
| F48 | low | "Nothing is hard-coded" (seller names are a build-time list). | **Docs.** |
| F55 | medium | "The policy treats an unbound IPFS file as not disclosed"; the live policy has no such rule. | **Docs** (README, w1-review, vault-v0). |

## v1 vault patch for F17 (not applied)

The patch is in `src/BellwetherVault.sol`:

- `replaceRefused` keeps a refused **undisclosed** slot instead of replacing it.
- `finalize` counts ruling 0 on an undisclosed slot as liable.

Runtime size: 24,571 bytes (5 spare). It changes the expectations of 10 existing tests (refusal and replacement paths), and the escrow copy must follow.

```diff
@@ replaceRefused
-        if (!d.ruled || d.ruling != 0) revert NotRefused();
+        if (!d.ruled || d.ruling != 0 || !_slots[epochId][active].disclosed) revert NotRefused();
@@ finalize
-            DisputeRef memory d = disputes[_slots[epochId][_activeSlot(epochId, i)].disputeId];
+            Slot storage sl = _slots[epochId][_activeSlot(epochId, i)];
+            DisputeRef memory d = disputes[sl.disputeId];
-            if (d.ruling == 0) {
+            if (d.ruling == 0 && sl.disclosed) {
@@
-                if (d.ruling == 1) liable++;
+                if (d.ruling != 2) liable++;
```

## Rejected findings (fewer than 2 of 3 votes)

| Finding | Why rejected |
|---|---|
| One RPC error in buildStatus writes an empty vault into keeper-status.json | Real code path, but the harm needs the operator to miss several obvious signs (`currentEpoch: "?"`) before publishing |
| Case-file catch-up has no per-dispute isolation | Cannot happen in normal operation; impact smaller than stated |
| Planted labels of cases in court derivable from repo files (N2-M5) | The derivation works, but the claimed impact on the court does not hold |
| Unlisted-vault pages lose events older than about 25 min | Not reachable in the shipped site |
| Sage's record leaves out the smoke vault's liable case | Refuted: smoke is a separate test seller, not Sage |
| Ops gas log rewritten through a fixed `.tmp` with no lock | Mechanism real, impact not reachable in practice |
| ENS guard does not vouch for amount or timeout | Known item, turned down earlier; smaller harm than stated |
| "The seller cannot swap answers" relies on buyers proving equivocation | Not refuted on the facts, but voted down as a defect of the documented design |
| Vault A has no audit lottery and the auditor's wallet is public | True, but a disclosed design choice, not a defect |
| The public dashboard is 5 commits behind | Refuted: based on a stale local tracking ref |
| "A seller can redeploy but not escape its record" | Refuted: the record is keyed by name, and the vault is re-pointed by the owner |
| One `eth_call` reads every sale; stuck above about 4,400 sales | Threshold and impact wrong for this demo |
| The buyer policy accepts any `maxTimeoutSeconds` | Reachable, but impact well below the stated medium |
| An answer containing the Case-file separator forges the dashboard's excerpt | Nobody who could exploit it gains a power they lack |
| Shared localStorage on weiwei-ooi.github.io | Mechanics accurate, but the attacker needs a page on the same origin |
| Class D cases depend on Kleros's testnet bot | Needs an outside outage, and the error is visible |
| Keeper state keyed by class and epoch breaks after a redeploy | Needs a manual step no plan calls for |
| The ffwd juror bot dies on its first transient error | Impact overstated; the lower layers absorb most triggers |

## Residual risks for class D

Status (5 Dec): Wei Wei approved the hardening sends before class D; the smoke vault and vault B were retired (README, 'Retired 5 Dec').

1. **Hardening was not yet applied on the real network at the time of this review.** F1 and F20 were open until the deployer ran `harden.ts --send` (planned early, before 12:00), and F2 was open until the `--send --close-empty-epoch` step planned for 12:50. That was a real-network action and Wei Wei's decision. Without it:
   - anyone could still drain the shared VRF subscription, force court cases on smoke or B, or close A's epoch mid-swarm;
   - the keeper's foreign-sale gate and verify-epoch would then show the damage, but could not prevent it.

   `--restore` was not to be run after the word: the ffwd demo's own deploy step adds the ffwd consumer back when it next runs, after the escrow run's word. Smoke and B stay removed.
2. **The VRF drain is not fully closed.** Requests already pending at harden time keep `pendingRequestExists` true, and harden then refuses: wait for them (or 24 h) and re-run. Vault A itself stays a consumer, so a one-sale epoch on A could still request a word. A's `epochDuration` is 3600 s, so an outsider gets at most one such epoch an hour, at about 0.00003 ETH a request against 0.0059 ETH in the sub: far too slow to drain it before the deadline. Vault A also stays open to complaints after class D, and harden does not change that (F1 takes only smoke, B and ffwd off the subscription). Anyone can pay one sale straight into A's next epoch without going through Sage, so Sage never answers it. After an hour they can close the epoch and open a claim, paying the court fee with their own 0.00081 ETH bond. The case then reads "not disclosed", so the court can rule that one-sale epoch 1 of 1 not as promised. The dashboard would show that epoch on Sage's page and in the vault's rate, and flag that the ENS record differs from the vault. That is accurate, but it is not an epoch Bellwether ran: do not sync ENS from it without Wei Wei. v1: accept a claim only for sales the seller actually served.
3. **Outsider sales can still land in the class epoch** (settleX402 is permissionless). The keeper will hold instead of closing, and the operator must decide: void the run, or close with `--allow-foreign` and treat the epoch as contaminated. Do not sync ENS from a contaminated epoch without Wei Wei.
4. **F17 (refused undisclosed case replaced by a spare)** is live on every deployed vault. In class D the keeper discloses every drawn slot from the store, so this needs a withheld disclosure. It is documented, not fixed.
5. **The watchdog quote gate (F26)** does not stop an injected "supporting quote". The cheat mix uses no such injection; the system prompt is the only defence.
6. **Look-alike Case files (F24)** are answered by a notice after the fact. The juror can still read the forgery first.
7. **ENS trust (F15/F34).** The keeper machine holds the writer owner key. The dashboard now flags any mismatch in rate, CI, epochs or sales against the vault.
8. **Fork rehearsal flakiness.** The upstream RPC stalls anvil at concurrency 3; the runbook now says concurrency 1.
9. **The live-model watchdog test** (`WATCHDOG_LIVE_LLM=1`) was not run, because it needs Wei Wei's approval to read the key. The fork e2e exercises the live model end to end.
10. **Not redeployed.** The dashboard fixes take effect on the next gh-pages deploy, and the keeper, seller and watchdog fixes on the next process start. Processes already running on the old code keep the old behaviour.

## Round 2 (Fri 4 Dec, afternoon): second whole-system pass, escrow rail included

A second finder and three-vote round over the same scope plus the escrow rail (`packages/escrow`, `src/escrow/*`). 16 findings were confirmed and 7 rejected (listed below). Nothing was sent to a real network: reads only, plus anvil forks of Arbitrum Sepolia (ports 8900-8999). No contract source changed. The deployed exact-rail vault is immutable, and none of the 16 needed an escrow contract change (see A2-2/A2-5 for why `operator.authorize` stays permissionless). The escrow findings are also written up in `escrow-review.md`, section 3c.

Every fix has a regression test. Each new test file was run against the pre-round-2 sources (the round-1 commit `95ae3b3`, swapped into the tree and then restored):
- escrow `keeper.round2.test.ts` + `seller.test.ts`: 10 of 12 fail (the 2 that pass are negative controls: "allow-foreign closes" and "no defence when nobody funded");
- keeper `audit-round2.test.ts`: all 15 harden and look-alike tests fail. The 4 appeal-planner tests and `liveChecks.test.ts` test new modules.

### Findings

| # | Sev | Finding | Status |
|---|---|---|---|
| A2-1 | low | `harden.ts --close-empty-epoch` re-checked nothing before `closeEpoch()`, which takes no epoch id, and sent it after 5 other txs. A sale that landed in that window was closed into epoch 2, and the script still printed "(empty)" and exited 0. | **Fixed.** The close is sent **first** (`ops/lib/harden.ts`). Immediately before sending, `closeEmptyEpochPrecheck` re-reads `currentEpoch`, status and `salesCount` and refuses on any change. Afterwards `closeEmptyEpochResult` requires epoch N to be Settled (5) with 0 sales. Any failure is printed and the script exits 1. If the new epoch already holds sales, harden prints a WARNING. Tests: keeper `audit-round2.test.ts`. Fork: `--send --close-empty-epoch` then `--restore` on the live deployments, as in round 1. Three race reruns (an outsider sale sent during harden: after the plan, after the first removeConsumer, and from the mempool) all ended with epoch 2 Settled and empty and the sale in epoch 3, with the WARNING printed. |
| A2-2, A2-5 | medium | The escrow keeper did not get round 1's F21 foreign-sales gate. Anyone can call `operator.authorize` directly, and a lost seller record has the same effect. Such a sale is in the vault but not in the store. The keeper still committed and closed, with no log. A sampled foreign sale cannot be disclosed, is ruled liable, and raises r̂ for every buyer. `live.ts report` still passed. | **Fixed (keeper + report).** `EscrowKeeper.facts()` passes `foreignSales` and `allowForeign`. An Open epoch with uncovered sales is held, and the sale indices are logged and kept in `rec.foreign`. `--allow-foreign` closes it anyway, and the epoch is then contaminated. `live.ts report` fails on any vault sale that has no seller-store record (`coverageChecks`). Runbook 4.8 checks this. Tests: escrow `keeper.round2.test.ts`, `liveChecks.test.ts`. **On chain:** `operator.authorize` stays permissionless. Restricting it to the facilitator relayer is a contract and spec change (any party may relay a buyer's signed payment today) that was not made the day before the live run; it is listed for v1. The gate plus the report check stop the close and make the contamination visible. |
| A2-3, A2-4, A2-10 | medium | The escrow seller wrote its store record only from the handler, on `finish`. With the x402 `escrow` flow, `authorize` is settled **before** the handler runs. A settle that fails after `authorize` is mined (for example from 1 unit of USDC sent to the TokenStore mid-settle), a buyer disconnect, or a seller stop mid-buy all left a paid, held sale with no record, so it could not be disclosed. If the answer failed after settlement, the seller replied 503 "not charged" while the 0.02 USDC was in escrow. escrow-review E5 claimed a `served:false` record that was never written. | **Fixed.** `packages/escrow/src/seller.ts`: a pre-middleware composes the answer and signs the receipt **before** `paymentMiddleware`. If that fails, the buyer gets 503 "answer unavailable, not charged (nothing was settled)", which is now true. An `onBeforeSettle` hook appends the unserved record synchronously before the facilitator relays `authorize`, and aborts the settle if the payment is unknown or the write fails. The handler then records once, on `finish` or `close`. Tests: escrow `seller.test.ts`, using the real app, middleware and buyer client with a scripted facilitator: killed mid-settle, disconnect, settle failure after authorize, and answer failure (refused before settlement). E5 is corrected in escrow-review. |
| A2-6 | low | `live.ts report` failed for good if anyone sent 1 base unit of USDC to the operator, vault or TokenStore. | **Fixed.** `balanceChecks` requires TokenStore ≥ the amount still held. Any surplus, and any USDC on the vault or operator, is listed under `notes` as an unsolicited deposit and is not a failure. Tests: `liveChecks.test.ts`. Fork: the report passed before and after 1-unit dust to all three. |
| A2-7 | low | `deploy.ts` wrote its deployment file only at the end. A failure after the vault and operator were mined left no file, so the documented re-run deployed a second rail. | **Fixed.** A deploy journal (`state/<net>-escrow-deploy-journal.json`) is written before the first tx and after each step. `deploy.ts` refuses while a journal exists unless `--resume` (finish the same rail) or `--again`. `--resume` skips steps already done (contracts found by their nonce address, `setTemplateId` if already set, `fundFees` only the shortfall). Preflight shows `deployment: PARTIAL`. Fork scenario: fundFees fails, the plain re-run is refused (exit 2), and `--resume` finishes the same vault with no second rail. |
| A2-8 | medium | `lookalike.ts` missed look-alike names that use a homoglyph (Cyrillic а, і), zero-width or fullwidth characters, punctuation, spacing or leet. | **Fixed.** `ops/lib/lookalike.ts`: names are compared on a skeleton (NFKC, confusables, leet, punctuation and spacing removed). A non-owner item that quotes the genuine Case file's response hash or CID is also flagged, whatever its name. Tests: keeper `audit-round2.test.ts` (8 name tricks, a hash-quoting item, and an ordinary comment that must not be flagged). |
| A2-9 | low | `lookalike.ts` took the operator's own notice as the "genuine" Case file and posted the same notice again on every run. | **Fixed.** Only an owner item with the exact `Case file: sale N of M` shape and a fileURI is genuine; notices never are. The keeper's recorded `evidenceTx` (`--status`, keeper-status.json) wins over any guess. A look-alike already named by an owner notice is `answered`, and `--send` skips it. Tests: keeper `audit-round2.test.ts`. |
| A2-14 | medium | Evidence can be posted on a dispute id before the dispute exists (ids are sequential and the runbook published the predicted ones), and the runbook ran `lookalike.ts --from-block <filing block>`, which missed it. `flow.ts` said such evidence was impossible. | **Fixed.** `--from-block` now defaults to the class vault's deployment block. The runbook drops the filing block and runs the check right after filing. The `flow.ts` comment is corrected. Fork: a forgery posted before `fileDisputes`, plus a Cyrillic forgery, are both found with the default range. The keeper does not yet scan for them in the filing tick (operator check only). |
| A2-11 | medium | The escrow keeper cached a rejected constants promise: one failed RPC read on the first tick stalled every epoch until restart. | **Fixed.** Only a resolved value is cached. Tests: escrow `keeper.round2.test.ts`. Fork PoC: tick 2 commits and closes. |
| A2-12 | low | Round 1's F4 (one saved tree per root) was not ported to the escrow keeper. A re-commit that did not land left no tree for the root on chain, so every sampled sale was filed undisclosed. | **Fixed.** `recordCommit`/`committedFor` from `keeper/src/store.ts`. Tests: escrow `keeper.round2.test.ts`. Fork PoC (`--allow-foreign`, late record, re-commit mined past `COMMIT_GRACE`): the sale under the on-chain root is disclosed. Sales the root never covered are foreign (A2-2). |
| A2-13 | low | `live.ts fund` topped up the USDC of buyers who had already paid, and so re-armed them for a second buy. Runbook section 5 used it for gas top-ups. | **Fixed.** A buyer with any escrow payment (buyer file, keeper state, or `EscrowSale` log) is never re-funded. `--keys-only` tops up ETH only, and runbook section 5 now uses it. Tests: `liveChecks.test.ts`. Fork: confirmed after 3 buys. |
| A2-15 | high | Kleros appeal override: if one side alone funds an appeal, its choice wins for free (`currentRuling` overridden, contributions refunded), and no Bellwether component funded the other side. A seller could reverse a liable epoch, and an outsider could void an honest one. This applies to both rails, since they share KlerosCore and `vault.rule`. | **Mitigated (both keepers) + alerts.** `ops/lib/appeal.ts` reads the dispute kit (`getFundedChoices`, `appealPeriod`, `appealCost`, `WINNER_STAKE_MULTIPLIER`). When another choice is funded and the jurors' ruling is not, the keeper funds the ruling with `appealCost × (1 + winner multiplier)` (0.00378 ETH today) before the period ends. That forces a real new round instead of a free override. The exact keeper does this through `followDispute` (DEPLOYER); the escrow keeper does it in `followKleros` (keeper 9100). The cap is 0.005 ETH per case (`BELLWETHER_APPEAL_DEFENCE_CAP_WEI`, `--appeal-defence-cap-wei`; 0 disables it). Over the cap, on a tie, or after the window, the keeper alerts instead. An executed override is recorded as contamination: `appealAlerts` in the keeper state and status, an `overridden` flag on each dispute in the escrow report, and a report failure. `ops/scripts/appeal-guard.ts` is the operator's read-only check (exit 2 on an override) and the manual fallback (`--send`, `--withdraw`). Tests: keeper `audit-round2.test.ts` (planner), escrow `keeper.round2.test.ts`, and `appeal.fork.test.ts`: the real KlerosCore and DisputeKitClassic on a fork, 3 impersonated jurors vote 2, an outsider funds only 1, the keeper funds 2, and a second round is created. It passed on the fork; it is skipped without `ESCROW_FORK_TESTS=1`. `appeal-guard.ts` was also run read-only on a fork against disputes 226/227. Known false alarm: Kleros also sets `overridden` when the only funded choice is the jurors' own ruling (anyone can fund the winning side alone, and gets the fee back), so these checks flag it although the ruling is unchanged; the runbooks say to compare the ruling with the juror votes before treating it as contamination. v1: make the vault treat an overridden ruling like a refusal, unless the only funded choice is the jurors' own winning choice (not tied). |
| A2-16 | medium | Settlement is permissionless. If anyone else settled first, or the keeper's own `settleBatch` receipt was lost, the keeper marked the payments `Done` with no tx or amounts, and the report read them as reclaims and passed. | **Fixed.** `settleReady`/`retryVoids` rebuild `settleTx`, `captured`, `voided` and `voidOk` from the operator's `EscrowSettled`/`VoidRetried` logs (from the authorize block), including entries a failed batch skipped. In the report, 0/0 counts as a reclaim only with the escrow's `PaymentReclaimed`; a settled payment without a record fails. Tests: escrow `keeper.round2.test.ts`, `liveChecks.test.ts`. Fork PoCs (outsider settles first; receipt lost): every payment carries its settle tx and split. |

### Checks after the round-2 fixes

| Check | Result |
|---|---|
| `forge test` (whole repo) | 283 passed, 0 failed, 51 skipped, 23 suites (no contract source changed) |
| vitest | escrow 92 (+5 skipped: fork suites), keeper 75, seller 30 (+1), web 119, watchdog 21 (+1), ffwd 22 |
| `tsc --noEmit` | 0 errors: escrow, keeper, ops, seller, web, watchdog, ffwd |
| Escrow fork e2e (`packages/escrow/scripts/e2e-fork.sh`, anvil :8950, final code) | **all checks passed**: r = 1/3, 4 disputes (1 refused, spare filed), settleBatch 6 + 2, buyer reclaim, TokenStore/vault/operator at 0 USDC. `data/escrow-report-fork.json` regenerated |
| `appeal.fork.test.ts` (real KlerosCore, anvil :8901) | pass |
| `harden.ts --send --close-empty-epoch`, `--restore` (fork of the live deployments, `--impersonate`) | close sent first; A epoch 2 Settled and empty; smoke, B and ffwd removed and then restored; fee pools withdrawn |

### Rejected in round 2 (fewer than 2 of 3 votes)

- harden stops at one pending VRF request anywhere on the shared sub;
- outsiders can force paid cases on the always-audited escrow vault (F1/F20 inherited);
- runbook order lets the auto-roll close escrow epoch 0 with no root;
- F17 inherited by the escrow vault;
- the escrow `--fork` network trusts a leftover `FORK_RPC_URL` (F8 not ported);
- the exact seller's pre-settle record has `epoch:null`;
- after harden, the escrow run's "class D is done" check is already true at 12:40.

### Round-2 residual risks

1. **The appeal defence needs a funded key and a live keeper in the appeal window.** The losing side can fund only in the first half of the 45-minute appeal period, and the winner until the end. The keeper must tick in that window.
   - **Exact rail:** DEPLOYER pays about 0.0038 ETH per attacked case (5 cases: 0.019 ETH).
   - **Escrow rail:** keeper 9100 is funded for 0.006 ETH, which covers about one defence. Beyond that its sends fail, and `appeal-guard.ts --send` from DEPLOYER is the fallback.
   - Defended contributions on the winning side come back through `withdrawFeesAndRewards` after the appeal round (`appeal-guard.ts --withdraw` for DEPLOYER; for keeper 9100 it is not scripted).
   - An attacker who funds both rounds can keep forcing new rounds. Each one is a real jury, not a free override.
2. **`operator.authorize` is still permissionless.** Outsider sales in the escrow class epoch are now held and reported, but they still void the run's measurement (contamination); they cannot be prevented.
3. **Look-alikes are still answered after the fact,** and only when the operator runs `lookalike.ts`. The keeper does not scan new dispute ids itself.
4. **The exact-rail fork e2e was not rerun for round 2.** Its rulings are simulated, so it never reaches the appeal check. The class D code changed only in `followDispute`'s appeal check (wrapped so it never throws), keeper logging and status, `harden.ts` and `lookalike.ts`.
