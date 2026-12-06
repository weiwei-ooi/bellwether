# @bellwether/escrow: the escrow rail

Spec: [`docs/spec/escrow-rail.md`](../../docs/spec/escrow-rail.md). Review: [`docs/security/escrow-review.md`](../../docs/security/escrow-review.md).

The exact rail (classes A to D) pays the seller's vault directly and refunds from the vault. The escrow rail keeps
the buyer's USDC in **Kleros x402 escrow** (Diogo's `kleros-x402` deployment of **Coinbase commerce-payments v1.1**
`AuthCaptureEscrow` on Arbitrum Sepolia) until the same court has ruled on the same kind of sample. Then each
payment is split by the epoch's harm rate: `floor(price x liable / decided)` goes back to the buyer by `void`, from
the escrow, and the rest goes to the seller by `capture`. No Bellwether contract ever holds USDC. If everything
Bellwether runs stops, a buyer calls `escrow.reclaim` after `authorizationExpiry` (about 41 days at most) and gets
everything back without us.

Direct payment stays the default rail (it is what people want today); this is the stronger buyer guarantee.

Credits: Diogo (kleros-x402: the escrow deployment, the x402 auth-capture patch, the collect-only custom operator
pattern), Coinbase (commerce-payments), x402 Foundation (`@x402/*`).

## Pieces

| | |
|---|---|
| `packages/contracts/src/escrow/BellwetherEscrowVault.sol` | The court (v0.2E): a copy of `BellwetherVault` with every money path removed; `recordSale` (operator only), state-only `release`, `outcome()`. The diff against the exact-rail vault is pinned by `test/escrow/vault-v02e.diff` and `EscrowVaultDiffGuard.t.sol`. |
| `packages/contracts/src/escrow/BellwetherEscrowOperator.sol` | Keyless escrow operator: `authorize` (records the sale), `settle` / `settleBatch` (capture + void from the outcome), `retryVoid`, `preview`. |
| `src/facilitator.ts` (port 4031) | Stock `@x402/core` facilitator with the vendored auth-capture scheme; admits only our operator and seller; relays only `operator.authorize`. |
| `src/seller.ts` (port 4032) | Escrow route of the Sage seller (same pool, answers, cheat draw, receipt); the receipt nonce is the escrow payment hash. |
| `src/buyer.ts` | Stock `@x402/fetch` with a pinned policy; verifies the receipt and keeps its PaymentInfo for `reclaim` / `openClaim`. |
| `src/keeper.ts` | The exact keeper's `plan.ts` state machine on the escrow vault, then `settleBatch` in simulated chunks of 40, `retryVoid`, alerts. |
| `src/deploy.ts`, `scripts/deploy.ts` | Vault with the operator's predicted address as recorder, operator, template 205, fee pool, VRF consumer (fork). |
| `scripts/demo.ts`, `scripts/e2e-fork.sh` | Fork rehearsal end to end over HTTP, with one refused ruling (the spare replaces it) and a VRF word that gives a split outcome; checks every buyer's balance, every dispute on KlerosCore and that no USDC or ETH is left in a Bellwether contract. Report in `data/escrow-report-fork.json`. |
| `scripts/live.ts` | Live operator commands (`preflight`, `fund`, `add-consumer`, `buy`, `report`, `withdraw-fees`), also runnable on a fork. Sends refused unless `ESCROW_LIVE=go` and outside class D's window (`src/liveGuard.ts`). The live run: [`docs/showcase.md`](../../docs/showcase.md#escrow-rail-a-separate-run-sat-5-dec). |
| `scripts/estimate-live.ts` | Live cost estimate from a finished fork rehearsal: fork L2 gas plus the live L1 data component (NodeInterface `eth_call`); writes `data/escrow-live-estimate.json`. |
| `vendor/x402-evm-kleros/` | `@x402/evm` 2.33.0 dist with Diogo's resolver patch only (see `BELLWETHER-PATCH.md`). |

## Run

```sh
pnpm --filter @bellwether/escrow test                  # vitest (vendor checksums, hashes, policies, keeper)
ANVIL=$(which anvil) bash scripts/e2e-fork.sh          # fresh fork on :8743, deploy, 6+2 buyers, court (1 refused), settle
```

Live mode is refused by `scripts/deploy.ts`, `scripts/demo.ts` and every sending command of `scripts/live.ts` unless
`ESCROW_LIVE=go` (spec §11: after class D's rulings and Wei Wei's go). The live run and its
results: [`docs/showcase.md`](../../docs/showcase.md#escrow-rail-a-separate-run-sat-5-dec).

The one live run (Arbitrum Sepolia, 5 Dec 2026: 9 buyers, Kleros cases 245-247 all ruled as promised, r̂ = 0/3, so
every payment was captured in full and no refund was due) is written up in
[`docs/showcase.md`](../../docs/showcase.md#escrow-rail-a-separate-run-sat-5-dec). Its report and deployment file are in
`data/escrow-report-arbitrumSepolia.json` and `data/escrow-deployment-arbitrumSepolia.json`. A nonzero refund by
`void` and a buyer's `reclaim` are exercised on forks only (`data/escrow-report-fork.json`).

## Keys and state

Reserved HD indices of `BUYER_MNEMONIC` (grep-checked unused): **9100** keeper/deployer, **9101** seller payout
(the escrow receiver: it never signs anything), **9102** signer (receipts, commit, close, disclose), **9103**
facilitator relayer, **9200 to 9219** buyers. No escrow process sends from `DEPLOYER`, `FACILITATOR_PK`,
`SELLER_A_PK` or `WATCHDOG_PK`. On a fork the same indices of the public anvil test mnemonic are used unless
`ESCROW_FORK_REAL_KEYS=1`, so a rehearsal never reads the secrets.

State lives in `state/` (git-ignored; `ESCROW_STATE_DIR` moves it): `<net>-escrow-deployment.json`,
`<net>-escrow-class.json` (keeper), `<net>-escrow-gas.json`, `<net>-escrow-report.json`, `<net>-seller/`
(seller store and answer cache), `<net>-buyers/` (each buyer's PaymentInfo and receipt). Nothing is written to
`packages/ops/state` or the exact-rail seller's data.
