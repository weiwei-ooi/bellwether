# Running the Bellwether agents (class C on vault A)

Six processes and scripts turn x402 sales into Kleros court-8 cases and refunds:

| package | what it does | key it uses | must stay running |
|---|---|---|---|
| `facilitator` | x402 `/verify` and `/settle`. Settles only through `vault.settleX402`, and only to allowlisted vaults | `FACILITATOR_PK` (gas) | until the last sale |
| `seller` | "Sage Research API": paid `/answer`, signed receipts, the seller store | `SELLER_A_PK` (signs receipts, no gas) | until the last sale. Keep `packages/seller/data/` afterwards: the keeper discloses from it |
| `buyers` | `fund.ts` (USDC from the deployer) and `swarm.ts` (stock `@x402/fetch` client) | `DEPLOYER_PK` (fund), `BUYER_MNEMONIC` HD 3000-3059 (sign EIP-3009, no ETH) | no |
| `watchdog` | buys 5 answers, Claude (`claude-haiku-5-5`) checks each against its own pinned sources, then `openClaim` after the close | `WATCHDOG_PK` (USDC for its buys, ETH for bond + gas) | until it prints `claim: {"tx": ...}` |
| `keeper` | commit, close, VRF, sample, disclose, `fileDisputes`, Case files, court follow-up, finalize, distribute, release, for every vault and epoch | `SELLER_A_PK` (commit, close, disclose), `DEPLOYER_PK` (everything else) | for the whole court phase, which takes an hour or more per case on the testnet (days on a mainnet court) |
| `ffwd` | separate demo vault on `MockArbitrator`, ruled by a Claude juror. **FAST-FORWARD (not Kleros)** | `DEPLOYER_PK`, `SELLER_A_PK`, `FACILITATOR_PK` | no (one command) |

Keys are loaded only by `packages/ops/lib/keys.ts` from `/mnt/project-files/hackathon/secrets/`. No script prints a key or puts one in a model prompt.

## 1. Rehearse on a fork (one command, about 1-2 minutes, sends nothing to a real network)

```
E2E_CONCURRENCY=1 E2E_ANVIL_ARGS="--timeout 20000 --retries 15 --fork-retry-backoff 1000" \
  bash packages/keeper/scripts/e2e-agents-fork.sh        # E2E_PORT=8560, E2E_BUYERS=12, E2E_REFUSE=<disputeId> optional
```

The script starts a fresh anvil fork of Arbitrum Sepolia and runs against the **live** deployments: the real KlerosCore, template registry, EvidenceModule, USDC, VRF coordinator, and vault A's open epoch. It runs fund-fees, then buyer funding, then the facilitator and seller. Twelve stock-client buyers pay. The watchdog buys five answers and judges them. The keeper commits and closes, and the watchdog then claims. The script warps 10 minutes. The keeper then runs VRF (it plays the coordinator), drawSample, 7 discloses, fileDisputes on KlerosCore with one Case file each, and simulated rulings (it impersonates KlerosCore; `E2E_REFUSE` makes the court refuse one dispute first, which exercises `replaceRefused`). Finalize, distribute and release follow. Then comes the `verify-epoch.ts` audit, then the ffwd loop on the same fork. All state goes to `E2E_DIR`, which defaults to a temp dir. The script never writes the real stores or the ops state. The two settings in front of the command (one buyer at a time, anvil retries) avoid the RPC stalls seen with the defaults on 4 Dec; see docs/class-d-runbook.md 3a.

Runs on 3 Dec on anvil port 8560, each forked at the live block:
- **20:42 UTC, `E2E_REFUSE=236`:**
  - **Sales:** 17 (12 buyers + 5 watchdog), and every sale has a buyer-held receipt that matches the seller store.
  - **Watchdog:** it judged 5/5 correctly (2 cheats unsupported, 3 honest supported) and sent openClaim with a 0.00405 ETH bond.
  - **Disputes:** 235-239 were filed on the real KlerosCore, each with exactly one "Case file: sale i of 17" from the deployer. Dispute 236 was refused, and spare dispute 240 was filed with its own Case file after a 0.00081 ETH fee-pool top-up.
  - **Refunds:** harm rate 1/5, so each of the 17 buyers got 0.004 USDC, pushed, with none owed. The seller remainder was released.
  - **ffwd:** 1/3 ruled "not as promised", and every buyer was refunded 0.006666 USDC.
