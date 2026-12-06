# Bellwether

Class-action refunds for AI agents that buy from other AI agents. A buyer agent pays a seller agent two cents per answer over [x402](https://x402.org) (payments made inside ordinary web requests). The money waits in a smart-contract vault instead of going straight to the seller. If a buyer complains, or a random audit picks the batch of sales (the dashboard calls a batch an epoch), a few of the seller's sales are drawn at random (Chainlink VRF), and each one becomes a case in a Kleros court (on its testnet): "did this answer keep the seller's promise?" The promise: every answer cites a source, and the cited passage itself says what the answer states. The share the court finds not as promised is the seller's harm rate (r̂). Every buyer in that batch gets that share of their money back, including buyers who never complained. The harm rate is then published on the seller's ENS name (sage.bellwether.eth), so other agents can check it before they pay; the dashboard's seller page runs that check on the live record.

![The Bellwether dashboard: one dot per sale, the squares are the sales Kleros judged, and every buyer in the batch was refunded 80%](docs/images/home.png)

Built during ETHGlobal Agentic Markets (3 to 6 Dec 2026), From Scratch track. Everything below runs on testnets: Arbitrum Sepolia, the Kleros v2 testnet court, and Sepolia ENSv2.

- Dashboard: https://weiwei-ooi.github.io/bellwether/
- Test it yourself: [TESTING.md](TESTING.md)
- Every case filed during the event: [docs/showcase.md](docs/showcase.md)

**As of 5 Dec 2026:** 343 sales, 19 real Kleros testnet cases (226-244; one testnet AI juror account cast every vote, see [Results](#results)), and 2.56 test USDC refunded to 273 test wallets, 272 of which never complained. These numbers come from our own test buyers and sellers, not real customers: our scripts ran the first three batches, and our agents ran the fourth and fifth on their own (see [Results](#results)). On purpose, so the court has something to find, we set the seller Sage Research API to give an answer its cited source does not back up on about 40% of its sales, and the seller Atlas Data API on 6 of its 60 sales. Quickest proof: [one batch of sales on the dashboard (vault A, epoch 1)](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/) · [Kleros case 235](https://v2-testnet.kleros.builders/#/cases/235/overview) · [a refund transaction](https://sepolia.arbiscan.io/tx/0x646a0813b2046d75e949f5a6e774fa6c7527f8597882046993e5627241c0fb49) · [the seller's harm rate, read live from its ENS name sage.bellwether.eth](https://weiwei-ooi.github.io/bellwether/seller/sage.bellwether.eth/) ([TESTING.md](TESTING.md) has a command-line check).

**One run done by the agents, unattended (the batch above, vault A epoch 1, which [Results](#results) calls class C):** a Claude "watchdog" buyer agent bought 5 answers over x402, checked each against its own copy of the cited source, found 4 not supported and opened the claim on chain by itself. Those 4 were exactly the 4 answers we had planted as cheats among its 5 purchases, and it called the fifth, an honest answer, supported. Our keeper bot then drew the sample with Chainlink VRF and filed 5 Kleros testnet cases (235-239); once the testnet AI juror had ruled them, it refunded 80% to all 61 buyer wallets, 85 minutes after the batch closed ([that batch on the dashboard](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/); every transaction under [Results](#results)). There is also a separate [fast-forward demo vault](https://weiwei-ooi.github.io/bellwether/vault/0xe7E47d5B726e790918D22D41C877D7E31cAc810d/epoch/0/), where the whole loop finished in minutes because a Claude bot we run stands in for the court. It is not Kleros, and its numbers are in none of the totals above.

## The problem

Agents now pay each other a few cents per API call. If a seller cheats on a two-cent sale, no buyer will take it to court: a single Kleros testnet case in court 8 costs 0.00081 ETH (`arbitrationCost`, read from [KlerosCore](https://sepolia.arbiscan.io/address/0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479)), far more than the loss. So cheating at micro scale goes unpunished.

Some of what agents sell can be checked by code: valid JSON, uptime, a correct number. Much of it cannot. "Does this source really support this claim?" is a judgment call, and that needs a court. Reputation scores do not solve it either: star ratings and review counts are cheap to fake with a few wallets, and a seller with a bad score can redeploy under a new address.

## How it works

1. **Pay.** The seller sets its x402 `payTo` to its `BellwetherVault`. Buyers use the stock x402 client, unchanged. A small facilitator settles each payment through `vault.settleX402`, which records the sale (buyer, amount, nonce). The seller signs every response, so neither side can later change what was served. Sales are grouped into epochs. When an epoch closes, its revenue is held back (the holdback). The seller commits a Merkle root of every response it served before anyone knows which sales will be checked.
2. **Sample.** An epoch goes to court if a buyer opens a claim (posting `min(k, n) × arbitrationCost` as a bond) or the audit lottery picks it. Chainlink VRF v2.5 then draws k sales plus spares. The seller must disclose each drawn response; an undisclosed one goes to court with no Case file, and the policy tells jurors to rule it not as promised (the vault does not enforce this: a juror who refuses such a case lets a spare replace it; see [Honest limits](#honest-limits)). Each drawn sale becomes one Kleros case with one self-contained "Case file" as evidence: the question, the answer, and the verbatim excerpt of the source the answer cites.
3. **Refund.** The harm rate r̂ = (sales judged not as promised) / (sales judged). `distribute` gives every buyer in the epoch the same share of what they paid back: amount × r̂ (`amount × liable / decided` in the contract, where `liable` counts the sales judged not as promised and `decided` the sales judged). It pays in batches, and only then releases the remainder to the seller.
4. **Remember.** The court-measured harm rate, its Wilson 95% interval, the cases and the money refunded are written to the seller's name (`sage.bellwether.eth`) by a writer contract the seller cannot override. A buyer guard (`guardedFetch`) reads the name before paying and refuses sellers above its limit. The demo's buyers (class C, and class D on Sat 5 Dec; see [Results](#results)) are stock x402 clients and do not run it; you can see the guard on the dashboard's [seller page](https://weiwei-ooi.github.io/bellwether/seller/sage.bellwether.eth/) and with a read-only command, `guard:rehearse`, which tries it against a fake seller on your own machine and sends no transaction ([TESTING.md step 4](TESTING.md#4-the-buyer-guard-refuses-sage-and-pays-atlas)).

The dashboard shows this as a dot grid: one dot per sale. The court only sees the squares (the sampled sales), and the refund reaches every dot. Example: [vault A, epoch 1](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/), 65 dots, 5 squares, 4 ruled not as promised, every buyer refunded 80%.

## What is live

| What | Where |
|---|---|
| Vault "smoke" (a 3-sale smoke test under the Sage Research API name, to check the whole pipeline once; audit route, k = 1; in no ENS record; retired 5 Dec, see below) | [0x9D3E…b7f9](https://sepolia.arbiscan.io/address/0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9) |
| Vault A "Sage Research API" (claim route, k = 5) | [0x6346…E179](https://sepolia.arbiscan.io/address/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179) |
| Vault B "Atlas Data API" (audit route, k = 3; retired 5 Dec, see below) | [0x505D…4734](https://sepolia.arbiscan.io/address/0x505Dd72a254C5bD2d3375c558284b77B609b4734) |
| Kleros cases (court 8, Agentic Commerce) | [226](https://v2-testnet.kleros.builders/#/cases/226/overview), [227](https://v2-testnet.kleros.builders/#/cases/227/overview), [228](https://v2-testnet.kleros.builders/#/cases/228/overview), [229](https://v2-testnet.kleros.builders/#/cases/229/overview), [230](https://v2-testnet.kleros.builders/#/cases/230/overview), [231](https://v2-testnet.kleros.builders/#/cases/231/overview), [232](https://v2-testnet.kleros.builders/#/cases/232/overview), [233](https://v2-testnet.kleros.builders/#/cases/233/overview), [234](https://v2-testnet.kleros.builders/#/cases/234/overview), [235](https://v2-testnet.kleros.builders/#/cases/235/overview), [236](https://v2-testnet.kleros.builders/#/cases/236/overview), [237](https://v2-testnet.kleros.builders/#/cases/237/overview), [238](https://v2-testnet.kleros.builders/#/cases/238/overview), [239](https://v2-testnet.kleros.builders/#/cases/239/overview), [240](https://v2-testnet.kleros.builders/#/cases/240/overview), [241](https://v2-testnet.kleros.builders/#/cases/241/overview), [242](https://v2-testnet.kleros.builders/#/cases/242/overview), [243](https://v2-testnet.kleros.builders/#/cases/243/overview), [244](https://v2-testnet.kleros.builders/#/cases/244/overview) |
| Dispute template | id 205, [registration tx](https://sepolia.arbiscan.io/tx/0x2418b01a2712115a99a094970ef90984177617a84500d3ed1e09d5b53bc22bba); source in [packages/template](packages/template) |
| ENS names (Sepolia ENSv2) | sage.bellwether.eth: [read live on the dashboard](https://weiwei-ooi.github.io/bellwether/seller/sage.bellwether.eth/) · [ENS app](https://sepolia.app.ens.domains/sage.bellwether.eth) (0.47, 95% interval 0.24-0.70, 15 cases, 2.50 USDC refunded); atlas.bellwether.eth: [read live on the dashboard](https://weiwei-ooi.github.io/bellwether/seller/atlas.bellwether.eth/) · [ENS app](https://sepolia.app.ens.domains/atlas.bellwether.eth) (0.00, 0.00-0.57, 3 cases). The smoke vault's case 226 (0.06 USDC) is in neither record, so the records add up to 18 of the 19 cases and 2.50 of the 2.56 USDC. Both views show the same records: the ENS app lists the `eth.bellwether.*` text records (checked by Wei Wei on 5 Dec), and the dashboard reads them through the Universal Resolver. |
| ENS writer (Sepolia) | [BellwetherENSWriter 0xf551…8b1f](https://sepolia.etherscan.io/address/0xf5517492143cb64bf3f43c04ea4b055306838b1f); latest Sage write [0xed39…13bd](https://sepolia.etherscan.io/tx/0xed3938a6c36bcfe7d6f8d87661fbe66fc44ddd8ba50ef0b9c72cfc69431713bd) |
| Uniswap v4 refund converter | [BellwetherRefundConverter 0x79FF…bEf3](https://sepolia.arbiscan.io/address/0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3) beside the vaults; our hookless v4 USDC/WETH9 pool `0xad77…7754` ([initialize](https://sepolia.arbiscan.io/tx/0x80887081f7429584f9e384a26e4d6834790c2b6ebc15d3013b35bc9978ed3b5a), [seed, LP NFT 855](https://sepolia.arbiscan.io/tx/0x64f1fa20c898171194690c99d94f073173ff0aacf736c0d53b511e9b86f4fb90)); see [Uniswap](#uniswap) |
| Dashboard | https://weiwei-ooi.github.io/bellwether/ (static site, reads the chain in the browser) |

Retired 5 Dec: before class D, the smoke vault and vault B were taken off the shared Chainlink VRF subscription and their court-fee pools were withdrawn, so outsiders could not force court cases on them ([final-audit.md](docs/security/final-audit.md), F1). They can no longer send an epoch to court. A sale paid into either one now would be refunded in full, 7 days after its holdback ends. Their epoch 0 results below are unchanged.

## Results

Every row was ruled in Kleros court 8 on the v2 testnet. All 19 cases were decided by one testnet AI juror account, [0x2453…d8C6](https://sepolia.arbiscan.io/address/0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6), which held all three seats in each case. It is a generic bot that rules on every court-8 testnet case, not only ours, and our labels were never in the case files it ruled on. Our coordination with its operator covered testnet funds and uptime only.

The planted label is the honest/cheat mode the seller used for that sale. It was never part of the evidence. Class C's and class D's labels were published ([ground-truth.json](packages/web/public/ground-truth.json)) only after their rulings. Night 1's labels (cases 226-234) were pushed to the public repo by mistake at 20:04 UTC on 3 Dec. The juror had already voted on case 226 (20:00 UTC); it voted on cases 227-234 20 to 32 minutes after the push (20:24-20:36 UTC). See [N2-M5 in the night-2 review](docs/security/night2-review.md).

The "Juror (one account, all 3 seats) matched planted label" column shows that the pipeline ran end to end: sale, sample, Case file, ruling and refund, with the juror ruling from the Case file as intended. It is not a measure of court accuracy. One AI juror account on 19 cases says nothing about how a panel of staked jurors would rule.

Each row is one class: everyone who bought from one seller in one epoch (one batch of sales). We name the classes by letter in the order they ran. These letters are our names for the runs, not vault letters, and the dashboard does not show them: it shows vault and epoch, linked in the second column. Class A is vault A's epoch 0, class B is vault B's epoch 0, and class C is vault A's epoch 1. Class D is vault A's epoch 3 (Sat 5 Dec); vault A's epoch 2 was closed with no sales.

| Class | On the dashboard | Went to court by | Sales | Sampled | Judged not as promised | Each buyer refunded | Juror (one account, all 3 seats) matched planted label | Cases |
|---|---|---|---|---|---|---|---|---|
| smoke | [smoke vault, epoch 0](https://weiwei-ooi.github.io/bellwether/vault/0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9/epoch/0/) | the audit (this vault was set to audit every epoch) | 3 | 1 | 1 of 1 | 100% (0.02 USDC) | 1 of 1 | [226](https://v2-testnet.kleros.builders/#/cases/226/overview) |
| A | [vault A, epoch 0](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/0/) | buyer claim | 150 | 5 | 2 of 5 | 40% (0.008 USDC) | 5 of 5 | 227-231 |
| B | [vault B, epoch 0](https://weiwei-ooi.github.io/bellwether/vault/0x505Dd72a254C5bD2d3375c558284b77B609b4734/epoch/0/) | the audit (this vault was set to audit every epoch) | 60 | 3 | 0 of 3 | 0% | 3 of 3 | 232-234 |
| C | [vault A, epoch 1](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/) | watchdog agent's claim | 65 | 5 | 4 of 5 | 80% (0.016 USDC) | 5 of 5 | 235-239 |
| D | [vault A, epoch 3](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/3/) | watchdog agent's claim | 65 | 5 | 1 of 5 | 20% (0.004 USDC) | 5 of 5 | 240-244 |

In total: 343 sales, 19 cases and 2.56 USDC refunded (0.06 + 1.20 + 1.04 + 0.26, the vaults' `paidOut`). In class C, 31 of 65 answers were planted cheats (0.48). The 5-case estimate of 0.80 refunded buyers more than that, but 0.48 lies inside its 95% interval (0.37-0.97): the sampling noise the interval is there to show. In class D, 27 of 65 answers were planted cheats (0.42; 11 wrong citations and 16 false statements); the random sample drew only one of them, a wrong citation (case 243), so no false statement reached the court. Its 5-case estimate of 0.20 refunded buyers less than that, and 0.42 again lies inside its 95% interval (0.03-0.63). Across Sage's three epochs with sales, 118 of 280 answers (42%) were cheats, inside the 0.24-0.70 range of its record (0.47 over 15 cases).

- **Night 1 (smoke, A, B)** was driven by the ops scripts ([packages/ops](packages/ops)): buyers signed real EIP-3009 authorizations, settled through `vault.settleX402`, without the HTTP layer. Filing txs: [smoke](https://sepolia.arbiscan.io/tx/0x16787b85e58d97b75eb843114b2640944ad252c1812a43f8da3e3d0568ae8c4e), [A](https://sepolia.arbiscan.io/tx/0x223efd13c1eb89ac395f73cfe323a8b797ff6a2f6c63bc16b3a9689ed6a41456), [B](https://sepolia.arbiscan.io/tx/0x3ca239cdd17f646979675159fbb58e701b508b27eba7daea9efb8d6381b7e375). Evidence txs per case are in [docs/showcase.md](docs/showcase.md).
- **Class C** ran unattended through the agents. 60 buyer wallets paid over HTTP with the stock `@x402/fetch` client, and the watchdog agent bought 5 more. The watchdog judged 4 of its 5 answers unsupported: exactly the 4 we had planted as cheats (sales 61, 62, 63 and 65; sale 64 was honest and it judged it supported). These planted settings come from the seller's log, which is not published. Only sale 61's label is on the dashboard, because only that sale went to court; sale 65 was drawn only as a backup (spare) that was not used. The keeper closed the epoch ([tx](https://sepolia.arbiscan.io/tx/0x4d64d8575cef7c49d352b5fdb2e17f54c44c217826eeec3a52179e507dcc044a)), and the watchdog then opened the claim with a 0.00405 ETH bond ([tx](https://sepolia.arbiscan.io/tx/0xc48bfae77cfe82ef64cf439d14f7a3c94fb4ec38a1bf8e874776681405ac354f); a claim needs a Closed epoch). The keeper then did the rest: VRF request ([tx](https://sepolia.arbiscan.io/tx/0xc8d15c9c0e885cc080fdf49b467ebe168dd2c7d0afcc8a07c1ebbcd2d5e79354), fulfilled by a Chainlink node in [0xd4f3…2ef7](https://sepolia.arbiscan.io/tx/0xd4f343b5feadd7e01bf3062d76570286cfcf5337f4aa1346ff51f1bab0102ef7)), sample, 7 disclosures, filing of 235-239 ([tx](https://sepolia.arbiscan.io/tx/0x8ad73a83aca0da46e96ab1ea3a2e82001811c09d6ecf7663a43308b5590147bf)), one Case file each, refunds to all 61 wallets ([tx 1](https://sepolia.arbiscan.io/tx/0x646a0813b2046d75e949f5a6e774fa6c7527f8597882046993e5627241c0fb49), [tx 2](https://sepolia.arbiscan.io/tx/0xac182d3901a37f15f1235d606485695ac713fedd9f0b500c8f629296f70fcf3d)) and the seller's release ([tx](https://sepolia.arbiscan.io/tx/0x074a8979340a72440790e69677e8b1915b672035eb74f93fa31282c3504452cb)). The epoch closed at 21:29 UTC and the last refund went out at 22:54 UTC.

**Also works with Kleros escrow** (a separate run on the optional second rail, in none of the totals, ENS records or dashboard pages above): on 5 Dec 2026, 9 buyers paid 0.02 USDC each by x402 auth-capture into the kleros-x402 escrow (Coinbase commerce-payments; built by Diogo, see [Credits](#credits)), never into a Bellwether contract ([vault](https://sepolia.arbiscan.io/address/0xbBC214d8aD2DEABBe301bf55D20a42EDcB6Fa16A), [operator](https://sepolia.arbiscan.io/address/0x19f280cAbE6439DdD64663d95F3be7d85939b82a), [one `authorize`](https://sepolia.arbiscan.io/tx/0xacb1317ffcbfdbf38bb78b1b299280853ccb7b25be0d16c8a8b65c6e08d31e8a)); the same court (the same AI juror account, all 3 seats in each case) ruled all 3 sampled sales as promised ([245](https://v2-testnet.kleros.builders/#/cases/245/overview), [246](https://v2-testnet.kleros.builders/#/cases/246/overview), [247](https://v2-testnet.kleros.builders/#/cases/247/overview)), so r̂ = 0/3, each buyer's refund from the escrow was 0, and [one `settleBatch`](https://sepolia.arbiscan.io/tx/0x89f39aa30d48b5f06d2d57b4f82d188b91796b9a8b2049769ffdef1cc70d2133) captured all 0.18 USDC to the seller. We had planted 3 cheats among the 9 sales; the random sample drew only honest ones and missed them (3/9 lies inside the 0.00-0.57 interval of 0 of 3). The run shows the rail end to end (authorize, court, settle); a nonzero refund by `void` is shown on forks only. Details: [docs/showcase.md](docs/showcase.md#escrow-rail-a-separate-run-sat-5-dec).

## Architecture

```mermaid
flowchart LR
  B["buyers<br/>(stock @x402/fetch)"] -- "x402: 402, signed EIP-3009" --> S["seller<br/>Sage Research API"]
  S -- "/verify, /settle" --> F[facilitator]
  F -- settleX402 --> V[("BellwetherVault<br/>Arbitrum Sepolia")]
  S -- "answer + signed receipt" --> B
  W["watchdog<br/>(Claude)"] -- "buys, judges, openClaim" --> V
  K[keeper] -- "commit, close, VRF, sample,<br/>disclose, file, distribute, release" --> V
  V -- requestRandomWords --> C[Chainlink VRF v2.5]
  V -- "createDispute + Case file" --> KL["Kleros court 8"]
  KL -- rule --> V
  V -- "refund r̂ × paid" --> B
  E["ENS sync"] -- reads --> V
  E -- writeRecord --> N["sage.bellwether.eth<br/>(Sepolia ENSv2)"]
  G["buyer guard"] -- "reads before paying" --> N
```

| Package | Role |
|---|---|
| [contracts](packages/contracts) | `BellwetherVault.sol`: one vault per seller. It is the x402 `payTo`, records sales, holds revenue back, consumes Chainlink VRF, files one Kleros dispute per sampled sale (`IArbitrableV2`), computes r̂, distributes refunds and releases the rest. Also `ens/BellwetherENSWriter.sol` and the mocks used by tests. Foundry, Solidity 0.8.30. Spec: [docs/spec/vault-v0.md](docs/spec/vault-v0.md). |
| [facilitator](packages/facilitator) | x402 facilitator (`@x402/core`, `@x402/evm` 2.33.0). Verify is stock; settle only calls `vault.settleX402`, and only for allowlisted vaults. |
| [seller](packages/seller) | "Sage Research API": a paid `/answer` endpoint behind `@x402/express`. Answers EIP/ERC questions with Claude from a verbatim excerpt, signs an EIP-712 receipt per response, keeps the store the keeper discloses from. Cheats on a disclosed 40% of sales: the section it cites does not back up the answer. Through class C every cheat was a wrong citation (a true statement citing a section that does not say it); in class D (Sat 5 Dec), 16 of the 27 cheats are instead a false statement (the right section cited for a statement it contradicts). |
| [buyers](packages/buyers) | Funds buyer wallets and runs a swarm on the stock `@x402/fetch` client; each buyer verifies and keeps its signed receipt. |
| [watchdog](packages/watchdog) | A buyer that checks what it buys: Claude checks each answer it bought against its own pinned copy of the cited source, and the code opens the claim only if at least one answer is unsupported. |
| [keeper](packages/keeper) | A daemon that runs every epoch step for every vault: commit, close, VRF, sample, disclose, `fileDisputes`, Case files, Kleros period passing, finalize, distribute, release. Writes `data/keeper-status.json`. |
| [ops](packages/ops), [showcase](packages/showcase), [template](packages/template) | Deploy and night-1 scripts; the question pool (verbatim EIP/ERC excerpts), response and Case file formats, IPFS pinning; the Kleros dispute template, data mappings, agreement and juror policy. |
| [ens](packages/ens) | ENS setup, the sync that mirrors each seller's record from the vaults, and the buyer guard (`guardedFetch`) that wraps the stock x402 client. Spec: [docs/spec/ens-layer.md](docs/spec/ens-layer.md). |
| [uniswap](packages/uniswap) | Refunds taken in ETH: the buyer kit that signs a gasless conversion order, the relayer, the v4 pool seed script and the watchdog's ENSIP-31 payment preference. The contract is `contracts/src/uniswap/BellwetherRefundConverter.sol`. Spec: [docs/spec/uniswap-refunds.md](docs/spec/uniswap-refunds.md). |
| [escrow](packages/escrow) | A second, optional payment rail; paying the seller's vault directly stays the default. The buyer's USDC waits in Kleros x402 escrow (Diogo's `kleros-x402` deployment of Coinbase commerce-payments v1.1 `AuthCaptureEscrow`) until the same court has ruled on a sample of the epoch. Each payment is then split by r̂: the refund goes back to the buyer by `void` and the rest goes to the seller by `capture`, so no Bellwether contract ever holds USDC. If Bellwether stops, a buyer can `reclaim` its whole payment from the escrow once the authorization expires (about 41 days at most; tested on forks only). Contracts: `contracts/src/escrow/`. One live run on 5 Dec 2026 (cases 245-247), kept out of the dashboard, the totals and the ENS records on purpose: see [Results](#results), 'Also works with Kleros escrow', and [docs/showcase.md](docs/showcase.md#escrow-rail-a-separate-run-sat-5-dec). Spec: [docs/spec/escrow-rail.md](docs/spec/escrow-rail.md). |
| [web](packages/web) | The dashboard: a static Next.js site that reads the vaults, KlerosCore, the dispute kit, the evidence module and ENS from the browser. Read-only. |
| [ffwd](packages/ffwd) | A separate demo vault ruled by `MockArbitrator` and a Claude juror, so the whole loop runs in minutes. Labelled "FAST-FORWARD (not Kleros)" everywhere; none of the results above come from it. |

How the agents are run, with costs and ordering rules: [packages/README-agents.md](packages/README-agents.md).

## The economics

- **Sampling.** Judging all 150 sales would cost far more than they are worth. A random sample of k sales gives an unbiased estimate of the share the court would rule not as promised across all of them. The sample is drawn by VRF after the epoch closes and after the seller has committed its responses, so the seller cannot cheat only on sales it knows will not be checked. A claim cannot be opened after the sample is known.
- **The interval.** Five cases say little on their own, so every rate is shown with its Wilson 95% interval: 2 of 5 is 0.11-0.77, 4 of 5 is 0.37-0.97, and 0 of 5 is still 0.00-0.44. The ENS record rounds the rate and the upper bound up and the lower bound down.
- **Holdback.** The refund money is the seller's own revenue, held in the vault. With no claim and no audit, it is held until the holdback ends (the window in which a buyer can still claim) and the VRF draw that runs the audit lottery has come back; if no draw arrives within 7 days after the holdback ends, anyone can refund the buyers in full (`expire`). If the epoch goes to court, it is held until the court has ruled and the refunds are paid out, which can be before the holdback would have ended. No separate seller bond is needed, and an open claim freezes the epoch.
- **Deterrence.** Refunds compensate; they only deter if cheating is caught often enough. Cheating does not pay when q · P ≥ c, where c is what the seller saves on each sale it cheats on, P is the price it loses back on such a sale once its epoch is judged, and q is the chance such a sale ends up in a judged epoch. A buyer claim makes q = 1 for that epoch; the audit lottery sets a floor for the rest; the ENS record adds a cost that survives a vault redeploy.
- **The claim bond** is `min(k, n) × arbitrationCost`, one court fee per case in the first draw, spares not counted (5 × 0.00081 = 0.00405 ETH for class C). It pays the court fees for those cases. A ruling of 0 (refused) is replaced by a spare draw; if every case is refused, the whole epoch counts as not as promised (every buyer refunded in full), because the seller controls whether its answers can be judged.
- **Precedent.** Courts have used this method: in Hilao v. Estate of Marcos (9th Cir. 1996), 137 randomly sampled claims decided 9,541 ([opinion](https://humanrts.umn.edu/research/Philippines/Hilao%20v%20Marcos,%20%2095-15779.pdf); notes in [docs/planning/research/mechanism-review.md](docs/planning/research/mechanism-review.md)).

## Honest limits

- **Small k.** Five cases give a wide interval. The estimate is unbiased, not precise; at a 10% cheat rate, five cases find nothing 59% of the time. In production k should grow with the money at stake.
- **Scaled down.** The demo epochs cost more in court fees (five cases at 0.00081 ETH each) than they refund (1.04 USDC in class C). At these fees an epoch needs thousands of sales to pay for its own court.
- **New names start clean.** The record belongs to the name, so a seller cannot reset it by redeploying its vault. Only the operator issues `bellwether.eth` names, and the guard refuses any other name, but v0 has no rule against issuing the same seller a second name, and the guard pays a name with no ruled cases. A minimum-history rule for buyers is future work.
- **Wash buying.** A seller can buy from its own wallets to dilute or recapture refunds. Refunds are capped at what each buyer paid and cover only sales in the epoch; weighting by verified buyers is future work.
- **Testnet AI juror.** Every vote in cases 226-244 was cast by one testnet juror account, [0x2453…d8C6](https://sepolia.arbiscan.io/address/0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6), which held all three seats in each case. It is a generic AI juror that rules on every court-8 case on the Kleros v2 testnet. A mainnet Kleros court for agent commerce would draw its jurors from those who stake PNK in it; nothing here ran on mainnet. r̂ measures what jurors decide, including their mistakes.
- **The court timeout can override a late ruling.** If an epoch's sample is not finalized 30 days after it was drawn (`COURT_TIMEOUT`, a fixed constant), anyone can call `expire()`, which counts the whole epoch as not as promised and refunds every buyer in full. A ruling that arrives later, for example after funded appeals, is stored but changes nothing. This fails safe for buyers, but it can override a Kleros ruling that is still moving. v1: derive the timeout from the court's periods, and never expire an epoch while one of its cases is still in appeal.
- **Ruling 0 has more than one cause.** Kleros returns ruling 0 ("refused to arbitrate") not only when jurors refuse, but also for a tie and when no vote is revealed (in Kleros' `DisputeKitClassic` a round with no revealed vote counts as tied). The vault treats every 0 the same way: the case is replaced by a spare sale (`replaceRefused`); with no spare left, it is dropped from the estimate; if every case ends at 0, the whole epoch counts as not as promised (every buyer refunded in full). This is also a gap for undisclosed sales: the policy tells jurors to rule a sale the seller did not disclose as not as promised, but if the juror refuses that case instead, a spare replaces it the same way, so a cheat the seller withheld can drop out of the estimate (v1: count an undisclosed sale that gets ruling 0 as not as promised; final audit F17).
- **The Case file is written by the operator.** Each case's facts reach the juror in one Case file submitted by the Bellwether operator, built from the seller-signed response. The EvidenceModule is permissionless, so anyone can post a look-alike; the policy tells jurors to use the item whose responseHash matches the case page, but a look-alike can copy that hash, so the policy alone cannot tell them apart. The dashboard shows only the operator's, and `packages/ops/scripts/lookalike.ts` finds look-alikes so the operator can post a notice naming the genuine one. v1: let the court render the case from the disclosed response file through a Kleros SDK data mapping, so no operator text sits between the seller's answer and the juror.
- **Appeals.** Anyone can fund an appeal during a case's appeal period (45 minutes in testnet court 8; funding for the losing ruling must arrive in the first half). The vault acts only on the final ruling that KlerosCore executes through `rule()`, so an appealed case simply finishes later, within the 30-day timeout above. No case in this demo was appealed.
- **Audits are operator-funded.** There is no audit levy in v0. Court fees for epochs sent to court by the audit lottery are paid from ETH the operator tops up into the vault's fee pool; a buyer claim pays its own fees through the claim bond.
- **Centralized operator pieces.** The keeper and the ENS sync are run by the operator. Most vault steps after a sale are permissionless (close after `epochDuration`, VRF, sample, filing, finalize, distribute, release), but VRF is paid from the operator's shared subscription, and audit filings and refused-case replacements from the operator-funded fee pool; if either stops, `expire` refunds buyers in full after `VRF_TIMEOUT` (7 days past the holdback) or `COURT_TIMEOUT` (30 days after the draw). Commit, early close and disclose need the seller's key, and the keeper holds it. The ENS writer is controlled by an operator-held keeper key: it cannot lower a counter (only the writer's owner can, through the recovery function `resetCounters`), but it can lower the rate by raising `decided` (for example Sage 7/15 to 7/700 = 0.01 in one write), so it is trusted to mirror the vaults faithfully; each write cites the Arbitrum tx it mirrors and the dashboard compares the record with the vault. The always-running keeper daemon also loads the writer owner's key, which can change roles and the payee; a stolen keeper machine can therefore scrub a record or move the payee.
- **What the vault owner can do.** Each vault's owner is the operator's deployer key (two-step ownership transfer). It has two powers. `setTemplateId` changes the Kleros dispute template, but only until the first case is filed, and it is now locked on all four vaults (smoke, A, B and the fast-forward vault). `withdrawFees` takes ETH out of the court-fee pool, and only while no epoch is waiting for the court. The owner has no function that moves USDC, so it cannot touch sale money or refunds. The smoke, A and B vaults' fee pools are empty now (checked 6 Dec).
- **Known v0 contract limits.** The disclosed IPFS file is not bound to the response hash on chain (the live policy and template 205 have no rule for a file that does not match; the only check is the operator keeper's own hash check before it writes the Case file); front-run x402 authorizations become vault surplus that nobody can withdraw; the claim bond is not returned. Details: [docs/security/w1-review.md](docs/security/w1-review.md).

## Security reviews

Each build stage had an adversarial review. Confirmed off-chain findings were fixed with a regression test; on-chain findings were fixed in source for the next vault, and the live vaults (deployed before the night-2 review) still run the earlier bytecode, with operational mitigations where possible. The smoke vault and vaults A and B run `BellwetherVault.sol` as of commit [5db3782](https://github.com/weiwei-ooi/bellwether/tree/5db3782/packages/contracts/src) (deployed 19:10 UTC on 3 Dec). `main` differs from it only by the night-2 fix N2-M1 (a separate `Lapsed` event in `expire`). On 6 Dec we rebuilt that commit with `forge build` and checked that its runtime bytecode matches all three vaults on chain byte for byte, apart from immutables and the metadata hash. The fast-forward vault (deployed 23:23 UTC on 3 Dec) runs the same bytecode as vault A apart from immutables. Each review lists what is open.

- [w1-review.md](docs/security/w1-review.md): the vault (sampling, claims, disclosure, equivocation proofs, timeouts). Line coverage of the vault after the first round of fixes: 99.28%, with 100% of functions.
- [w2-review.md](docs/security/w2-review.md): facilitator, seller, keeper and watchdog (duplicate settles, paid-but-not-served sales, spend caps, a watchdog that failed open, nonce grinding of the cheat mode).
- [ens-review.md](docs/security/ens-review.md): the ENS writer and buyer guard (forged subnames, record whitewashing, payee redirection, a guard that failed open on RPC errors).
- [night2-review.md](docs/security/night2-review.md): the whole system after class C (outsider sales, forged Case files, lapsed epochs, labels published before rulings).
- [final-audit.md](docs/security/final-audit.md): the whole system before class D (forced court cases, the shared VRF subscription, stale epochs, keeper and dashboard robustness), with the residual risks for the class D run.
- [uniswap-review.md](docs/security/uniswap-review.md): the refund converter, pool seed and relayer (a free price push that forced every conversion to fall back, a seed at an attacker's price, a forced fallback from inside the caller's own unlock, L1 gas headroom).
- [escrow-review.md](docs/security/escrow-review.md): the escrow rail (the keyless escrow operator, the court-only copy of the vault, the patched x402 package, its facilitator, seller route and keeper). Reviewed on forks, before the one live run on 5 Dec 2026 ([docs/showcase.md, Escrow rail](docs/showcase.md#escrow-rail-a-separate-run-sat-5-dec)).

## How to run it

Requirements: Node 22, pnpm 9, Foundry 1.5.1 (solc 0.8.30) and git. To install them: Node 22 from [nodejs.org](https://nodejs.org) (or `nvm install 22`); then `corepack enable`, after which `pnpm` runs the version pinned in `package.json` (9.15.0), or `npm install -g pnpm@9.15.0`; Foundry with `curl -L https://foundry.paradigm.xyz | bash`, then, in a new terminal, `foundryup --install 1.5.1`; git comes with the Xcode Command Line Tools on a Mac (`xcode-select --install`).

```sh
pnpm install
bash packages/contracts/setup-libs.sh
(cd packages/contracts && FOUNDRY_OFFLINE=false forge build)
(cd packages/contracts && forge test)
pnpm --filter @bellwether/keeper test
```

The full agent run on a fork is for the operator only, because it needs the project's key files and an Anthropic API key:

```sh
E2E_CONCURRENCY=1 E2E_ANVIL_ARGS="--timeout 20000 --retries 15 --fork-retry-backoff 1000" \
  bash packages/keeper/scripts/e2e-agents-fork.sh
```

What each line does: `setup-libs.sh` puts forge-std 1.11.0, OpenZeppelin 5.4.0 and Uniswap v4-core 1.0.2 into `lib/`. The `forge build` line is needed once: it downloads solc 0.8.30 (`foundry.toml` is set to offline) and compiles. `forge test` runs the unit, fuzz and invariant tests (283 passed, 51 fork tests skipped, on 4 Dec). The `pnpm --filter` line runs the keeper's tests; the same command works for `facilitator`, `seller`, `buyers`, `watchdog`, `ens`, `web`, `ffwd`, `uniswap` and `escrow`. The last command runs every agent on a fresh anvil fork of Arbitrum Sepolia.

The watchdog's tests that check answers against the real spec text need local clones of ethereum/ERCs and ethereum/EIPs (about 270 MB) in `/tmp/bellwether-sources` or `BELLWETHER_SOURCES_DIR`; without them those tests are skipped ([TESTING.md](TESTING.md), "Before you start").

The fork run starts anvil against the live deployments (real KlerosCore, template registry, evidence module, USDC and VRF coordinator), runs the facilitator, seller, 12 buyers, the watchdog and the keeper, simulates the court's rulings, and audits the result with `verify-epoch.ts`. It sends nothing to a real network, but it needs the project's key files and an Anthropic API key. The two settings in front of the command make the buyers pay one at a time and make the fork retry when the public endpoint is slow. Without them the run stalled several times on 4 Dec. If nothing new appears for a minute, press Ctrl-C and run it again ([TESTING.md](TESTING.md) step 7). The real-network runbook, with costs per step, is in [packages/README-agents.md](packages/README-agents.md). [TESTING.md](TESTING.md) walks through all of this step by step.

## Partner technology

- **Kleros v2** (Arbitrum Sepolia testnet, court 8): the vault implements `IArbitrableV2` and creates one dispute per sampled sale; a registered dispute template with data mappings renders each case from `getCaseData`; one Case file per dispute goes through the EvidenceModule; the keeper passes periods and executes rulings on KlerosCore.
- **ENS** (Sepolia ENSv2): `bellwether.eth` with one subname per seller, one PermissionedResolver per seller, and a writer contract holding key-scoped Enhanced Access Control roles for the `eth.bellwether.*` text records (ENSIP-5 keys) and the vault as the ENSIP-11 address on Arbitrum Sepolia. The operator, which administers each resolver, set the ENSIP-31 payment preference directly, and the seller's own key set its ENSIP-26 agent records (`agent-context`, `agent-endpoint[x402]`). The seller holds no registry roles on its own name. A guarded buyer (`guardedFetch`) resolves through the Universal Resolver before paying; the demo's buyer agents are stock x402 clients that do not. The ENSIP-26 endpoint record names `http://127.0.0.1:4021/answer`: the seller runs on the operator's machine, so it is a placeholder, not a public endpoint.
- **x402**: the stock `exact` scheme with USDC (EIP-3009), `@x402/fetch`, `@x402/express`, `@x402/core` and `@x402/evm` 2.33.0. Only the facilitator's settle is custom, so any stock x402 buyer works with a Bellwether seller.
- **Chainlink VRF v2.5** (native payment) draws the sample; each vault is its own consumer.
- **Uniswap v4** (Arbitrum Sepolia): a contract that drives the PoolManager directly (`unlock`, `swap`, `sync`, `settle`, `take`) lets a refunded buyer take its refund in ETH; our own hookless pool, created with `PoolManager.initialize` and seeded through the PositionManager and Permit2; the v4 Quoter prices each order and StateView feeds the dashboard. Details below.

## ENS

Each seller's court record lives on its ENS name (`sage.bellwether.eth`, Sepolia ENSv2), and a guarded buyer reads it before paying. Spec: [docs/spec/ens-layer.md](docs/spec/ens-layer.md); security review: [docs/security/ens-review.md](docs/security/ens-review.md); developer feedback for ENS: [docs/submission.md](docs/submission.md#partner-prize-ens) ("Feedback for ENS").

**Where to look in the code:**

| What | Where |
|---|---|
| The writer: key-scoped EAC roles on each seller's PermissionedResolver, the vault pinned per name, counters the keeper can only raise (the owner can reset them with the recovery function `resetCounters`), the rate computed on chain | [`BellwetherENSWriter.writeRecord`, L245-L283](packages/contracts/src/ens/BellwetherENSWriter.sol#L245-L283) |
| The buyer guard: resolves through the Universal Resolver, refuses a name not served by the resolver `bellwether.eth` registers, a payee mismatch or a harm rate over the limit, and fails closed if ENS cannot be read | [`guardedFetch`, L279-L319](packages/ens/src/guard.ts#L279-L319), [`resolveSeller`](packages/ens/src/guard.ts#L81-L144), [`checkHarmRate`](packages/ens/src/guard.ts#L206) |
| The record (harm rate, Wilson 95% interval, cases, refunds) computed from the vaults | [`computeRecord`](packages/ens/src/record.ts#L206-L288), [`toTextRecords`](packages/ens/src/record.ts#L360) |
| The sync that mirrors each vault to its name and cites the Arbitrum transaction it mirrors | [`packages/ens/scripts/sync.ts`](packages/ens/scripts/sync.ts) |
| DNS-encoded resolver keys and the batched key-scoped grants | [`dnsEncode`](packages/ens/src/setup-lib.ts#L85), [`packages/ens/scripts/setup.ts`](packages/ens/scripts/setup.ts) |
| Read-only proof on Sepolia that the seller and outsiders cannot write the record | [`packages/ens/scripts/prove-acl.ts`](packages/ens/scripts/prove-acl.ts) |

Live: [sage.bellwether.eth on the dashboard](https://weiwei-ooi.github.io/bellwether/seller/sage.bellwether.eth/) (read through the Universal Resolver in the browser) and [in the ENS app](https://sepolia.app.ens.domains/sage.bellwether.eth).

A buyer agent has a name too: `watchdog.bellwether.eth` carries an ENSIP-31 `payment-preference` of ETH, then USDC (both on Arbitrum Sepolia), and the refund signer read it to convert the watchdog's 5 class C refunds to ETH through Uniswap v4 ([the record on the dashboard](https://weiwei-ooi.github.io/bellwether/seller/watchdog.bellwether.eth/), [records tx](https://sepolia.etherscan.io/tx/0x2497239f6abd1a5b0234f9579feb56f3f33c9c3992f3e5ec1a123a951050f575), [docs/uniswap-demo.md](docs/uniswap-demo.md#ens-watchdogbellwethereth-sepolia-deployer)).

## Uniswap

A refund always lands in the buyer's wallet as USDC first. A buyer that wants ETH (the asset its gas and its next claim bond are paid in) signs one gasless EIP-3009 `ReceiveWithAuthorization` for exactly its refund; a relayer submits it; `BellwetherRefundConverter` swaps that refund through our hookless Uniswap v4 USDC/WETH9 pool (fee 100, tick spacing 1, pool id `0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754`) and pays the buyer native ETH. The vaults are unchanged and never call the converter, so no pool problem can block a refund: if the swap fails for any reason, the USDC goes back to the buyer in the same transaction. Conversion is a second step after the refund, not a swap inside `distribute`. Spec: [docs/spec/uniswap-refunds.md](docs/spec/uniswap-refunds.md); security review: [docs/security/uniswap-review.md](docs/security/uniswap-review.md); developer feedback: [FEEDBACK.md](FEEDBACK.md).

**Where to look in the code** ([`BellwetherRefundConverter.sol`](packages/contracts/src/uniswap/BellwetherRefundConverter.sol), Solidity 0.8.30, v4-core 1.0.2 types, no owner):

| What | Lines |
|---|---|
| The swap path, v4 flash accounting: `PoolManager.swap` exact in, `PartialFill` / `Slippage` checks, then `sync`, USDC transfer, `settle`, `take` | [`unlockCallback`, L255-L286](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L255-L286), entered through `poolManager.unlock` in [`swapExactIn`, L249-L253](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L249-L253) |
| The swap's price limit, taken from the buyer's signed `minOut` | [`priceLimit`, L227-L247](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L227-L247) |
| Pull exactly the refund, try the swap, pay ETH (or WETH if the buyer rejects ETH) | [`convert`, L160-L195](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L160-L195) |
| The fallback: the swap's revert is caught, the USDC goes back to the buyer, `ConversionFellBack(reason)` | [`convert` catch, L196-L204](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L196-L204) |
| The order hash: `keccak256(abi.encode(chainid, converter, order))` is the EIP-3009 nonce, so the signature commits to the vault, sale, asset, `minOut` and validity window | [`orderNonce`, L130-L133](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L130-L133); the same hash off chain in [`packages/uniswap/src/order.ts` L28-L36](packages/uniswap/src/order.ts#L28-L36) |
| The amount is recomputed from the vault's own state (`amount × liable / decided`) | [`refundOf`, L135-L152](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L135-L152) |
| Per-order isolation in a batch | [`convertBatch`, L207-L223](packages/contracts/src/uniswap/BellwetherRefundConverter.sol#L207-L223) |
| `distribute` stays pure USDC (why: spec §2.1) | [`BellwetherVault.sol` L785-L817](packages/contracts/src/BellwetherVault.sol#L785-L817) |
| Pool creation and seed: `PoolManager.initialize` at the Chainlink price, then `modifyLiquidities(MINT_POSITION, SETTLE_PAIR)`, WETH only | [`packages/uniswap/scripts/pool.ts`](packages/uniswap/scripts/pool.ts) |
| Pricing each order with the v4 Quoter, refusing more than 5% worse than Chainlink | [`packages/uniswap/src/signer.ts`](packages/uniswap/src/signer.ts) |
| Tests: unit (mock PoolManager), fork against the real v4 contracts, review regressions | [`packages/contracts/test/uniswap/`](packages/contracts/test/uniswap) |

**Live on Arbitrum Sepolia (4 Dec 2026).** Class C's refunds (vault A epoch 1, cases 235-239) had been paid in USDC; 10 of them were then converted to ETH (5 of the demo's buyer wallets and the watchdog's 5, the watchdog's preference read from the ENSIP-31 `payment-preference` record on `watchdog.bellwether.eth`), and 1 order was sent with an unreachable `minOut` to show the fallback. Each converted 0.016 USDC refund became about 0.00001 ETH (the watchdog's five came to about 0.00005 ETH), and the buyers paid no gas for it: the relayer did. Effective prices were 11.4 to 55.7 bps worse than Chainlink ETH/USD at the same block (each 0.016 USDC swap moves this thin pool about 5 bps). Full write-up with balances and costs: [docs/uniswap-demo.md](docs/uniswap-demo.md).

| Step | Tx |
|---|---|
| Converter deploy | [0xccfbde0e…a538c](https://sepolia.arbiscan.io/tx/0xccfbde0e0023d008f5cacf69edd80ad6dafe451e529b79f5c29ea0b1bbfa538c) |
| `PoolManager.initialize` at Chainlink 1,597.90 | [0x80887081…ed3b5a](https://sepolia.arbiscan.io/tx/0x80887081f7429584f9e384a26e4d6834790c2b6ebc15d3013b35bc9978ed3b5a) |
| Seed: `modifyLiquidities`, 0.001 WETH, 0 USDC, LP NFT 855 | [0x64f1fa20…4fb90](https://sepolia.arbiscan.io/tx/0x64f1fa20c898171194690c99d94f073173ff0aacf736c0d53b511e9b86f4fb90) |
| One-order live rehearsal (buyer wallet 3000) | [0x3db69b82…e12c8](https://sepolia.arbiscan.io/tx/0x3db69b82b9ea05e5161ad42cfa6a18e7b636d2b989d672f4bda22006de4e12c8) |
| `convertBatch`: 9 refunds converted | [0x54e4b505…162bcc](https://sepolia.arbiscan.io/tx/0x54e4b50550abd0ec426354197e09537ecd523f5e8171b5d540f88f4f68162bcc) |
| Fallback: `ConversionFellBack`, reason `PriceLimitAlreadyExceeded`, the buyer keeps 0.016 USDC | [0xae330cee…a8298](https://sepolia.arbiscan.io/tx/0xae330ceebb0a6ff87e2128962d05696eacb8b2e0f8cf2ab119c45ff59a8a8298) |
| ENS (Sepolia): `watchdog.bellwether.eth` records incl. the ENSIP-31 preference | [0x2497239f…f575](https://sepolia.etherscan.io/tx/0x2497239f6abd1a5b0234f9579feb56f3f33c9c3992f3e5ec1a123a951050f575) |

On the dashboard, the [class C epoch page](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/) marks every converted refund with a diamond and lists each conversion with its effective price against Chainlink; [/me](https://weiwei-ooi.github.io/bellwether/me/?address=0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95) shows a buyer's conversions; [/mechanism](https://weiwei-ooi.github.io/bellwether/mechanism/#uniswap) reads the pool's live price and liquidity from StateView. All of it is read from the chain in the browser, except the Chainlink price at each conversion's block, which is baked in at build time.

Known limits: conversion is opt-in and happens after the refund; at demo scale the gas a conversion costs the relayer is a large share of the ETH it delivers (about 70% for one order on its own, about 36% each when nine orders shared one transaction; see docs/uniswap-demo.md), and the production fix, one aggregated swap per epoch, is not built; nobody arbitrages a testnet pool, so its price is whatever we seeded, and we show it next to Chainlink; the converting buyers are operator-held wallets whose orders were signed by a script.

## Credits

- **Fortunato and Federico** floated the class-action idea inside Kleros. Fortunato also runs the testnet AI juror that ruled every case here.
- **Manmeet Brar** suggested making the ENS reputation layer a core part of the project, and the positioning "objective work gets checked by code; subjective work needs a court".
- **Diogo** built [kleros-x402](https://github.com/kleros/kleros-x402), whose interfaces, dispute template shape and facilitator layout Bellwether reuses.
- Open-source code reused, with commits and licences: [docs/CREDITS.md](docs/CREDITS.md). In short: Kleros v2 interfaces and SDK template code, kleros-x402 and kleros-disputant-cli (MIT); Chainlink VRF client files (MIT); OpenZeppelin Contracts 5.4 and merkle-tree; verbatim EIP/ERC excerpts (CC0).

## Disclosure

Conflict of interest: I (Wei Wei) work at Kleros as its Event Manager. Outside that role I take part in hackathons and build small contracts and projects with AI coding tools; Bellwether is one of them, built for this event.

## How it was built

Bellwether is Wei Wei's project, and Wei Wei led it as its product owner: they set the direction, made the product and design calls, arranged the funds for and approved the real-network runs, ran the partner coordination, tested it as a user, and present it. Claude Code (Anthropic's coding agent) wrote the code, the tests, the security reviews and the docs under that direction. Dated entries are in [docs/planning/decisions-log.md](docs/planning/decisions-log.md).

**Product direction**

- **Set the bar for the idea.** Rejected the first shortlist as too neutral, asked for about 100 ideas scored on usability, scalability, visibility, usefulness and security, and pushed past ideas Kleros already ships (x402 escrow, Verified Agents, agentkit). Chose Bellwether from the round-3 shortlist (1 Dec).
- **Made ENS a core part of the design**, not a prize add-on, with Manmeet Brar's input, and adopted the "objective work is checked by code, subjective work needs a court" positioning (2 Dec).
- **Chose the track and the partner prizes**: From Scratch, ENS and Uniswap; Hedera was skipped (2 Dec).
- **Chose the Uniswap pitch**: the refund is taken in ETH after payout through a separate converter, leaving the court vaults unchanged, over swapping inside the payout or dropping the prize (4 Dec).
- **Set the scope of the escrow rail**: built as the planned second rail with Diogo's kleros-x402, then kept as a small extra so direct x402 payment stays the headline (4 Dec).

**Design calls**

- **Approved the seller's cheat design and the demo audit probability**: the cheat is a real citation to the wrong section, with the cited excerpt pinned so the AI juror can judge without browsing, and showcase audits use a disclosed audit probability of p = 1 (2 Dec).
- **Chose the payment rail**: the hybrid design, with the stock x402 `exact` scheme first (2 Dec).
- **Changed the Sat 5 Dec live class (class D)** to mix two kinds of cheating (a wrong section, and a false statement about the cited section), so the court would face both kinds (4 Dec).

**Running it on real networks**

- **Created the public repository and turned on the GitHub Pages dashboard** (3 Dec).
- **Arranged the testnet funds** (faucets, and approving the bridges to Arbitrum Sepolia) and provided the Anthropic account for the demo agents' API key.
- **Coordinated the testnet AI juror's availability with its operator, Fortunato** (2 Dec). That coordination covered funds and uptime only; the operator was not given the labels.
- **Approved every live run and on-chain change**, including class D and the escrow run, and the ENS record updates (5 Dec).

**Testing it as a user**

- **Tested the system by hand**: checked the case pages and the ENS records in the ENS app, and walked through the dashboard as a first-time visitor (4 and 5 Dec), then ran through the whole flow again on their own before recording (6 Dec). Where the walkthrough lost them, that became a defect: it started repeated rounds of newcomer-clarity reviews and fixes on the dashboard.
- **Required repeated security and stability audits** before every live run, and the review rounds that followed (4 and 5 Dec).
- **Required that anyone who opens the repo can use it**: asked for a fresh-clone check of the install, the tests and the build, and for leftover drafts to be taken out of the public repo (6 Dec).

**Presenting and submitting**

- **Recorded the demo video in their own voice** (3:58, no AI voice). They rehearsed it, asked for the script to be cut down until someone with no crypto background could follow it, and asked for the lemonade-stand analogy (6 Dec).
- **Shaped the ETHGlobal submission**: had every answer rewritten until it sounded like them, checked the numbers, chose the partner prizes it applies for, and answered the questions about the project's future themselves (6 Dec).
- **Presents at live judging** if Bellwether is picked as a finalist.

Planning written before kickoff (text only, no code) is in [docs/planning/](docs/planning/), as the event rules require; it has not been edited since kickoff except for the decisions log. The build specs written during the event are in [docs/spec/](docs/spec/), and the prompts Claude Code ran (its workflow scripts, in order, with the commits each produced) and the pre-kickoff ideation brief are in [docs/prompts/](docs/prompts/).
