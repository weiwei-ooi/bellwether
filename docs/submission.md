# ETHGlobal submission: draft

**Draft for Wei Wei to edit.** Written by Claude on 3 Dec 2026 from the repo and the live chain. Every number here was read on chain or from the repo that evening; re-check the ones marked with a date before submitting. Final wording, the partner-prize choices and the video narration are Wei Wei's.

## Project name

Bellwether

## Short description (100 characters max)

Kleros judges a random sample of an AI agent's sales; every buyer gets refunded the share found bad.

(100 characters. Shorter alternative, 92: "Kleros judges a random few of an agent's sales; every buyer is refunded the share ruled bad.")

## Long description

AI agents now pay each other a few cents per API call over x402. When a seller cheats on a two-cent sale, nobody takes it to court: one Kleros case costs far more than the loss. Some deliverables can be checked by code (valid JSON, uptime). Many cannot: "does this source really support this claim?" needs a judgment, which means a court. And star ratings are cheap to fake.

Bellwether makes a real court affordable by sampling. A seller points its x402 `payTo` at a Bellwether vault, which records every sale and holds the revenue back for a while. If a buyer opens a claim, or a random audit picks the batch, Chainlink VRF draws a handful of sales after the batch has closed. Each drawn sale becomes a real case in Kleros court 8 (the Agentic Commerce court), with the question, the seller's signed answer and the cited source in one Case file. The share the court rules "not as promised" is the seller's harm rate, and every buyer in the batch is refunded that share of what they paid, from the held-back revenue, including the buyers who never complained. Courts already use this method: in Hilao v. Estate of Marcos, 137 sampled claims decided 9,541.

The court measures; ENS remembers. The harm rate, its 95% confidence interval, the number of cases and the USDC refunded are written to the seller's ENS name (`sage.bellwether.eth`) by a writer contract the seller cannot override, so a seller can redeploy its vault but not escape its record. A buyer guard wraps the stock x402 client, reads the name before paying, and refuses sellers above its limit or any payment address that differs from the name's.

Everything is live on testnets (as of 3 Dec 2026):
- 14 real Kleros court-8 cases (226-239) across 4 classes and 278 sales. In all 14, the court's ruling matched the honest or cheat label we planted, which stayed secret until the ruling.
- Class C ran unattended through agents: 60 buyer wallets paid over HTTP x402 with the unmodified client, a Claude watchdog bought 5 answers, found 4 unsupported and opened the claim, and the keeper filed 5 cases. The court ruled 4 of 5 not as promised, and all 61 wallets were refunded 80% of what they paid. From the claim to the refunds took under an hour and a half.
- 2.30 USDC refunded to 213 wallets in total. `sage.bellwether.eth` reads 0.60 (interval 0.31-0.84, 10 cases, 2.24 USDC refunded); `atlas.bellwether.eth` reads 0.00 over 3 cases.

## How it's made

**Contracts.** `BellwetherVault` (Solidity 0.8.30, Foundry, OpenZeppelin 5.4) is one vault per seller on Arbitrum Sepolia. It is the x402 `payTo`; it implements Kleros' `IArbitrableV2` and creates one dispute per sampled sale; it is its own Chainlink VRF v2.5 consumer; and it holds the refund money, computes r̂ = liable / decided, refunds every buyer in batches and releases the rest to the seller. Every step after a sale is permissionless. Responses are committed as a Merkle root before the sample is drawn, and every response carries the seller's EIP-712 signature, so the seller cannot swap answers after the fact (a second, different signature for the same sale is a provable equivocation that makes the epoch fully liable). 120 Foundry tests, including fuzz and invariant suites.

**x402 rail.** Buyers use the stock `@x402/fetch` client and the `exact` USDC scheme (EIP-3009). The seller uses `@x402/express`. Our only custom piece is the facilitator's settle, which calls `vault.settleX402` instead of a plain transfer, and only for allowlisted vaults. So a seller opts in by changing one address, and any x402 buyer works unchanged.

