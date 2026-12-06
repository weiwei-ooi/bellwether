# Testing Bellwether yourself

This is a walkthrough for checking Bellwether end to end without knowing the code. Do the steps in order: steps 1 and 2 need only a browser; step 3 starts in the browser and then uses a terminal, like the steps after it. Each step says what to run, what you should see, how long it takes, and what it proves.

Steps 1 to 5 only read from the chain, step 6 runs unit tests locally, and step 7 runs on a private copy of the chain. None of steps 1 to 7 spends testnet funds or sends a transaction to a real network. Step 8 does, and is optional.

The expected outputs below were checked on 3 to 5 Dec 2026; the values that class D (vault A epoch 3, Saturday 5 Dec) changed were checked again on 5 Dec, after its cases were ruled and its refunds paid. Closing an epoch automatically opens the next one, so each vault's pages also list a newer epoch with 0 sales, marked Open: vault A epoch 4, vault B epoch 1 and the smoke vault's epoch 1. Nobody has bought in them, and this walkthrough does not describe them. That is why the home page's "Nothing is pending on the Kleros vaults right now" line ends with "3 epochs are open with no sales yet." Vault A's epoch 2 was closed with no sales before class D (the site says "Closed with no sales"). Totals can only grow. The harm rate can go up or down.

**Names used below.** A class is everyone who bought from one seller in one epoch (one batch of sales). This file and the README name the classes by letter: class A = vault A, epoch 0; class B = vault B, epoch 0; class C = vault A, epoch 1; class D = vault A, epoch 3 (the live run on Sat 5 Dec). The letters are not vault letters. The dashboard does not show them: it shows only vault and epoch.

## Before you start (terminal steps only)