- **21:00 UTC, `E2E_REFUSE=237`:** the same result. Every `verify-epoch.ts` check passed. The watchdog was 5/5 correct again (2 cheats).
- **20:52 UTC:** all 5 of the watchdog's answers happened to be honest. It correctly judged all 5 supported, so it made no claim. This is the case the re-buy rule below exists for. The script now re-buys automatically, but that branch has not run yet.
- **20:47 UTC:** the upstream RPC stalled the anvil fork. Six settles timed out, the facilitator refused them (`bellwether_settle_would_revert`), and no buyer was charged. The swarm now re-runs once, which is safe: a buyer holds exactly 0.02 USDC and is skipped once it has a receipt.

## 2. Real network runbook (conductor only)

Run every command from the repo root with `export NODE_USE_ENV_PROXY=1 BELLWETHER_LIVE=1`. Costs assume about 0.02 gwei on Arbitrum Sepolia, L2 gas measured on the fork, and L1 data from NodeInterface (`packages/ops/scripts/estimate.ts`). Balances were read at 20:36 UTC on 3 Dec:

| key | ETH | USDC |
|---|---|---|
| DEPLOYER | 0.0198 | 35.74 |
| FACILITATOR | 0.00707 | 0 |
| SELLER_A | 0.000098 | 0 |
| WATCHDOG | 0.000019 | 0 |

The VRF subscription holds 0.00589 ETH, native.

