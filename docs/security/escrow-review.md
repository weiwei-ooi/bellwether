# Escrow rail: focused review (operator, v0.2E vault, vendored x402 patch, off-chain path)

Scope: `packages/contracts/src/escrow/{BellwetherEscrowOperator, BellwetherEscrowVault, IAuthCaptureEscrow}.sol`,
`packages/escrow/` (facilitator, seller route, buyer policy, keeper, deploy, vendored `@x402/evm` 2.33.0 with
Diogo's patch). Spec: `docs/spec/escrow-rail.md` §7. Status: fork only; nothing deployed on a real network.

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
| E5 | Low (inherited) | A third party can front-run the facilitator's `authorize` with the buyer's own signature: the sale is recorded and held, the facilitator's settle fails, the seller does not serve and records the response `served: false`. | Same shape as `settleX402` front-running on the exact rail; the keeper discloses unserved records too, and the buyer can claim |
| E6 | Info | `settleBatch` reverts as a whole on one bad entry. | Keeper simulates each chunk of 40 and retries entry by entry, never sending a reverting entry (vitest) |
| E7 | Info | Keeper joins `EscrowSale` (operator) with the escrow's `PaymentAuthorized` from the same receipt, and re-derives the payment hash and operator before trusting a PaymentInfo. | Tested with forged logs (vitest) |
| E8 | Info | Fork-only helpers (VRF word, KlerosCore rulings, impersonation, USDC balance writes) throw on a non-fork network; live scripts refuse without `ESCROW_LIVE=go`. | In code |
| E9 | Info | Case files are submitted from the escrow keeper key (HD 9100), not `DEPLOYER`, so the exact-rail keeper's "Case file already on chain" lookup (by the deployer as party) is not shared. | Escrow keeper records `evidenceTx` in its own state before moving on |

## 4. Isolation from class D

New files only: no edit to `BellwetherVault.sol` or its tests, `packages/{facilitator,seller,buyers,keeper}/src`,
`packages/ops/lib`, `packages/ops/abi`, or the pnpm store's `@x402/*` (the lockfile gains only the
`packages/escrow` importer). Separate ports (4031/4032), HD keys (9100 to 9219), state directory
(`packages/escrow/state`), gas log and seller store. Imports of exact-rail modules are read-only
(`keeper/src/plan.ts`, `keeper/src/store.ts`, `ops/lib/flow.ts` `buildCaseFile`, `ops/lib/pin.ts`, the seller's
answers, cheat, pool, receipt and store modules).

## 5. Before a live run (spec §11)

1. slither on the two contracts; record the result here.
2. Fresh-fork e2e green on the current block; all suites green.
3. Template: 205 (fallback, wording slightly off) or a new "Bellwether escrow" template checked with
   `packages/template/check.ts` against the deployment.
4. `addConsumer` by the VRF subscription owner after class D's VRF request is fulfilled.
