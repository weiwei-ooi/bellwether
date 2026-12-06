# ENS reputation layer (spec)

Written 3 Dec 2026, by 20:08 UTC. Background and verified facts: `docs/planning/research/ens-v2.md` (ENSv2 on Sepolia, EAC roles, ENSIP-5/25/26/28/31), `docs/planning/architecture.md` §6, `docs/planning/PLAN-UPDATES.md` "ENS". Where they disagree, the research note and this spec win.

Numbers here are from 3 Dec (class A only). On 6 Dec the live record reads 0.47 (0.24-0.70) over 15 cases; see TESTING.md step 3.

**As built (6 Dec 2026).** Built as specified, with the review changes listed at the end of this file. The deployed event is `RecordWritten(resolver, name, epochsRuled, casesRuled, liable, decided, rateBps, sourceTx)`. The operator set each seller's ENSIP-31 `payment-preference` directly, as the resolver's admin. One more name was added for the Uniswap layer: `watchdog.bellwether.eth`, a buyer agent with its own PermissionedResolver and an ENSIP-31 `payment-preference` (ETH, then USDC) that the refund signer reads ([docs/uniswap-demo.md](../uniswap-demo.md)). The demo's scripted buyers do not run the guard; `guard:rehearse` (TESTING.md step 4) shows it refusing Sage and paying Atlas.

**Pitch, in one line:** the court measures, ENS remembers. A seller found 40% liable can redeploy its vault but not its name: the court-measured harm rate, with its interval and the money already refunded, lives on `sage.bellwether.eth`, and buyer agents read it before they pay.

## 1. Names (Sepolia ENSv2)
- Register `bellwether.eth` (1 year, paid in Sepolia MockUSDC `0x240b…14aa`, 60 s commit wait) with `@ensdomains/ensjs@5.4.0` + viem, owner = deployer (Bellwether operator). Subregistry = a UserRegistry proxy (`deploySubregistry`).
- Seller subnames, one per seller agent: `sage.bellwether.eth` (vault A, Sage Research API) and `atlas.bellwether.eth` (vault B, Atlas Data API). Owner = the seller's address; roleBitmap **without** `ROLE_SET_RESOLVER` and `ROLE_UNREGISTER` (the seller cannot repoint or delete its record).
- **One PermissionedResolver proxy per seller**, admin = Bellwether operator (a key grant on a shared resolver would cover every name it serves).
  - `BellwetherENSWriter` (below) gets key-scoped `ROLE_SET_TEXT` for every `eth.bellwether.*` key and `ROLE_SET_ADDRESS` (coin type 2147905262) via `grantSetterRoles`.
  - The seller gets key-scoped `ROLE_SET_TEXT` on `description`, `agent-context`, `agent-endpoint[web]`, `agent-endpoint[x402]` only.
- Fast-forward vault: not on ENS (it is a demo arbitrator).

## 2. `BellwetherENSWriter` (Sepolia, Solidity)
- Holds the resolver roles; callable only by `keeper` (a separate `ENS_KEEPER_PK`, gas only), owner can rotate the keeper.
- `writeRecord(resolver, dnsName, Record r)` writes all Bellwether keys in one tx and enforces monotonicity: `casesRuled`, `epochsRuled`, `refundedMicroUSDC` and `salesCovered` never decrease (revert otherwise), so a compromised keeper can't quietly scrub history; every write carries `source` (the Arbitrum tx it mirrors).
- Emits `RecordWritten(name, epochsRuled, casesRuled, harmRateBps, sourceTx)`.

## 3. Records (all strings unless noted; keys follow ENSIP-5 reverse-dot)
| key | example | meaning |
|---|---|---|
| `eth.bellwether.harm-rate` | `0.40` | lifetime court-measured harm rate: Σliable / Σdecided over ruled epochs |
| `eth.bellwether.harm-rate.ci95` | `0.12-0.77` | Wilson 95% interval on the same counts |
| `eth.bellwether.cases` | `5` | disputes ruled 1 or 2 |
| `eth.bellwether.epochs` | `1` | epochs that went to court and were ruled |
| `eth.bellwether.refunded-usdc` | `1.80` | USDC refunded to buyers, lifetime |
| `eth.bellwether.sales` | `150` | sales covered by ruled epochs |
| `eth.bellwether.last-case` | `https://v2-testnet.kleros.builders/#/cases/231/overview` | latest Kleros case |
| `eth.bellwether.vault` | `eip155:421614:0x6346…` | the vault (also in the address record) |
| `eth.bellwether.source` | `https://sepolia.arbiscan.io/tx/0x…` | the Arbitrum tx this write mirrors |
| `eth.bellwether.updated` | ISO time | |
| addr coin 2147905262 | vault address | ENSIP-11 payee on Arbitrum Sepolia (ENSIP-31 payee) |
| data `payment-preference` | ERC-7930 USDC on 421614 | ENSIP-31 |
| `agent-endpoint[x402]`, `agent-context` | seller URL, one-paragraph description | ENSIP-26 (seller-writable) |

Everything is derived from vault state on Arbitrum (`epochView`, `harmRate`, `Distributed`/`Refund` events, `disputeInfo`); nothing is typed by hand. The vault never reads ENS (risk-based audit and holdback in v1 read vault state).

## 4. Sync (part of the keeper)
`packages/ens`: `sync.ts --network sepolia --once|--loop` recomputes each seller's record from its vault(s) on Arbitrum Sepolia and writes only when something changed. Idempotent. Status in `data/ens-status.json` for the dashboard.

## 5. Buyer guard (the part that matters for agents)
`packages/ens/src/guard.ts` exports `resolveSeller(name)` → `{payee, harmRate, ci95, cases, refunded, endpoint, paymentPreference}` read live through the Universal Resolver, and `guardedFetch(name, url, {maxHarmRate, minCases})` wrapping the stock x402 fetch client:
- refuses before paying if `harmRate > maxHarmRate` (with at least `minCases` ruled cases), or if the x402 `PaymentRequirements.payTo` ≠ the name's address record, or the asset is not in `payment-preference`;
- otherwise pays as normal.
Demo beat: a buyer agent with `maxHarmRate 0.2` asks Sage, reads `sage.bellwether.eth` → 0.40 from class A's real rulings, and declines; it pays Atlas (0.00).

## Done when
`sage.bellwether.eth` resolves (Universal Resolver, viem `getEnsText`) to the real harm rate from class A's court-8 rulings with the source tx; the seller's own key can't change a `eth.bellwether.*` key (tested); the guard refuses Sage at 0.2 and pays Atlas; all rehearsed on a Sepolia fork first.

## Changes after review (3 Dec, 20:50 UTC)
The adversarial review ([docs/security/ens-review.md, "Spec deltas"](../security/ens-review.md#spec-deltas-docsspecens-layermd-not-edited-here)) changed §1, §2, §3 and §5: the writer computes the harm rate on chain from monotonic liable/decided counts, the payee is pinned by the owner with `setVault`, sellers hold no registry roles on their name, a `eth.bellwether.failsafe-epochs` key was added, rates round up, and the guard fails closed (`untrusted-name`, `ens-unavailable`, `bad-record`). Where this spec and that section differ, that section wins.