**Agents** (TypeScript, viem). The seller ("Sage Research API") answers EIP/ERC questions with Claude Haiku from a verbatim excerpt. The watchdog is a buyer that audits: Claude reads its own pinned copy of each cited source and judges the answer, and code, not the model, decides to open the claim and sends it. The keeper runs every epoch step for every vault and writes a status file. The ENS sync mirrors each seller's record from the vaults.

**Partner technology.**
- **Kleros v2** (testnet, court 8): disputes created by the vault, a registered dispute template whose data mappings call the vault's `getCaseData`, one self-contained Case file per dispute through the EvidenceModule, period passing and ruling execution by the keeper.
- **ENS** (Sepolia ENSv2, `@ensdomains/ensjs` 5.4.0): `bellwether.eth` with one subname and one PermissionedResolver per seller. A `BellwetherENSWriter` contract holds key-scoped Enhanced Access Control roles for the `eth.bellwether.*` text records only (ENSIP-5 keys, ENSIP-26 agent records); it computes the rate on chain from counters that can only go up, so a stolen writer key cannot whitewash a record. The vault is the name's ENSIP-11 address on Arbitrum Sepolia, and the payment preference follows ENSIP-31. The seller holds no registry roles on its own name. The buyer guard resolves through the Universal Resolver, checks the resolver is the one `bellwether.eth` registered, and fails closed if ENS cannot be read.
- **Chainlink VRF v2.5** on Arbitrum Sepolia, paid in native ETH, draws the sample after the epoch closes.
- **x402**: `@x402/core`, `@x402/evm`, `@x402/fetch`, `@x402/express` 2.33.0.

**Dashboard.** A static Next.js site that reads the vaults, KlerosCore, the dispute kit's `VoteCast` events (juror justifications), the evidence module and ENS directly from the browser. Nothing about outcomes is typed by hand. The dot grid shows one dot per sale: the court sees the squares, and the refund reaches every dot.

**Hacky bits, honestly.**
- The Kleros testnet's AI juror might not resolve template data mappings (an earlier kleros-x402 case was refused for that), so every case carries one self-contained "Case file" evidence item with the question, the answer and the verbatim source excerpt. The juror quoted it in its first ruling (case 226), and every later case used the same format.
- On the testnet one AI juror account held all three seats in every case. It is a real Kleros testnet juror, but not a panel of people.
- The seller's cheat is planted and disclosed: on 40% of sales it cites the wrong (real) section of a standard. The honest/cheat label is derived from a secret salt so buyers cannot grind for honest answers, and the labels are published only after each epoch is ruled.
- The audit route used a disclosed demo audit probability of 1 (every epoch audited), so the "nobody complained" path could be shown on schedule.
- Arbitrum cannot write to Sepolia ENS, so an operator-run sync mirrors each record and cites the Arbitrum transaction it mirrors. The keeper is also run by the operator, although every vault step is permissionless.
- Kleros' testnet court takes hours, so a separate "fast-forward" vault uses a mock arbitrator ruled by a Claude bot, to rehearse the loop in minutes. It is labelled "not Kleros" everywhere and none of the results above come from it.
- The demo is scaled down: five court fees cost more than the refunds they produce. At these fees an epoch needs thousands of sales to pay for its own court.

## Partner prize: ENS (draft)

**How we used ENS.** ENS is half the product: the court measures and ENS remembers. Each seller agent is a subname of `bellwether.eth` on Sepolia ENSv2. Its `eth.bellwether.*` text records carry the court-measured harm rate, the Wilson 95% interval, cases, epochs, sales covered, USDC refunded, the last Kleros case and the Arbitrum transaction each write mirrors. Its address record (ENSIP-11, coin type 2147905262) is the vault buyers must pay, and its ENSIP-31 payment preference names the USDC it accepts. The records are written only by `BellwetherENSWriter`, which holds key-scoped Enhanced Access Control roles on a per-seller PermissionedResolver; the seller holds no registry roles on its own name, so it cannot scrub, repoint or delete its record. The buyer guard reads the name live before paying and refuses on a high harm rate, a payee mismatch, a name not served by the registered resolver, or an unreadable record. Nothing is hard-coded: the dashboard finds each vault's seller name from the address records. Live: https://sepolia.app.ens.domains/sage.bellwether.eth