On your own computer: install Node 22, pnpm 9, Foundry 1.5.1 and git (Node 22 from [nodejs.org](https://nodejs.org); then `corepack enable`, after which `pnpm` runs the pinned 9.15.0; Foundry with `curl -L https://foundry.paradigm.xyz | bash` and then, in a new terminal, `foundryup --install 1.5.1`; on a Mac, git comes with `xcode-select --install`; more in [README, How to run it](README.md#how-to-run-it)), download the code and move into its folder with `git clone https://github.com/weiwei-ooi/bellwether && cd bellwether`, then run `pnpm install`, `bash packages/contracts/setup-libs.sh` and, once, `(cd packages/contracts && FOUNDRY_OFFLINE=false forge build)` from that folder. The last one needs an internet connection: it downloads the Solidity 0.8.30 compiler and compiles the contracts (a few minutes). The project's Foundry settings say not to download anything, so without this step `forge test` stops with "can't install missing solc 0.8.30 in offline mode". Step 5 needs the seller's and buyers' local records and the project's key files (it reads the watchdog's and the operator's addresses from them; it sends nothing), and steps 7 and 8 need the key files too. These exist only on the operator's machine, so on your own computer do steps 1 to 4, step 6 and the "Uniswap in 5 minutes" section.

Optional, for step 6 only: the watchdog's tests that check answers against the real spec text read local clones of ethereum/ERCs and ethereum/EIPs (about 270 MB). To run them, clone both with `git clone https://github.com/ethereum/ERCs /tmp/bellwether-sources/ERCs && git clone https://github.com/ethereum/EIPs /tmp/bellwether-sources/EIPs` (or clone them elsewhere and set `BELLWETHER_SOURCES_DIR` to that folder). The tests read the pinned commits `d2a890e9` (ERCs) and `edba685d` (EIPs), which a fresh clone holds. Without the clones those tests are skipped and the rest pass. The watchdog agent itself also needs them, which only matters for step 7.

Run every command below from the repo folder, in the same terminal. Some commands first move into one part of the project (a package folder, such as `packages/keeper`). Those are wrapped in round brackets `( ... )`, so your terminal is back in the repo folder when they finish and the next step works.

## 1. The dashboard

**Open:** https://weiwei-ooi.github.io/bellwether/. If it does not load, run it locally with `pnpm --filter @bellwether/web dev` and open http://localhost:3100.

**Time:** about 10 minutes.

Most numbers on the site are read from the chain by your browser when the page loads. The exceptions are listed in the footer of every page. Some notes were written by hand from our 3 to 5 Dec runs: the step-by-step story, examples and limits on How it works, how each demo seller was set to cheat, and our answer key's cheat totals on ruled epochs and its check of the watchdog's verdicts. A few files are copied in at build time: the planted honest/cheat labels of ruled cases (`ground-truth.json`), the watchdog's notes, the fast-forward juror's reasoning and the Chainlink price at each past Uniswap conversion. Case numbers, transaction ids and ENS names link to their source on Kleros, Arbiscan or the ENS app and open in a new tab; click a few.

**Home page.** Check:
- The live counters: 273 wallets refunded (272 never complained), 2.56 USDC refunded, 19 cases ruled, 343 sales covered by a ruling.
- One card per epoch, refunded epochs first. The wide card is vault A epoch 1: "80% back to all 61 buyers", 4 of 5 judged not as promised, 65 sales. Then two smaller cards side by side: vault A epoch 0 (150 sales, 5 sampled, not as promised 2/5, "Every buyer refunded 40%") and vault A epoch 3, class D (65 sales, 5 sampled, not as promised 1/5, "Every buyer refunded 20%", sent to court by the watchdog agent's claim). Then vault B epoch 0 across the full width (60 sales, not as promised 0/3, "All sampled sales as promised: no refunds"). Below the cards, a one-line link for the smoke test (3 sales, 1/1, every buyer refunded 100%).
- At the bottom, a separate section "Fast-forward (not Kleros)". It is a demo vault ruled by a Claude bot on a mock court, so the whole loop can be watched in minutes. It is not a Kleros result, and none of the numbers above or on the ENS records include it.

**The main epoch page (vault A epoch 1, the run we call class C).** On the home page click "Open Sage Research API, epoch 1 →" on the wide card (or "Open this epoch →" in the banner at the top). This is the main screen. Check:
- The headline: "Every buyer was refunded 80% of what they paid." and "60 of 61 never complained."
- The dot grid: 65 dots, one per sale. The 5 squares are the sales Kleros judged. Press "Replay: court, then refund" to watch the rulings appear on the squares and the refund spread to every dot.
- The case chips #235 to #239: four "Not as promised", one "As promised". Clicking a chip opens that sale's side panel; the "Kleros case #235" link at the top of the panel (or the number in the "Kleros case" column of the sample table) opens the real Kleros case in a new tab.
- The harm rate: 0.80, with the 95% interval 0.37-0.97 drawn as a shaded band.
- The refund box: 0.016 USDC back per 0.02 sale, to 61 wallets, 1.04 USDC in total, paid in two transactions (links to Arbiscan).
- The sample table: "The testnet AI juror agreed with the planted label 5/5", with the note that one AI juror account held all 3 seats, rules on every court-8 testnet case, and the labels were not in the case files it ruled on. The planted label is whether the seller cheated on that sale. Class C's labels were published only after the rulings. The agreement shows the pipeline ran end to end, not how accurate a court is.
- Click "Open" on the first row (sale 61, case #235). A side panel shows the question, the seller's answer, the excerpt it cited (it cites the ERC-20 "transfer" section to answer a question about `decimals()`), and the juror's reasoning: "The answer is not supported by its pinned excerpt, which discusses token transfers rather than decimals()."
- The timeline at the bottom: sales, close, claim, random draw, sample, disclosure, cases opened, ruled, refunds, released, then "Converted (Uniswap v4)" for the refunds later taken in ETH, each with a transaction link. The claim was at 21:30 UTC and the refunds at 22:54 UTC.

**The other epochs.** Go back to the home page and open the other cards: vault A epoch 0 ("Every buyer was refunded 40% of what they paid.", 149 of 150 never complained, 2 of 5 judged not as promised), vault A epoch 3, class D ("Every buyer was refunded 20% of what they paid.", 60 of 61 never complained, 1 of 5 judged not as promised, cases #240 to #244; the testnet AI juror agreed with the planted label 5/5), vault B epoch 0 ("The court found every sampled sale as promised. No refunds.", sent to court by the audit, which this vault was set to run on every epoch) and the smoke test (1 of 1 not as promised, every buyer refunded 100%).

**Seller page.** Click "Sellers" in the top menu. It opens sage.bellwether.eth (the tabs at the top switch between sellers). Check:
- The record read live from ENS: harm rate 0.47, interval 0.24-0.70, 15 cases in 3 ruled epochs, 2.50 USDC refunded, 280 sales, last case #244.
- The line "The vault (Sage Research API) says 7/15 = 0.47 right now: the ENS record matches (rate, interval, epochs and sales)." The page recomputes the rate from the vault and compares.
- "What a buyer agent sees": at max harm rate 0.20 it says "Refuses to pay" and why (the harm rate is above the limit). Drag the slider to 0.70 and it changes to "Pays".
- Switch to atlas.bellwether.eth: 0.00, interval 0.00-0.57, 3 cases. Its guard says "Pays" at 0.20.

**Buyer lookup.** Click "Buyer lookup" and paste `0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95` (the watchdog). Expected: "You got back 0.108 test USDC of the 0.22 you paid for the refunded sales (49%), from 3 epochs." and "You opened the claim in 3 of them.", then one line per refunded sale (11 purchases, 11 refunds; 5 of them later taken in ETH). Typing `watchdog.bellwether.eth` instead of the address finds the same wallet. Then click the "a buyer who never complained" example to see a refund for a buyer who did nothing.

**How it works.** The mechanism page: the worked example, the interval table for k = 5, holdback, deterrence, honest limits and credits.

**What it proves:** the refunds, rulings and ENS records are real, on chain, and consistent with each other, and the dashboard reads them from the chain itself, not from numbers typed in.

## 2. A Kleros case, its Case file and the juror's reasoning

**Open:** https://v2-testnet.kleros.builders/#/cases/235/overview

**Time:** about 5 minutes. The Kleros site can take 10-30 seconds to load a case ("Checking up on subgraphs").

Check:
- **Overview tab:** the title "Bellwether sample: was this AI research answer as promised?", the question "Is the answer's claim supported by the pinned excerpt of the source it cites (see the Case file evidence)?", the two answers (Not as promised (refund) / As promised) and a link to the policy document. The case is in its last period, "Executed", and the decision is "Not as promised (refund)".
- **Evidence tab:** the item "Case file: sale 61 of 65", submitted by `0x4f24…ADb9` (the Bellwether operator). It contains the seller's promise, the question, the answer word for word, the citation, the verbatim source excerpt and the signed response hash, with a link to the signed response on IPFS. Its transaction: [0xa1bb…1723](https://sepolia.arbiscan.io/tx/0xa1bb4887125fa9aefd34b1d3d09f313e28b9971b55ef8f4c4979397997dc1723).
- **Voting tab:** the voting history. One juror, `0x2453…d8C6`, holds all 3 votes and chose "Not as promised (refund)", with a written justification. This juror is the AI juror that runs on the Kleros testnet.

Repeat with case [239](https://v2-testnet.kleros.builders/#/cases/239/overview), the honest answer in the same class, which was ruled "As promised".

If the Kleros site does not load, the same facts are available two other ways. The dashboard's side panel (step 1) shows the Case file content and the juror's justification, read from the chain. Or, in a terminal, this renders the case exactly as the Kleros site builds it from the dispute template (read-only, about 5 seconds):

```sh
(cd packages/ops && BELLWETHER_LIVE=1 npx tsx scripts/check-case.ts --network arbitrumSepolia --dispute 235)
```

Expected: a JSON block whose `title` is "Bellwether sample: was this AI research answer as promised?" and whose `description` contains `seller **Sage Research API** (sale 61 of 65, sample slot 1 of 5, epoch 1)` (the two asterisks on each side are Markdown bold marks, so the court page shows the seller name in bold). `BELLWETHER_LIVE=1` is only the scripts' guard for touching a real network; this script sends nothing.

**What it proves:** each sampled sale became a real Kleros court-8 case with a self-contained Case file, and the juror ruled from it.

## 3. The seller's record on ENS

**Time:** about 3 minutes.

**In the ENS app:** open https://sepolia.app.ens.domains/sage.bellwether.eth and look at the text records. Expected: `eth.bellwether.harm-rate` = 0.47, `eth.bellwether.harm-rate.ci95` = 0.24-0.70, `eth.bellwether.cases` = 15, `eth.bellwether.refunded-usdc` = 2.50, `eth.bellwether.source` = a link to the Arbitrum transaction this record mirrors. The name lives on ENSv2 on Sepolia; the app shows these records (checked 5 Dec). The commands below read the same values from a terminal.

**With one command (cast):**

```sh
cast abi-decode "f()(string)" $(cast call 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe "resolve(bytes,bytes)(bytes,address)" 0x04736167650a62656c6c7765746865720365746800 $(cast calldata "text(bytes32,string)" $(cast namehash sage.bellwether.eth) eth.bellwether.harm-rate) --rpc-url https://ethereum-sepolia-rpc.publicnode.com | head -1)
```

Expected: `"0.47"`. This asks the ENS Universal Resolver on Sepolia for the text record; the long hex is the name `sage.bellwether.eth` in DNS wire format.

**With one command (viem):**

```sh
(cd packages/ens && node --input-type=module -e "import {createPublicClient,http} from 'viem'; import {sepolia} from 'viem/chains'; const c=createPublicClient({chain:sepolia,transport:http('https://ethereum-sepolia-rpc.publicnode.com')}); console.log(await c.getEnsText({name:'sage.bellwether.eth',key:'eth.bellwether.harm-rate'}))")
```

Expected: `0.47`.

**The whole record:** `pnpm --filter @bellwether/ens lookup sage.bellwether.eth` (about 2 seconds) prints every Bellwether record, the payee (the vault A address) and the agent description. Try `atlas.bellwether.eth` too: 0.00, 0.00-0.57, 3 cases.

**Who can write it:** `pnpm --filter @bellwether/ens prove:acl` (about 5 seconds, read-only: eth_call from public addresses, no key file) simulates on real Sepolia the seller and the keeper EOA writing `eth.bellwether.harm-rate` (both revert `EACUnauthorizedAccountRoles`) and the keeper lowering the case count through the writer (reverts `CounterDecreased`), and reads `hasRoles`. Expected: `all 17 checks passed`. See packages/ens/README.md.

**What it proves:** the court's result is stored on the seller's ENS name, where any agent can read it with standard ENS tools.

## 4. The buyer guard refuses Sage and pays Atlas

```sh
pnpm --filter @bellwether/ens guard:rehearse --network sepolia
```

**Time:** about 5 seconds.

**Is it read-only?** Yes. It reads the two names from real Sepolia ENS and starts a fake x402 seller on your own machine (127.0.0.1, a random port). The buyer is a throwaway key created in memory; it signs a payment authorization for the fake seller, which is never settled anywhere. No key file is used and no transaction is sent.

**Expected output** (the last lines):

```
OK   sage.bellwether.eth (honest 402): REFUSED [harm-rate] refused sage.bellwether.eth: court-measured harm rate 0.47 (95% CI 0.24-0.70, 15 cases) > max 0.2; seller saw 0 request(s); signatures 0
OK   atlas.bellwether.eth (honest 402): PAID: HTTP 200 {"answer":"EIP-1559 excerpt"}; seller saw 2 request(s); signed payTo 0x505Dd72a254C5bD2d3375c558284b77B609b4734 amount 20000
OK   atlas.bellwether.eth (402 with spoofed payTo): REFUSED [pay-to] refused atlas.bellwether.eth: payTo 0x000000000000000000000000000000000000dEaD != ENS address record 0x505Dd72a254C5bD2d3375c558284b77B609b4734; seller saw 1 request(s); signatures 0
guard rehearsal: all outcomes as expected
```

Optional flags: `--max-harm-rate 0.7` raises the buyer's limit above Sage's 0.47, so the guard lets the payment to Sage through. The script expects Sage to be refused, so with this flag it prints FAIL on the Sage line, then "guard rehearsal: UNEXPECTED OUTCOME", and pnpm adds an `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL ... Exit status 1` line. This is the expected result of the flag, not a crash. `--min-cases N` changes how many ruled cases are needed before the rule applies.

**What it proves:** a buyer agent using the stock x402 client, wrapped by the guard, refuses to pay a seller whose court-measured harm rate is too high before sending anything, pays a clean seller, and refuses a seller that asks to be paid at an address other than the one on its ENS name.

## 5. Audit class C (vault A, epoch 1) from the chain

```sh
(cd packages/keeper && BELLWETHER_LIVE=1 npx tsx scripts/verify-epoch.ts --network arbitrumSepolia --class A --epoch 1 --receipts-dir ../buyers/data/receipts,../watchdog/data/receipts --from-block 334793341)
```

In this command `--class A` means vault A (the scripts' name for the flag), and `--epoch 1` picks the epoch, so it checks class C.

**Time:** a few seconds. Read-only: it sends nothing (the comment at the top of `packages/keeper/scripts/verify-epoch.ts` says so). It needs the operator's machine, because it compares the chain with the seller's local records and the buyers' saved receipts, and it reads the watchdog's and the operator's addresses from the project's key files.

**Expected:** "Settled, 65 sales, revenue 1.300000 USDC", the claimant is the watchdog, five disputes 235-239, each with "one Case file from the deployer" (the deployer is the Bellwether operator's account, `0x4f24…ADb9`) and rulings 1, 1, 1, 1, 2, "harm rate 4/5, refund per sale 0.016000 USDC, paidOut 1.040000 USDC", one refund per sale, all pushed, and the seller remainder released.

The lines "every on-chain sale is in the seller store (65/65)" and "every sale has a buyer-held verified receipt with the store's responseHash (65/65)" should read PASS, and the last line reads "all checks passed". For two sales (sale 19 and sale 26), the seller's lookup of the sale number right after payment failed, so their records have no epoch number. The script finds each record by its buyer and payment nonce, as the keeper does, so it still matches both.

**What it proves:** the sales, the claim, the Case files, the rulings and every refund line up on chain, checked independently of the keeper that did the work.

## 6. Unit tests

**Contracts** (Foundry):

```sh
(cd packages/contracts && forge test)
```

Time: about 20 seconds once compiled; the first run compiles with the IR optimizer and takes a few minutes. Expected last line (4 Dec, final audit): "Ran 23 test suites ...: 283 tests passed, 0 failed, 51 skipped (334 total tests)". The 51 skipped are fork tests that run only with `FORK_RPC_URL`. Without the escrow rail (the optional second payment rail, see [packages/escrow/README.md](packages/escrow/README.md)), run with `--no-match-path 'test/escrow/*'`: 13 suites, 165 passed, 39 skipped. These include fuzz tests (1,000 runs each) and invariant tests (256 runs, depth 64) for the rules in [docs/spec/vault-v0.md](docs/spec/vault-v0.md) §8, such as "refunds never exceed revenue" and "each sale is paid at most once".

**TypeScript packages** (vitest), from the repo root, about 2 seconds each:

| Command | Expected |
|---|---|
| `pnpm --filter @bellwether/facilitator test` | 13 passed |
| `pnpm --filter @bellwether/seller test` | 30 passed, 1 skipped (needs a fork) |
| `pnpm --filter @bellwether/buyers test` | 13 passed, 1 skipped (needs a fork) |
| `pnpm --filter @bellwether/watchdog test` | 23 passed, 1 skipped (calls the live model) with the source clones from "Before you start"; 9 passed, 15 skipped without them |
| `pnpm --filter @bellwether/keeper test` | 96 passed |
| `pnpm --filter @bellwether/ens test` | 63 passed |
| `pnpm --filter @bellwether/web test` | 228 passed |
| `pnpm --filter @bellwether/ffwd test` | 25 passed |
| `pnpm --filter @bellwether/uniswap test` | 41 passed |
| `pnpm --filter @bellwether/escrow test` | 96 passed, 5 skipped (need a fork and `ESCROW_FORK_TESTS=1`). If you run it before the contract tests above, you get 94 passed, 7 skipped: two extra checks compare against the compiled contracts and are skipped until `forge test` has built them. |

Counts checked on 4 and 5 Dec 2026. The security audit ([docs/security/final-audit.md](docs/security/final-audit.md)) was run earlier, before some tests were added, so a few of its counts are lower. A higher count with 0 failed is fine.

**What it proves:** the contract rules and each agent's safety checks (for example, the facilitator refusing unknown vaults, the guard failing closed when ENS cannot be read) hold in isolation.

## 7. The full system on a private copy of the chain

```sh
E2E_CONCURRENCY=1 E2E_ANVIL_ARGS="--timeout 20000 --retries 15 --fork-retry-backoff 1000" \
  bash packages/keeper/scripts/e2e-agents-fork.sh
```

The two settings make the buyers pay one at a time, and make the private copy of the chain wait and retry when the public Arbitrum Sepolia endpoint is slow. With the default settings (6 buyers at a time, no retries) the run stalled twice on 4 Dec; with these settings it passed 3 of 3.

**Time:** about 1 to 2 minutes (50 seconds with `E2E_SKIP_FFWD=1`). Those times were measured with the default settings; paying one buyer at a time may take a little longer.

**If nothing new appears for a minute:** the public endpoint has stalled the private copy of the chain. Press Ctrl-C (the script stops everything it started) and run the same command again; it starts fresh in a new temporary folder.

**What it does:** it starts anvil, a private copy of Arbitrum Sepolia as of now, so the real Kleros, USDC, VRF and vault contracts are there, but nothing it does reaches the real network. Then it runs every agent: it funds 12 buyers, starts the facilitator and seller, the buyers pay over x402 with the stock client, the watchdog buys 5 answers and has Claude judge them, the keeper closes the epoch, the watchdog opens the claim, the keeper draws the sample, discloses, files 5 disputes on the copied KlerosCore with one Case file each, plays the court's rulings, refunds everyone and releases the rest. Finally `verify-epoch.ts` audits the result, and the fast-forward demo runs on the same copy.

**Needs:** the operator's machine (it loads the project's key files and the Anthropic key itself; it never prints them), and free local ports 8560, 4560 and 4561. All files it writes go to a new temporary folder, printed on the first line. Optional settings: `E2E_REFUSE=<disputeId>` makes the simulated court refuse one case first, to show a spare being filed; `E2E_SKIP_FFWD=1` skips the fast-forward part.

**Expected** (the end of the output): a list of `PASS` lines such as "every sale has a buyer-held verified receipt with the store's responseHash (17/17)", five disputes each with "one Case file from the deployer", a harm rate and refund per sale, "seller remainder released", then "all checks passed" and "done". The dispute numbers continue after the latest real case on the Kleros testnet (249 or higher as of 6 Dec; they exist only on your private copy), and the harm rate depends on which answers were cheats in that run. Last run (3 Dec, 23:31 UTC): 17 sales, harm rate 2/5, 0.008 USDC refunded per sale, all checks passed.

**What it proves:** the whole agent system runs unattended against the real deployed contracts, and its result passes an independent audit.

## Uniswap in 5 minutes

The Uniswap v4 layer lets a refunded buyer take its USDC refund in ETH: [README § Uniswap](README.md#uniswap) for the code pointers, [docs/uniswap-demo.md](docs/uniswap-demo.md) for the live run. Everything below only reads. Timings were measured on the operator's machine on 4 Dec 2026 around 02:45 UTC.

**In the browser** (1 minute): on the [class C epoch page](https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/), the converted refunds carry a diamond, and the conversion list gives each one's effective price against Chainlink. [/mechanism](https://weiwei-ooi.github.io/bellwether/mechanism/#uniswap) reads the pool's live price and liquidity from StateView.

**The converter's tests** (under a second once compiled; the first compile takes a few minutes):

```sh
(cd packages/contracts && forge test --match-path 'test/uniswap/*')
```

Expected: "40 tests passed, 0 failed, 39 skipped (79 total tests)". The 39 skipped are the fork tests, which run only when `FORK_RPC_URL` is set.

**The fork tests against the real v4 contracts** (about 20 seconds on the public endpoint):

```sh
(cd packages/contracts && FORK_RPC_URL=https://sepolia-rollup.arbitrum.io/rpc forge test --match-path 'test/uniswap/*.fork.t.sol')
```

Expected: "39 tests passed, 0 failed, 0 skipped (39 total tests)" (on 4 Dec at 03:15 UTC, at block 334,853,772 through an anvil fork and at the head of the public endpoint). Each test creates and seeds its own fresh pool at the Chainlink price, then converts real class C refunds through the real PoolManager. The tests leave our live pool alone, because its price moves with every real conversion; instead they use an empty pool next to it with a slightly different fee (the run prints it as `test pool fee`). They convert only refunds that are still in the buyer's wallet. The one exception is the payee-reentrancy test, which first gives back a refund the live converter already converted. More detail is in the comments of [RefundConverter.fork.t.sol](packages/contracts/test/uniswap/RefundConverter.fork.t.sol).

**Balances, read-only** (about 1 second):

```sh
(cd packages/uniswap && BELLWETHER_LIVE=1 npx tsx scripts/balances.ts --network arbitrumSepolia)
```

Expected: `converter 0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3  USDC 0.000000  ETH 0 (0 wei)  WETH 0`. The converter holds nothing between transactions. With `--index-range 3000-3005 --named WATCHDOG_PK` the script also prints the demo buyers; that needs the project's key files (to derive the buyer addresses), so it works only on the operator's machine. Without key files, check a buyer with cast (about 1 second each):

```sh
R=https://sepolia-rollup.arbitrum.io/rpc
cast balance 0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447 --rpc-url $R
cast call 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d "balanceOf(address)(uint256)" 0xC148fc0Fc50AcDCd1F848326521D1c7086Bb5D31 --rpc-url $R
```

Expected, one line each: `10008533109662` (buyer wallet 3000, converted: its ETH balance in wei) and `16000 [1.6e4]` (buyer wallet 3005, the fallback: 0.016 USDC kept).

**The three relayer transactions** (about 1 second for all):

| Tx | What it shows |
|---|---|
| [0x3db69b82…e12c8](https://sepolia.arbiscan.io/tx/0x3db69b82b9ea05e5161ad42cfa6a18e7b636d2b989d672f4bda22006de4e12c8) | one order converted (the live rehearsal, buyer wallet 3000) |
| [0x54e4b505…162bcc](https://sepolia.arbiscan.io/tx/0x54e4b50550abd0ec426354197e09537ecd523f5e8171b5d540f88f4f68162bcc) | `convertBatch`: 9 orders converted (buyer wallets 3001-3004 and the watchdog's 5) |
| [0xae330cee…a8298](https://sepolia.arbiscan.io/tx/0xae330ceebb0a6ff87e2128962d05696eacb8b2e0f8cf2ab119c45ff59a8a8298) | the fallback: `ConversionFellBack`, reason `PriceLimitAlreadyExceeded`, the USDC goes back to the buyer |

```sh
R=https://sepolia-rollup.arbitrum.io/rpc
C=0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3
cast logs --rpc-url $R --address $C --from-block 334842302 "RefundConverted(address indexed,uint256 indexed,address indexed,uint256,uint256,address,uint256)" | grep -c transactionHash
cast logs --rpc-url $R --address $C --from-block 334842302 "ConversionFellBack(address indexed,uint256 indexed,address indexed,uint256,uint256,bytes)" | grep -c transactionHash
cast call 0x9D467FA9062b6e9B1a46E26007aD82db116c67cB "getSlot0(bytes32)(uint160,int24,uint24,uint24)" 0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754 --rpc-url $R
```

Expected: `10` (refunds converted), then `1` (the fallback), then StateView's four values for the pool: the price, tick `202505 [2.025e5]`, `0` and fee `100`.

**What it proves:** the converter is deployed and holds no funds, 10 refunds were converted to ETH and 1 fell back to USDC as designed, and the pool is our own hookless pool, read through StateView.

## 8. Optional: be a buyer on the real network

There is no safe one-command script for this. A real purchase needs the facilitator and the seller running, a buyer wallet funded with test USDC, and it creates a real sale in vault A's open epoch, which the keeper daemon then follows.

The commands are in the class C runbook, [packages/README-agents.md](packages/README-agents.md) §2 (steps 0 and 2 to 5). Its step 2 funds 60 buyers and the watchdog, so it has to be cut down to one new wallet first. It spends testnet USDC and ETH. It also needs the project's key files and the operator's machine, where the seller, facilitator and keeper run (ports 4021 and 4022), so this step is for the Bellwether team, not for outside testers.

The read-only steps above (the dashboard's buyer lookup, steps 4 and 5) already show what a buyer experiences: paying, getting refunded, and an agent refusing a bad seller.