| # | command | who pays | expected cost |
|---|---|---|---|
| 0 | `cd packages/ops && npx tsx scripts/keys.ts --network arbitrumSepolia` | nobody (read-only balances) | 0 |
| 1 | `cd packages/ops && npx tsx scripts/fund-fees.ts --network arbitrumSepolia --classes A` (**only `--classes A`**: smoke and B are in court, so don't top up their pools) | DEPLOYER | WATCHDOG up to 0.004074 ETH (bond 5 x 0.00081 + gas) and SELLER_A up to 0.000236 ETH, about 0.0042 ETH in total. FACILITATOR is already above its 0.0066 target. |
| 2 | `cd packages/buyers && npx tsx scripts/fund.ts --network arbitrumSepolia --index-range 3000-3059 --watchdog 5` | DEPLOYER | 1.30 USDC (60 x 0.02 + 5 x 0.02) and about 0.0002 ETH gas (61 transfers, nonce-pipelined) |
| 3 | `cd packages/facilitator && npx tsx src/main.ts --network arbitrumSepolia --port 4022` **(keep running)** | FACILITATOR | about 0.000021 ETH per sale (`settleX402`: about 203k L2 + 846k L1 gas). 65 sales come to about 0.0014 ETH. |
| 4 | `cd packages/seller && npx tsx src/main.ts --network arbitrumSepolia --class A --port 4021 --facilitator http://127.0.0.1:4022 --seed-cache` **(keep running)** | nobody (signatures only; Claude only on a cache miss) | 0 |
| 5 | `cd packages/buyers && npx tsx scripts/swarm.ts --network arbitrumSepolia --index-range 3000-3000 --seller http://127.0.0.1:4021` | buyer #3000 | 0.02 USDC. This is "done when" #1, one real x402 sale. Check the settle tx on arbiscan. |
| 6 | same command with `--index-range 3000-3059 --concurrency 6` (idempotent: #3000 is skipped) | buyers | 59 x 0.02 USDC, no ETH |
| 7 | `cd packages/watchdog && npx tsx scripts/run.ts --network arbitrumSepolia --vault A --seller http://127.0.0.1:4021 --buy 5` **(keep running until it prints the claim tx)** | WATCHDOG | 5 x 0.02 USDC for its buys. After the close, the bond of 0.00405 ETH plus about 0.000004 ETH gas. Anthropic: a few Haiku calls. |
| 8 | **stop `packages/ops/scripts/watch.ts`**, then `cd packages/keeper && npx tsx src/main.ts --network arbitrumSepolia --class A,smoke,B --loop 60 --min-sales A:65` **(keep running for days)**. A real network now needs `--class` (only the vaults to follow; smoke and B are listed here only to follow their night-1 disputes) and refuses `BELLWETHER_STATE_DIR`. Top-ups are capped per epoch (`--max-topup`, 0.005 ETH) and across all epochs (`--max-spend`, 0.01 ETH); nothing deployer-paid is sent below `--min-deployer-balance` (0.002 ETH); an epoch whose sales are in no seller-store record gets no VRF or filing unless `--file-foreign` | SELLER_A, DEPLOYER | see the breakdown below |
| 9 | `cd packages/keeper && npx tsx scripts/verify-epoch.ts --network arbitrumSepolia --class A --epoch 1 --receipts-dir ../buyers/data/receipts,../watchdog/data/receipts --from-block <block of the close>` | nobody (read-only) | 0 |
| 10 | `BELLWETHER_LIVE=1 pnpm --filter @bellwether/ffwd run:live` (about 12-14 minutes, labelled FAST-FORWARD, not Kleros). **Not on Sat 5 Dec until class D's epoch is released and the escrow run's VRF word has arrived (or the escrow run is dropped):** it signs with the same three keys as class D, and its deploy step adds the ffwd vault back to the VRF subscription, which undoes harden step 3b'. See the freeze rule and step 3b' in `docs/class-d-runbook.md`. | DEPLOYER, SELLER_A, FACILITATOR | see `packages/ffwd/README.md` and `pnpm --filter @bellwether/ffwd estimate` |

Keeper costs in step 8:
- **SELLER_A:** commit, close and 7 discloses, about 0.00007 ETH.
- **DEPLOYER:**
  - requestRandomness and drawSample, about 0.000012 ETH;
  - fileDisputes, about 0.00005 ETH (its fees are paid from the watchdog's bond);
  - 5 Case files, about 0.00009 ETH;
  - passPeriod/executeRuling gas;
  - distribute in batches of 50, about 0.00007 ETH for 65 sales;
  - release.
- **Each refused (ruling-0) dispute:** about 0.00081 ETH fee-pool top-up from DEPLOYER plus a spare Case file, capped at `--max-topup` (default 0.005 ETH per epoch).
- **VRF:** paid from the subscription.

Ordering rules (each one matters):
- **Watchdog before keeper.** Vault A's epoch 1 has been past its `epochDuration` since night-1. Anyone, including the keeper, can close it at its next sale. Start the keeper only after all 65 sales (60 buyers plus the watchdog's 5) are on chain. Keep `--min-sales A:65` as the guard.
- **If the watchdog requests no claim:** at `CHEAT_RATE` 0.4, there is about an 8% chance that all 5 of its answers are honest. This happened in one fork run. The watchdog then judges all 5 supported and exits without `open_claim`. Before starting the keeper, run `cd packages/buyers && npx tsx scripts/fund.ts --network arbitrumSepolia --watchdog 5 --only-watchdog` (0.10 USDC). Do **not** re-run fund.ts with the buyer range: it would re-fund every buyer that already spent its 0.02. Then repeat step 7 with `--buy 10`. The watchdog keeps its 5 receipts, buys 5 new questions and re-judges all 10. Raise `--min-sales` to `A:70`.
- **If buys fail:** a failed buy is not necessarily uncharged: a settle tx can still land after the seller gave up (docs/security/w2-review.md, F3/W2-R2). Before calling a failed buy uncharged, check `vault.saleOf(from, nonce)` (`cast call <vault> 'saleOf(address,bytes32)(uint128,uint128)' <buyer> <nonce>`; a non-zero second value means the Sale exists) and the buyer's USDC balance. The seller keeps an unserved record (`served: false`) for every paid-but-not-served request, so the keeper can still disclose such a Sale. Re-running step 6 is safe and skips buyers that already have a receipt.
- **Claim window.** The watchdog sends `openClaim` within 30 s of the close. The vault accepts it until `holdbackEnd`, which is the close plus 2 hours. Without a claim, the keeper would only release after the holdback.
- **Only one process follows night-1.** `watch.ts` and the keeper both follow night-1 epochs and both write `packages/ops/state/arbitrumSepolia-*.json`. Run only one of them; the keeper replaces `watch.ts`.
- **Class D (cheat mix):** start the seller (step 4) with `CHEAT_MODE=mix CHEAT_FALSE_SHARE=0.5` in front of the command. About half of the cheats then keep the misattributed citation; the other half are the hand-written false claims in `packages/showcase/data/false-claims.json` (right section cited, contradicted by it; no model call). The seller prints `cheats mixed (0.5 false claims)` at startup and `/health` shows `cheatMix`. Each sale's kind is in the seller store only (`cheatKind`); keeper-status.json shows it only after the ruling. Fork rehearsal: `scripts/fake-store.ts ... --cheat-mode mix`, or the whole agent run with `CHEAT_MODE=mix` exported in front of `e2e-agents-fork.sh` (4 Dec, 05:05 UTC: 65 sales, 14 wrong citations + 7 false claims, all checks passed). Saturday's commands, timings and balances: `docs/class-d-runbook.md`.
- **Keep the stores.** Keep `packages/seller/data/` (the store and response bytes) and `packages/keeper/data/` (state, and `keeper-status.json` for the dashboard) on the machine running the keeper.
- **What happens after the close:** the keeper requests VRF at the close plus 10 minutes (`COMMIT_GRACE`), and Chainlink fulfils within minutes. drawSample, 7 discloses (pinned through Kleros), `fileDisputes` (5 court-8 cases) and the Case files then follow within one tick.
