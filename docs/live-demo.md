# Live judging: run-of-show and prepared answers

Run-of-show for the live demo, presented by Wei Wei in their own words. Prepared with Claude Code on 4 Dec 2026 from the repo and the chain. Live judging is Mon 7 Dec, 17:00 UTC (22:30 IST): 7 minutes per team, 4 minutes of demo and 3 minutes of Q&A.

Every number here was read from the chain or the repo on 5 Dec, after class D. If a number on screen differs (the ENS record, the home counters), say the number the screen shows, not the one below.

## What this file supersedes

The pre-kickoff plan in [docs/planning/](planning/) is kept unchanged as the record the event rules require. Its demo script ([demo-script.md](planning/demo-script.md)) and parts of [architecture.md](planning/architecture.md), [prizes.md](planning/prizes.md) and [PLAN-UPDATES.md](planning/PLAN-UPDATES.md) describe things that were changed or not built. Do not say these on stage:

| The planning docs say | What is true now |
|---|---|
| Sage "makes up citations" or "fakes a third of them", "citations that don't exist" | Through class C, every cheat cites a real section of a real standard, just the wrong one, on a disclosed 40% of sales (`packages/seller/src/cheat.ts`); the statement itself may even be true, and the policy rules it "not as promised" because the cited excerpt does not support it. In class D, 16 of the 27 cheats cite the right section for a statement it contradicts (`falseClaim`). |
| The main story is 150 buyers, 2 of 5 liable, 40% back | The main story is class C (vault A epoch 1): 65 sales, 4 of 5 not as promised, 80% back, run by the agents. Class A (150 sales, 2/5, 40%) is real but filed by scripts. |
| "Press Distribute", "one transaction refunds all 150" | There is no Distribute button. The dashboard has a "Replay: court, then refund" button. Class C's refunds took two transactions. |
| A "conservative mode refunds at the interval's lower bound" | Not built. Every buyer gets r̂ = liable / decided. |
| An "audit levy skimmed from each sale" pays for audits and makes wash buying costly | There is no levy. In v0, audit court fees are paid by the operator, who tops up the vault's fee pool. |
| Refunds go only to "sales recorded before the claim" | A claim can be opened only after the epoch closes, so refunds cover every sale in the epoch, the claimant's included. |
| Audit rate and holdback are risk-based ("audited more often with a bad record") | Not built. Each vault's audit probability and holdback are fixed at deploy; the Arbitrum vault cannot read the ENS record. |
| ENSIP-25 link to an ERC-8004 identity | Not built. |
| `distribute()` swaps refunds through Uniswap (or the v3 pool via SwapRouter02) | Superseded by [docs/spec/uniswap-refunds.md](spec/uniswap-refunds.md): `distribute` stays pure USDC, and a separate `BellwetherRefundConverter` swaps a refund through our own v4 pool after it has been paid. |
| Tachi deployment | Dropped. |
| Live setup on "the class Claude filed at 15:00 UTC that day" | Use class C, which is ruled and refunded. Use a Monday class only if it is fully ruled before the slot. |
| The Q&A answer about working at Kleros | Replaced by Wei Wei's own disclosure wording (in the opening line and under "You're connected to Kleros?" below). |

## Before the slot