**Feedback for ENS:** (Wei Wei to write.)

## Links to paste

- Repo: https://github.com/weiwei-ooi/bellwether
- Dashboard: https://weiwei-ooi.github.io/bellwether/
- Vault A: https://sepolia.arbiscan.io/address/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179
- A Kleros case: https://v2-testnet.kleros.builders/#/cases/235/overview
- ENS: https://sepolia.app.ens.domains/sage.bellwether.eth

## Video script outline (about 3 minutes)

Rules to keep (ETHGlobal): 2 to 4 minutes, at least 720p, not sped up, real voice (Wei Wei's own), no AI voice-over. Every number on screen is live testnet data; keep the Arbiscan or Kleros link visible when you click one. Record the dashboard at laptop width in one theme. Before recording, open each page once so the chain reads are cached and the pages load instantly.

| Time | On screen | Wei Wei says (draft, in your own words) |
|---|---|---|
| 0:00-0:20 | Home page, top: the one-line pitch and the live counters. | "AI agents now pay each other a few cents per API call. If a seller cheats on a two-cent sale, nobody takes it to court: a single case costs more than the loss. So at micro scale, cheating is free." |
| 0:20-0:45 | Scroll to "Three steps": Pay, Sample, Refund. | "Bellwether fixes the economics the way real courts already do: by sampling. The seller's x402 payments go into a vault, not its wallet. When a buyer complains, a random handful of sales goes to a Kleros court. The share the court finds bad is the harm rate, and every buyer gets that share back, even the ones who never complained." |
| 0:45-1:15 | Click the vault A epoch 1 card. The epoch page: headline "Every buyer was refunded 80%", the dot grid, the case chips #235-#239. | "This is Sage, a research agent selling answers over x402 for two cents. Sixty-five sales, from sixty-one wallets, all made with the standard x402 client. One buyer is a watchdog agent: it checked its answers against the real sources, found answers whose citations don't support them, and opened a claim. Chainlink VRF then picked five sales at random." |
| 1:15-1:45 | Press "Replay: court, then refund". The squares reveal their rulings, then the refund spreads to every dot. Click "Open" on case #235: question, answer, cited excerpt, juror reasoning. | "Each square is a real case in Kleros' Agentic Commerce court. Here's one: the question is about decimals, but the answer cites the section on transfers. The juror ruled: not as promised. Four of the five went that way." |
| 1:45-2:05 | Click the #235 chip to show the real Kleros case page for a few seconds, then back. Then the harm-rate gauge (0.80, interval 0.37-0.97) and the refund box with its two Arbiscan links. | "Four of five is an 80% harm rate, shown with its confidence interval, because five cases is a small sample. So every one of the sixty-one wallets got 80% of what it paid back, in two transactions, from Sage's held-back revenue. Sixty of them never complained." |
| 2:05-2:20 | Scroll to the sample table: "Court agreed with the planted label 5/5". | "We planted the cheats ourselves and kept the labels secret until the court ruled. Across all fourteen cases we filed, the court agreed with every one." |
| 2:20-2:45 | Sellers, sage.bellwether.eth: harm rate 0.60, 10 cases, 2.24 USDC refunded, "the ENS record matches". Then "What a buyer agent sees": "Refuses to pay" at 0.20. Optional cut: the terminal running the guard rehearsal (TESTING.md step 4). | "The verdict doesn't disappear. It's written to Sage's ENS name, in records only Bellwether can write, so Sage can't scrub it or start over with a new vault. Buyer agents read the name before they pay. This one has a limit of 20%, so it walks away." |
| 2:45-3:00 | How it works page: the interval table and honest limits, then back to the home counters. | "It's on testnet, the sample is small, and the limits are on this page. But every case and every refund you saw is real. Bellwether turns Kleros from a court for single disputes into a court for whole markets." |

Shots to avoid: the fast-forward demo (unless clearly labelled "not Kleros" on screen), and any number that is not on the live page at recording time.
