# Final audit (Fri 4 Dec 2026, before class D)

A whole-system review run the day before class D (vault A, Sat 5 Dec 13:00 UTC). It covers the live Arbitrum Sepolia deployment, every off-chain package, the dashboard and the docs. Nothing was sent to a real network: reads only, plus anvil forks of Arbitrum Sepolia.

## Scope

- **Contracts:** `BellwetherVault` as deployed (smoke, A, B), the fast-forward vault and `MockArbitrator`, `BellwetherENSWriter`, and `BellwetherRefundConverter`.
- **Off-chain:** the facilitator, seller, buyers, watchdog, keeper, ops scripts, ENS sync and guard, the Uniswap signer and relayer, and the ffwd demo.
- **Dashboard:** `packages/web`, as source and as the static export.
- **Docs:** README, submission, live-demo, TESTING, FEEDBACK, the class D runbook, the specs, and the earlier reviews.
- **Out of scope:** the escrow rail (`packages/escrow`, `src/escrow/*`), which another workflow is building.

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
| F1 | medium | An outsider can force a court-ruled "liable" case on the audited vaults (smoke, B): a direct sale, then a permissionless close, VRF, draw and file, paid from the operator's VRF subscription and fee pool. The night-2 review said such epochs lapse. | **Mitigated.** `packages/ops/scripts/harden.ts` (plan in `ops/lib/harden.ts`, tests in keeper `final-audit.test.ts`) removes smoke, B and ffwd from the shared VRF subscription, so their `requestRandomness` reverts, and withdraws their fee pools, so no case can be paid. The night-2 review is corrected. v1: gate `requestRandomness`/`fileDisputes` for epochs with no claim behind the audit route, or charge the caller. |
| F2 | medium | Vault A's epoch 2 is past `epochDuration`, so anyone can close it mid-swarm and split class D. | **Mitigated.** `harden.ts --close-empty-epoch` closes it while it is still empty (it refuses an epoch that has sales, or one only the seller may close yet). Class D then runs on epoch 3, which only the seller can close for an hour. Runbook step 3b'. |
| F20 | high | One VRF subscription is shared by four vaults, and `requestRandomness` is permissionless, so an outsider can drain it with cheap one-sale epochs on ffwd, smoke or B, and class D's claim never gets a word. | **Mitigated** by `harden.ts` (removeConsumer for every vault but A). It refuses while `pendingRequestExists` is true, because removeConsumer would revert. `--restore` after class D's word. v1: one subscription per vault, or a fee charged to the requester. |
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
| F15, F34 | medium | "A stolen keeper/writer key cannot whitewash" the record; the keeper daemon also loads the writer owner key. | **Docs** (README, submission, live-demo). The keeper key can lower the rate by raising `decided`, and the owner key can move the payee. **Open:** run the ENS sync from a machine that does not hold the owner key. |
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

## Residual risks for the live demo and class D

1. **Hardening is not yet applied on the real network.** F1, F2 and F20 are open until the deployer runs `harden.ts --send --close-empty-epoch` (runbook 3b'). That is a real-network action and Wei Wei's decision. If it is not run:
   - anyone can still drain the shared VRF subscription, force court cases on smoke or B, or close A's epoch mid-swarm;
   - the keeper's foreign-sale gate and verify-epoch then show the damage, but cannot prevent it.

   After the word, `--restore` (the ffwd demo needs its consumer back).
2. **The VRF drain is not fully closed.** Requests already pending at harden time keep `pendingRequestExists` true, and harden then refuses: wait for them (or 24 h) and re-run. Vault A itself stays a consumer, so a one-sale epoch on A could still request a word. A's `epochDuration` is 3600 s, so an outsider gets at most one such epoch an hour, at about 0.00003 ETH a request against 0.0059 ETH in the sub: far too slow to drain it before the deadline.
3. **Outsider sales can still land in the class epoch** (settleX402 is permissionless). The keeper will hold instead of closing, and the operator must decide: void the run, or close with `--allow-foreign` and treat the epoch as contaminated. Do not sync ENS from a contaminated epoch without Wei Wei.
4. **F17 (refused undisclosed case replaced by a spare)** is live on every deployed vault. In class D the keeper discloses every drawn slot from the store, so this needs a withheld disclosure. It is documented, not fixed.
5. **The watchdog quote gate (F26)** does not stop an injected "supporting quote". The cheat mix uses no such injection; the system prompt is the only defence.
6. **Look-alike Case files (F24)** are answered by a notice after the fact. The juror can still read the forgery first.
7. **ENS trust (F15/F34).** The keeper machine holds the writer owner key. The dashboard now flags any mismatch in rate, CI, epochs or sales against the vault.
8. **Fork rehearsal flakiness.** The upstream RPC stalls anvil at concurrency 3; the runbook now says concurrency 1.
9. **The live-model watchdog test** (`WATCHDOG_LIVE_LLM=1`) was not run, because it needs Wei Wei's approval to read the key. The fork e2e exercises the live model end to end.
10. **Not redeployed.** The dashboard fixes take effect on the next gh-pages deploy, and the keeper, seller and watchdog fixes on the next process start. Processes already running on the old code keep the old behaviour.