**T-30 minutes**
- Open these tabs, in this order, and let each finish loading (the dashboard reads the chain in the browser):
  1. [Class C epoch page](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/) (vault A, epoch 1).
  2. [sage.bellwether.eth seller page](https://weiwei-ooi.github.io/bellwether/seller/?name=sage.bellwether.eth).
  3. [Kleros case 235](https://v2-testnet.kleros.builders/#/cases/235/overview). It can take 10-30 seconds ("Checking up on subgraphs"). If it shows only placeholders, use screenshots of its Overview, Evidence and Voting tabs instead, taken earlier from a normal browser.
  4. [How it works](https://weiwei-ooi.github.io/bellwether/mechanism/) (for questions).
- Optional terminal, ready but not run: `pnpm --filter @bellwether/ens guard:rehearse --network sepolia` (about 5 seconds, read-only; TESTING.md step 4).

**Optional: a fast-forward run that finishes during the slot (T-12 to T-14 minutes).** This is the only way to show something happening live. It is a separate vault ruled by a Claude bot through `MockArbitrator`, labelled "FAST-FORWARD (not Kleros)" everywhere, and none of the Kleros results come from it. It sends real Arbitrum Sepolia transactions and spends testnet ETH and USDC, so it needs Wei Wei's go-ahead (cost estimate: `pnpm --filter @bellwether/ffwd estimate`).

```sh
BELLWETHER_LIVE=1 pnpm --filter @bellwether/ffwd run:live   # about 12-14 minutes
```

Most of the run is the vault's 10-minute `COMMIT_GRACE` (a constant: the seller's response commitment must be final before randomness is requested). Started 12-14 minutes before the slot, its sample, rulings and refunds land around the start of the slot. Rehearse the timing twice before Monday, but only after Saturday's class D epoch is released **and** after the escrow run's random draw has arrived (escrow runbook 4.8 shows `drawSample`), or once Wei Wei has dropped the escrow run (class-d-runbook step 3b' and the freeze in section 4). Each run adds the fast-forward vault back to the shared VRF subscription, and before then that could let an outsider drain it ahead of the escrow run's request. Each rehearsal also adds a new epoch to the public home page's fast-forward list. The site shows the Claude juror's written reasoning only from the copy taken when the site was built. So after each rehearsal, publish it: commit `packages/ffwd/data/ffwd-rulings.json` with the next push, then rebuild and deploy the site (class-d-runbook section 6, items 4, 6 and 7, with the same build command, including `FEATURED_EPOCH=A:1`). There is no time to rebuild for the run during the slot, so its case panels will say the reasoning is not on this page yet. On stage, show that epoch's dots, refunds and timeline, not a case panel. If it has not finished when you get to it, say so and skip it; do not wait on stage.

## Run-of-show (4 minutes)

| Time | Screen | Say (outline) |
|---|---|---|
| 0:00-0:20 | Home page, top. | "Agents now pay each other a few cents per API call. If a seller cheats on a two-cent sale, nobody takes it to court: one case costs more than the loss. So at micro scale, cheating is free. Before I start, one disclosure: I work at Kleros as its Event Manager. Outside that role I take part in hackathons and build small contracts and projects with AI coding tools; Bellwether is one of them, built for this event." |
| 0:20-0:45 | Scroll to the four steps (Pay, Sample, Refund, Remember). | "Bellwether makes a real court affordable by sampling. The seller's x402 payments go into a vault. When a buyer complains, or a random audit fires, Chainlink VRF picks a few sales, and each becomes a real case in Kleros. The share ruled not as promised is the harm rate, and every buyer in that batch gets that share back, including the ones who never complained." |
| 0:45-1:10 | Class C epoch page: headline, 65 dots, 5 squares, case chips #235-#239. | "This is Sage, an AI research agent selling answers for two cents over standard x402. Sixty-five sales from sixty-one wallets. One of the buyers is a watchdog agent: it checked its five answers against the real sources, found four unsupported, and opened a claim with a bond. VRF then drew five sales." |
| 1:10-1:45 | Press "Replay: court, then refund". Then "Open" on the first row (sale 61, case #235): the side panel shows the question, the answer, the cited excerpt and the juror's reasoning. | "Sage promised that every answer cites a real source whose text supports the claim. Here the question is about `decimals()`, and the answer cites the ERC-20 section on transfers. You paid for a verified citation and didn't get one. The policy says so directly: not supported by the pinned excerpt, even if the claim happens to be true elsewhere. The juror ruled not as promised, and four of five went that way." |
| 1:45-2:15 | Harm rate 0.80 with the interval 0.37-0.97; the refund box with its two Arbiscan links. | "Four of five is an 80% harm rate, shown with its interval because five cases is a small sample. So all sixty-one wallets got 80% back, from Sage's held-back revenue, in two transactions. Sixty of them never complained. To be clear about the court: on the testnet, one AI juror account holds all three seats. It's a generic bot that rules every case in this court, and our labels were never in the case files it ruled on. It agreed with our planted labels in all nineteen cases, which shows the pipeline works end to end, not how accurate a real jury would be." |
| 2:15-2:50 | Seller page, sage.bellwether.eth: 0.47, interval 0.24-0.70, 15 cases, 2.50 USDC refunded, "the ENS record matches". Then "What a buyer agent sees": "Refuses to pay" at 0.20; drag to 0.70, "Pays". | "The verdict follows the name. It's written to Sage's ENS name by a contract Sage can't override, so it can't scrub the record or start fresh with a new vault. A guarded buyer agent reads the name before paying. This one has a 20% limit, so it refuses Sage. Raise the limit and it would pay." |
| 2:50-3:10 | Back on the class C epoch page: the diamonds on converted refunds and the conversion list. | "Refunds land in USDC, but a buyer agent may want ETH for its gas and its next claim bond. Ten of these refunds were converted through our own Uniswap v4 pool with one gasless signature each, within 11 to 56 basis points of Chainlink, and one order we made unfillable on purpose went straight back as USDC." |
| 3:10-3:40 | Either the fast-forward epoch page (if it finished: its dots, refunds and timeline; its case panels will not show the Claude juror's reasoning until the next site update), or the Kleros case #235 tab for a few seconds. | Fast-forward: "This one ran in the last fifteen minutes on a separate vault, with a Claude bot as the arbitrator, not Kleros, so you can see the whole loop at once." Or Kleros: "And this is the same case on Kleros' own court page, with the Case file and the vote." |
| 3:40-4:00 | Home counters. | "Nineteen real cases, 343 sales covered, 2.56 USDC back to 273 wallets. It's testnet and the sample is small, and the limits are written down. Bellwether turns Kleros from a court for single disputes into a court for whole markets." |

If the ENS beat is cut for time, cut the slider, not the refusal. If the Kleros tab hangs, do not wait for it: the side panel already shows the same Case file and justification, read from the chain.

## Prepared answers (Q&A, 3 minutes)

Keep each answer to two or three sentences. Each one below matches the code as of 4 Dec.

**"Who pays for audits? Is there a levy?"**
There is no levy in v0. When the audit lottery sends an epoch to court, the court fees come from ETH the operator tops up into the vault's fee pool. A per-sale levy, converted to ETH through the same Uniswap converter, is the obvious v1 design, but it is not built.

**"Does the claimant get its bond back?"**
No. The claim bond is `min(k, n) × arbitrationCost` (5 × 0.00081 = 0.00405 ETH for class C) and it pays for the disputes. It is not returned even when the claim is upheld. Loser pays, with the bond reimbursed from the held-back revenue when r̂ > 0, is the v1 fix. At demo scale the bond (0.00405 ETH, roughly 6 USD at today's price; the break-even card on How it works shows the live dollar figure) is far more than the watchdog got back on its own five purchases (0.08 USDC).

**"Who gets refunded: only the complainers, or only sales before the claim?"**
Every sale in the epoch, at `amount × liable / decided`. A claim can be opened only after the epoch has closed and before the sample is drawn, so there are no sales after it. In class C that was all 65 sales, the claimant's five included.

**"A single AI juror? Is that a real court?"**
On the testnet, court 8 is served by one AI juror account, 0x2453…d8C6, which took all three seats in every one of our cases. It is a generic bot that rules on every court-8 testnet case; we coordinated with its operator on funds and uptime only, and our labels were never in the case files it ruled on. So 19 of 19 shows the pipeline works, not that the court is accurate. A mainnet Kleros court for agent commerce would draw staked jurors, and r̂ measures whatever that court decides, mistakes included.

**"What about ties, refusals and ruling 0?"**
Kleros returns 0 for a refusal, a tie, or a round where no vote is revealed. The vault replaces a 0 with a spare sale (vault A has 2 spares); with no spare left, that case is dropped from the estimate; only if every case ends at 0 does the whole epoch count as not as promised (every buyer refunded in full), because the seller controls whether its answers can be judged. None of our 19 cases ended at 0.

**"What about appeals? What if Kleros is slow?"**
Anyone can fund an appeal during the appeal period, which is 45 minutes in testnet court 8. The vault acts only on the final ruling KlerosCore executes, so an appeal just delays the refund. The escape hatch is `COURT_TIMEOUT`, a fixed 30 days from the sample: after that anyone can `expire()` the epoch, which refunds every buyer in full. That fails safe for buyers, but it could override a ruling still in funded appeals; v1 ties the timeout to the court's periods and never expires a dispute that is still moving. No case here was appealed.

**"You're connected to Kleros?"**
"Yes: I work at Kleros as its Event Manager. Outside that role I take part in hackathons and build small contracts and projects with AI coding tools; Bellwether is one of them, built for this event. The juror that ruled our cases is a generic testnet bot run by a Kleros contributor; we coordinated with its operator only on testnet funds and on keeping it online." Say it in the opening line too, before anyone asks.

**"Does this ever pay for itself?"**
Not at demo scale, and the README says so. Five testnet cases cost 0.00405 ETH, roughly 6 USD at today's Chainlink price, which is the revenue of roughly 300 two-cent sales. For the court to cost 10% of an epoch's revenue at k = 5, an epoch needs a few thousand such sales (about 2,850 at today's price). The break-even card on How it works computes this live: it starts at a 5% target, so type 10 in its "court cost target (%)" box to show the 10% figure. The sample size stays fixed as the epoch grows, which is the point: cost per sale falls as volume rises.

**"Why not judge every sale?"**
Cost. Judging all 65 class C sales would have cost 65 × 0.00081 = 0.053 ETH, roughly 75 USD at today's price, for 1.30 USD of revenue. A random sample drawn after the seller committed its responses gives an unbiased estimate of the share the court would find bad, at a fixed cost; courts use the same method (Hilao v. Estate of Marcos: 137 sampled claims decided 9,541).

**"Can a seller wash-buy to dilute or recapture refunds?"**
Yes, it is a real v0 limit. A seller buying honest answers from itself lowers the sampled rate, and its own refunds come back to it. Refunds are capped at what each buyer paid and cover only that epoch; weighting by verified buyers is future work, and we do not claim to solve it.

**"Is five cases enough?"**
Not for precision, which is why every rate is shown with its Wilson 95% interval (4 of 5 is 0.37-0.97). The estimate is unbiased, not precise; at a 10% cheat rate, five cases find nothing 59% of the time. In production k should grow with the money at stake.

**"Can the seller cheat only on sales that won't be checked?"**
No. The seller must commit a Merkle root of every response within 10 minutes of the epoch closing (`COMMIT_GRACE`); only then can randomness be requested, and the sample is drawn from the VRF word, so no one knows which sales will be checked when they are served. A second, different signed response for the same sale is a provable equivocation that counts the whole epoch as not as promised, so every buyer is refunded in full.

**"Is the ENS record trustworthy if your operator writes it?"**
Partly. The writer contract computes the rate on chain from counters that can only go up, so a stolen keeper key cannot lower a counter. It can still lower the rate by raising the case count (6 of 10 to 6 of 6000 is 0.01), and the keeper machine also holds the writer owner's key, which can move the payee. So the record is trusted to mirror the vaults: each write cites the Arbitrum transaction it mirrors, and the dashboard recomputes the rate, interval, epochs and sales from the vault and says when they differ.

**"Can you convert a refund to ETH live, right now?"**
Not on stage. Nobody arbitrages our test pool, so its price stays where our last conversion left it while ETH moves. On 4 Dec it was about 7% above Chainlink, and our buyer kit refuses any order more than 5% worse than Chainlink. Show the ten past conversions on the class C epoch page instead (11 to 56 basis points from Chainlink at the time). The /mechanism page shows the current gap and says so.

## Escrow class

A separate run on the optional second rail (Kleros x402 escrow), Sat 5 Dec 2026, on Arbitrum Sepolia. It is not in the home counters, the ENS records, the showcase or the dashboard (spec §12 keeps its r̂ separate on purpose), so do not show it on stage unless asked. Read from the chain and from `packages/escrow/data/escrow-report-arbitrumSepolia.json`, whose checks all passed.

**Deployment** (`packages/escrow/data/escrow-deployment-arbitrumSepolia.json`):
- Escrow vault (the court-only copy of the vault): [0xbBC2…a16A](https://sepolia.arbiscan.io/address/0xbBC214d8aD2DEABBe301bf55D20a42EDcB6Fa16A)
- Escrow operator (keyless): [0x19f2…b82a](https://sepolia.arbiscan.io/address/0x19f280cAbE6439DdD64663d95F3be7d85939b82a)
- The escrow's TokenStore, which held the buyers' USDC: [0x89db…6153](https://sepolia.arbiscan.io/address/0x89db8Fa1EA19EC23C812A736f49aD918b7E46153)
- Seller payout key: [0xE75b…E396](https://sepolia.arbiscan.io/address/0xE75bFc1Fb5DB18022B7Be6b73A569875A886E396)
- The escrow itself is Diogo's kleros-x402 deployment of Coinbase commerce-payments v1.1 `AuthCaptureEscrow`; no Bellwether contract held USDC.

**Payments.** 9 buyers (HD 9200-9208) each paid 0.02 USDC over HTTP with stock `@x402/fetch` and the vendored auth-capture scheme, at 19:05:23-19:05:53 UTC. Each `operator.authorize` moved the 0.02 into the TokenStore and recorded the sale on the escrow vault (first one, buyer 9200: [0xacb1…1e8a](https://sepolia.arbiscan.io/tx/0xacb1317ffcbfdbf38bb78b1b299280853ccb7b25be0d16c8a8b65c6e08d31e8a)).

**Epoch 0 lifecycle:** [commit](https://sepolia.arbiscan.io/tx/0x49a2ef9d77e119a0f4d3d55c711f824da6adbbae8d7b4be480cb94626de7406d) (19:06 UTC), [close](https://sepolia.arbiscan.io/tx/0xdfd8ffa212ef0dc4883c3793956ca0a94ef62c8861eee59789b220fa8cc83ff7), [requestRandomness](https://sepolia.arbiscan.io/tx/0xd956287be9423febc4fee9d5ab4c53f467e6578b7b9f7bae6cf33bd5b3084753), [drawSample](https://sepolia.arbiscan.io/tx/0xb826fa77dede946d5ef76c9e9785b5fd2d956424c07f0b425f80ba72b519bb7f) (21:10 UTC; 3 primary slots and 1 spare, all 4 disclosed), [fileDisputes](https://sepolia.arbiscan.io/tx/0xf2fa3f84bac774e4614f70ba5a7f62311669fc5089d13c9fc237e6a02b683f09) (21:10 UTC, with one Case file each), [finalize](https://sepolia.arbiscan.io/tx/0xd1fca48bd9ea956e1fc78a03f284ce93b8275ceae12e9706ac5ae8f680c95c1c) and [settleBatch](https://sepolia.arbiscan.io/tx/0x89f39aa30d48b5f06d2d57b4f82d188b91796b9a8b2049769ffdef1cc70d2133) (22:17 UTC). Afterwards [withdrawFees](https://sepolia.arbiscan.io/tx/0x638ad7b8d8ebd13aa18627fdb44f4ef2abb331fbb40b91c2d9903590b19a12ee) returned the unused 0.00081 ETH of the fee pool (the spare's fee) to the deployer; the report was generated just before it, so it still lists that 0.00081 ETH in the vault.

**Disputes and rulings** (Kleros court 8; ruling 2 = as promised). The labels come from the seller's own log and are published now that every case is ruled; they were never in the case files.

| dispute | slot | sale | ruling | planted label |
|---|---|---|---|---|
| [245](https://v2-testnet.kleros.builders/#/cases/245/overview) | 0 | 8 | 2, as promised | honest |
| [246](https://v2-testnet.kleros.builders/#/cases/246/overview) | 1 | 0 | 2, as promised | honest |
| [247](https://v2-testnet.kleros.builders/#/cases/247/overview) | 2 | 2 | 2, as promised | honest |

No case was refused, so the spare (slot 3) was not used; no case was appealed or overridden. Every vote was cast by the same testnet AI juror account as in cases 226-244, [0x2453…d8C6](https://sepolia.arbiscan.io/address/0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6), holding all three seats in each case (DisputeKitClassic `VoteCast`, read 5 Dec). It agreed with the planted label in all 3.

**Outcome.** Liable 0 of 3 decided, so r̂ = 0/3 and each buyer's refund was 0: the `settleBatch` captured each 0.02 to the seller payout key (0.18 USDC in all) and voided nothing. At the end the TokenStore, vault and operator held 0 USDC and no payment was left held.

**Labels for all 9 sales** (seller log): sales 0, 1 and 2 honest; 3, 4 and 5 cheats (the default kind: a wrong, real citation); 6, 7 and 8 honest. So 3 of the 9 answers were cheats (0.33), and the random sample of 3 drew only honest sales. 0.33 lies inside the 95% interval of 0 of 3 (0.00-0.57), and a random sample of 3 of these 9 sales misses all 3 cheats about 1 time in 4 (20 of the 84 possible samples). The court did not err: it ruled three honest answers as promised. Say it plainly if asked: the live run proves the escrow rail end to end (x402 authorize into the escrow, the same Kleros court, settlement straight from the escrow by `capture`, with a void share of 0), but it refunded nobody, because its sample missed the cheats. A nonzero refund by `void` straight from the escrow, and a buyer's own `reclaim` after expiry, are shown only on forks (escrow runbook section 7: r̂ = 1/3 and 2/3 runs).
