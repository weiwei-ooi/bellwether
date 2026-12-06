# Escrow rail: focused review (operator, v0.2E vault, vendored x402 patch, off-chain path)

"Runbook N" below means the operator runbooks for the class D and escrow runs; they were removed from the repo after the runs, and their results are in [docs/showcase.md](../showcase.md).

Scope: `packages/contracts/src/escrow/{BellwetherEscrowOperator, BellwetherEscrowVault, IAuthCaptureEscrow}.sol`,
`packages/escrow/` (facilitator, seller route, buyer policy, keeper, deploy, vendored `@x402/evm` 2.33.0 with
Diogo's patch). Spec: `docs/spec/escrow-rail.md` §7. Status when written: fork only. One live run on Arbitrum Sepolia followed on 5 Dec 2026 (docs/showcase.md, Escrow rail).

Credits: the escrow and collector are Coinbase commerce-payments v1.1 as deployed by Diogo (kleros-x402); the
auth-capture x402 patch and the collect-only custom-operator pattern are Diogo's.

## 1. Who can move the buyer's money

| Actor | What it can do | Bound |
|---|---|---|
| Buyer | Sign one ERC-3009 `ReceiveWithAuthorization` whose nonce is the payer-agnostic PaymentInfo hash | Fixes every PaymentInfo field: operator, receiver, amount, expiries, fees 0, salt |
| Anyone (facilitator, a front-runner) | `operator.authorize(p, ...)` with that signature | Only the signed PaymentInfo; operator rejects any term off the pinned price, collector, receiver, fees and the `[now + minHold, now + maxHold]` expiry window |
| Anyone (keeper, seller, buyer) | `operator.settle(p)` / `settleBatch` | Only once per payment (state set before the calls); amounts fixed by `vault.outcome(e)`: `refund = floor(price x liable / decided)`, `capture = price - refund`; full void after `authorizationExpiry` |
| Anyone | `operator.retryVoid(p)` | Only a `VoidPending` payment; voids what is still capturable |
| Buyer | `escrow.reclaim(p)` after `authorizationExpiry` | Escrow rule; the operator then settles to nothing |
| Bellwether owner key | Nothing on the operator (no owner). On the vault: `setTemplateId` (until the first filing), `withdrawFees` (ETH fee pool, blocked while court is pending) | Inherited from the exact-rail vault |

`capture` can only pay `PaymentInfo.receiver`, which the operator pins to `vault.seller()`; `void` and `reclaim` only
pay the payer. Neither contract ever holds USDC (invariant `noUsdcInBellwetherContracts`), and the operator has no
code path to `charge`, `refund` or any token transfer.

## 2. Checks that ran

- **Foundry (one process, fork tests on):** 295 passed, 0 failed, 39 skipped (the exact-rail suites' own skips),
  of which 130 are new: operator unit 45, ported exact-rail suites 64, fuzz 2 (split over prices up to 2^120, v0 vs
  escrow differential), invariants 4 + 1 scripted (64 runs x depth 60: conservation, TokenStore == sum of holds,
  per-payment `captured + capturable <= price`, no USDC in our contracts, handler model), diff guard 2, fork 12
  (real escrow + collector + USDC + KlerosCore court 8 on an anvil fork of Arbitrum Sepolia).
- **Diff guard:** the v0.2E vault is the exact-rail vault plus `recordSale`, `release` (state only) and `outcome`,
  minus `settleX402`, `distribute`, `claimOwed`, `_tryTransfer` and the surplus path. `EscrowVaultDiffGuard.t.sol`
  re-applies `vault-v02e.diff` to `BellwetherVault.sol` in Solidity and fails on any other change, so the w1,
  night-2 and v0.1 fixes are inherited verbatim (a mutation of `COMMIT_GRACE` in the copy was caught).
- **Vendored x402:** 84 of 85 files byte-identical to npm 2.33.0; the patched chunk equals npm once the two marked
  blocks are removed (vitest). The patch only adds Diogo's escrow to `resolveAuthCaptureDeployment`.
- **Fork end to end (`scripts/e2e-fork.sh`):** 8 buyers paid over HTTP through the stock `@x402/fetch` client and
  the escrow facilitator (`eth_simulateV1` checks passed on anvil 1.5.1), the court ran with fork-simulated rulings
  (1 for a sampled cheat, 2 for an honest answer), and one `settleBatch` of 6 moved exactly `price - refund` to the
  seller and `refund` back to each buyer as Transfers from the TokenStore (one run: r = 2/3, `6667` / `13333` per
  sale; r depends on the per-payment cheat draw). One expired payment was reclaimed by its buyer alone and one was
  voided in full by the keeper; TokenStore, vault and operator ended at 0 USDC in every run.
- **Regression:** buyers, ens, facilitator, ffwd, keeper, seller, uniswap, watchdog and web vitest suites green
  and unchanged; `forge build --sizes` still shows `BellwetherVault` at 24,501 bytes.
- **Not run here:** slither / aderyn (not installed in this environment). Spec §7.4 requires slither on the two
  contracts before any live deploy.

## 3. Findings and decisions

| # | Severity | Item | Status |
|---|---|---|---|
| E1 | Property (checked) | A gas-starved `settle` must not split a payment (capture done, void skipped). The void is in a try/catch so a blacklisted payer cannot block the seller; with the 63/64 rule the outer frame keeps too little gas to record `VoidPending` when the inner call is starved, so the whole call reverts. | Tested (`test_gasStarvedVoid_cannotSplitPayment`); no partial state possible |
| E2 | Low | The facilitator accepted requirements without `authCaptureEscrow` (the stock scheme would then resolve the stock Coinbase escrow, not Diogo's). The payment would have failed at `authorize`, but nothing should be relayed off-spec. | Fixed: required and equal to Diogo's escrow in `preCheck` and in `paymentInfoFromHeader`; tests added |
| E3 | Low (operational) | After `authorizationExpiry` the operator can only void in full, even for an epoch ruled 0/1. The seller must be settled in the 3-day `SETTLE_SLACK`. | By design (spec §4.3); keeper alerts on any Held payment within 3 days of expiry and on any final outcome unsettled after 1 day |
| E4 | Low (operational) | A blacklisted seller (receiver) makes `capture` revert, so `settle` reverts and the payment stays Held until expiry, then is voided in full. | By design: the buyer is never worse off; documented |
| E5 | Low (inherited) | A third party can front-run the facilitator's `authorize` with the buyer's own signature: the sale is recorded and held, the facilitator's settle fails, and the seller does not serve. | Same shape as `settleX402` front-running on the exact rail. **Corrected in round 2 (3c, A2-4):** before round 2 the seller wrote nothing in this case (the x402 `escrow` flow settles before the handler, and a failed settle never reaches it). Since round 2 the `served: false` record is appended in `onBeforeSettle`, before the facilitator relays, so the keeper can commit and disclose the sale |
| E6 | Info | `settleBatch` reverts as a whole on one bad entry. | Keeper simulates each chunk of 40 and retries entry by entry, never sending a reverting entry (vitest) |
| E7 | Info | Keeper joins `EscrowSale` (operator) with the escrow's `PaymentAuthorized` from the same receipt, and re-derives the payment hash and operator before trusting a PaymentInfo. | Tested with forged logs (vitest) |
| E8 | Info | Fork-only helpers (VRF word, KlerosCore rulings, impersonation, USDC balance writes) throw on a non-fork network; live scripts refuse without `ESCROW_LIVE=go`. | In code |
| E9 | Info | Case files are submitted from the escrow keeper key (HD 9100), not `DEPLOYER`, so the exact-rail keeper's "Case file already on chain" lookup (by the deployer as party) is not shared. | Escrow keeper records `evidenceTx` in its own state and, since R3, looks up its own key's "Case file" Evidence log before sending |

## 3b. Keeper robustness review (4 Dec): R1 to R4

Four findings from a second review of `packages/escrow/src/keeper.ts`, each reproduced on an anvil fork by the
reviewer and confirmed here by reading the code: the escrow keeper had
reused the exact keeper's state machine (`plan.ts`) but not its recovery paths (N2-M2, W2-R6, W2-R4) or its
per-epoch and per-tick error handling. All four only hurt the honest seller or the jurors (the buyers are refunded
in full in every failure mode), and all four are fixed in the escrow keeper only. No contract, no exact-rail file
and nothing class D runs was changed.

| # | Severity | Finding | Status and fix | Regression test |
|---|---|---|---|---|
| R1 | Medium | `fileDisputes` and `replaceRefused` are permissionless. If anyone else files first (a buyer who wants a full refund pays only gas, the fee pool pays Kleros), the keeper never adds those disputes to `rec.disputes`: `court()` follows an empty list, no Case file is submitted, no ruling is followed, and after `COURT_TIMEOUT` the keeper itself calls `expire`, which rules the epoch 1/1. The honest seller captured 0 of 0.08 USDC in the PoC. | **Confirmed, fixed.** `driveEpoch` and `court()` now call `recoverDisputes` for every InCourt or Ruled epoch: `needsDisputeSync` / `unrecordedDisputes` (imported read-only from `packages/keeper/src/disputes.ts`, the N2-M2 helpers) compare the vault's `slotsOf` with the record, and each missing slot is added with its filing tx from the vault's `DisputeFiled(epoch)` logs (100k-block chunks from the keeper's `drawSample` tx, else the deploy block). The Case-file catch-up (R3) then covers them. | `test/keeper.fork.test.ts` "R1": a buyer's `fileDisputes` front-runs the keeper's; the keeper records all filed disputes (filing tx = the buyer's), submits exactly one Case file each, follows the fork rulings, finalizes r = 0 and the seller captures every sale in full. |
| R2 | Medium | Same gap when the keeper's own `fileDisputes` is mined but `send` throws afterwards (180 s receipt timeout, RPC error, restart): `recordFiled` never runs, the honest epoch expires 1/1. | **Confirmed, fixed** by the same recovery; `recordFiled` now takes each slot's filing tx from the `DisputeFiled` logs (the keeper's own tx is only a fallback). | "R2": the `fileDisputes` tx is mined, then the sender throws; next tick the disputes are recovered and the epoch ends r = 0 with the seller paid in full. |
| R3 | Medium | `caseFiles()` ran only right after the keeper's own file or replace, and one failing `submitEvidence` aborted the loop: that dispute and every later one never got a Case file, so jurors judged without the cited source. The W2-R4 InCourt disclosure of spares was also missing. | **Confirmed, fixed.** `caseFiles` runs on every tick for an InCourt epoch (start of `driveEpoch` and of `court()`), is idempotent (skips entries with `evidenceTx` / `evidenceNote`), catches errors per dispute (logged in `lastError`, retried next tick), and before sending looks up a "Case file" Evidence log from the escrow keeper key for that dispute since its filing block (`pickCaseFileLog`, as W2-R6), so a submission that was mined but whose receipt was lost is recorded, not sent twice. `court()` now discloses undisclosed, unfiled spares while InCourt (best effort, per slot), and `disclose` catches per slot as the exact keeper does. | "R3": the first Case file fails before sending and a later one is mined with its receipt lost; at the end every dispute has exactly one Case file on chain (Evidence events = filed disputes) and the epoch settles r = 0. |
| R4 | Medium | One failing step in any epoch threw out of `tick()` before `settleReady` / `retryVoids`, so ready payments of other epochs stayed Held; and `main()` had no try/catch, so the daemon died on its first failed tick. A daemon down past `authorizationExpiry` turns a capture into a full void. | **Confirmed, fixed.** `tick()` guards the store read, the payment scan, each epoch's `driveEpoch`, settlement, void retries and alerts separately, and returns the messages in a new `errors` field. `settleInChunks` no longer throws on a send failure: a failed batch send falls back to entry by entry (each re-simulated, so an entry the lost batch did settle is skipped as already settled, never resent), and a failed single send is reported as skipped and retried next tick. `retryVoids` catches per entry. `main()` runs the new `keeperLoop`, which logs `tick failed: ...` and keeps looping, as `packages/keeper/src/main.ts`. `scripts/demo.ts` (the e2e acceptance gate) fails on any tick error, so the gate stays strict. | "R4" (fork): an injected failure on epoch 1's first step leaves epoch 0's 4 payments settled (`Done`) in the same tick, with the error in `errors`. `test/keeper.test.ts`: batch-send failure falls back without resending, single-send failure is skipped and the rest go out, `keeperLoop` survives a failed tick and `--once` does not throw. |

Fork suite: `ESCROW_FORK_TESTS=1 ESCROW_FORK_RPC_URL=http://127.0.0.1:<anvil port> npx vitest run
test/keeper.fork.test.ts` (skipped without those variables, so the default `pnpm test` stays offline; it aligns
`Date` to the fork's block time before each purchase because the court warps the fork by days).

Checks after the fixes (4 Dec, about 09:00-09:40 UTC, anvil 1.5.1 fork of Arbitrum Sepolia, no real-network tx):

- Fork suite: 4 of 4 pass, twice in a row on one fork. Against the previous `keeper.ts` (swapped in, then
  restored) all 4 fail: R1 and R2 stay `InCourt` (no dispute followed), R3 never reaches the second Case file
  (the loop aborted), R4's `tick()` throws `INJECTED ... commitResponses e1` before settling epoch 0.
- The R3 test also caught a bug in the first version of the fix: the Evidence and `DisputeFiled` lookups used
  viem's cached `getBlockNumber()` as the end of the range, which can lag the head by a polling interval, so a
  Case file mined a moment earlier was missed and sent again. Both lookups now read the head with `cacheTime: 0`.
- `scripts/e2e-fork.sh` (fresh fork, 8 buyers over HTTP x402, court, settleBatch, reclaim): all checks passed,
  r = 2/3, now with the demo failing on any keeper tick error.
- `packages/escrow` vitest: 65 passed, 4 skipped (the fork suite); `tsc --noEmit` clean. keeper 40, facilitator
  13, seller 28 (+1 skipped), buyers 13 (+1 skipped): unchanged and green.

Residual: a dispute recorded after its court period already moved on still gets a Case file late (Kleros accepts
evidence until the ruling); on the fork the simulated rulings are applied in the same tick as the recovery.

## 3c. Round 2 (4 Dec, afternoon): escrow findings of the second whole-system audit

These are the escrow items from `final-audit.md`, "Round 2" (ids A2-n). That section has the full table, the test counts and the fork runs. Every fix has a regression test, and 10 of the 12 new keeper and seller tests fail on the pre-round-2 sources (the other 2 are negative controls). No escrow contract changed.

| # | Sev | Finding | Fix | Tests |
|---|---|---|---|---|
| A2-2, A2-5 | medium | The F21 foreign-sales gate was not ported. A sale in the vault but not in the seller store (an outsider's direct `operator.authorize`, or a lost record) was committed around and closed silently. If sampled, it is ruled liable and raises r̂ for every buyer. The report passed anyway. | `facts()` passes `foreignSales`/`allowForeign`. The epoch is held and the indices logged (`rec.foreign`). `--allow-foreign` closes it anyway, and the run is then contaminated. `live.ts report` fails on any uncovered vault sale. **Decision:** `operator.authorize` stays permissionless on chain. A relayer-only operator is a contract and spec change for v1; the keeper gate and the report check stop the close and expose the contamination. | `keeper.round2.test.ts`, `liveChecks.test.ts`; fork PoC (outsider sale: keeper holds) |
| A2-3, A2-4, A2-10 | medium | The seller recorded only on `finish`, in a handler that runs **after** settlement on the escrow flow. Settle failure after `authorize`, buyer disconnect, seller stop, and answer failure all left a held sale with no record. The 503 said "not charged" after the buyer's USDC was in escrow. E5 was wrong. | The answer and receipt are prepared **before** `paymentMiddleware`: an answer failure is a 503 with nothing settled. An `onBeforeSettle` hook appends the unserved record before the facilitator relays, and aborts the settle if it cannot. The record is completed once on `finish`/`close`. A post-settle error says the payment is held in escrow. | `seller.test.ts` (real app, middleware and buyer; 4 cases); fork PoC `answer-fail` (503, buyer USDC unchanged, 0 sales) and `unrecorded` (the disconnected sale has a record) |
| A2-6 | low | 1 unit of USDC sent to the operator, vault or TokenStore failed the report for good. | `balanceChecks` compares deltas. TokenStore must be ≥ the amount held; any surplus and any vault/operator USDC is an informational `notes` entry. | `liveChecks.test.ts`; fork (dust before and after) |
| A2-7 | low | `deploy.ts` was not crash-idempotent: a failure after the contracts were mined, then a re-run, deployed a second rail. | Deploy journal, refusal without `--resume`/`--again`, resume by nonce address, `PARTIAL` in preflight. | fork scenario (fundFees fails, re-run refused, `--resume` reuses the vault) |
| A2-11 | medium | A rejected constants promise was cached: one RPC error on the first tick stalled every epoch until restart. | Only a resolved value is cached. | `keeper.round2.test.ts`; fork PoC `sticky` |
| A2-12 | low | F4 (one tree per root) was not ported. | `recordCommit`/`committedFor`. | `keeper.round2.test.ts`; fork PoC `recommit` |
| A2-13 | low | `fund` re-funded the USDC of buyers who had paid, which re-armed a second buy. Runbook 5 used it for gas top-ups. | Paid buyers (buyer file, keeper state, `EscrowSale` logs) are never re-funded; `--keys-only` for top-ups. | `liveChecks.test.ts`; fork scenario |
| A2-15 | high | Kleros appeal override: one-sided appeal funding wins for free. The seller can reverse a liable epoch, and an outsider can void an honest one. | `followKleros` runs `ops/lib/appeal.ts` first: it funds the jurors' ruling (`appealCost × 2` = 0.00378 ETH) when only the other side is funded, up to `--appeal-defence-cap-wei` (default 0.005 ETH); otherwise it alerts. An executed override is recorded (`overridden`, `appealAlerts`), and the report fails on it. `ops/scripts/appeal-guard.ts` is the manual check and fallback. | `keeper.round2.test.ts`; `appeal.fork.test.ts` (real KlerosCore + DisputeKitClassic: the keeper's defence creates round 2) |
| A2-16 | medium | A settle by anyone else, or a lost `settleBatch` receipt, left `Done` payments with no tx or split, and the report took them for reclaims. | The record is rebuilt from `EscrowSettled`/`VoidRetried`. In the report, 0/0 needs `PaymentReclaimed`, and a missing record fails. | `keeper.round2.test.ts`, `liveChecks.test.ts`; fork PoCs `outsider-settle`, `lost-receipt` |

Fork e2e after the fixes (`scripts/e2e-fork.sh`, anvil :8950): all checks passed, r = 1/3, 4 disputes (1 refused), settleBatch 6 + 2, reclaim, 0 USDC left in TokenStore, vault and operator. escrow vitest 92 passed, 5 skipped (fork suites); `tsc --noEmit` clean.

Residual:
- Keeper 9100's 0.006 ETH budget covers about one appeal defence. Beyond that, DEPLOYER runs `appeal-guard.ts --send`.
- The keeper's winning-side contributions are refundable after the round, but that withdrawal is not scripted for keeper 9100.
- Outsider sales can still be made; they are now held and reported, not prevented.

## 4. Isolation from class D

New files only: no edit to `BellwetherVault.sol` or its tests, `packages/{facilitator,seller,buyers,keeper}/src`,
`packages/ops/lib`, `packages/ops/abi`, or the pnpm store's `@x402/*` (the lockfile gains only the
`packages/escrow` importer). Separate ports (4031/4032), HD keys (9100 to 9219), state directory
(`packages/escrow/state`), gas log and seller store. Imports of exact-rail modules are read-only
(`keeper/src/plan.ts`, `keeper/src/store.ts`, `ops/lib/flow.ts` `buildCaseFile`, `ops/lib/pin.ts`, `ops/lib/appeal.ts` (round 2, shared with the exact keeper), the seller's
answers, cheat, pool, receipt and store modules).

## 5. Before a live run (spec §11)

1. slither on the two contracts; record the result here.
2. Fresh-fork e2e green on the current block; all suites green.
3. Template: 205 (fallback, wording slightly off) or a new "Bellwether escrow" template checked with
   `packages/template/check.ts` against the deployment.
4. `addConsumer` by the VRF subscription owner after class D's VRF request is fulfilled.
