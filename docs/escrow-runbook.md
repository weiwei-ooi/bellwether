# Escrow class runbook: one small live run on Kleros x402 escrow

Wei Wei's decision (decisions log, 4 Dec 08:47 UTC): the escrow rail is a small extra, and direct x402 payment stays
the headline. We finish it with **one small live run**, plus one line in the submission: "also works with Kleros
escrow (Diogo's kleros-x402)".

**How the escrow class works:**
- 9 buyers pay 0.02 USDC each through x402 auth-capture.
- The money stays in Diogo's kleros-x402 deployment of Coinbase commerce-payments `AuthCaptureEscrow`.
- The same Kleros court 8 rules on a random sample of 3 sales, with 1 spare.
- Each payment is then split. The refund share r̂ goes back to the buyer by `void`, straight from the escrow, and the rest goes to the seller payout key by `capture`.
- No Bellwether contract ever holds USDC.

Spec: `docs/spec/escrow-rail.md`. Code: `packages/escrow` (README there). Credits: Diogo (kleros-x402 escrow
deployment, x402 auth-capture patch, collect-only custom operator), Coinbase (commerce-payments), x402 Foundation.

**Who runs it and what has run so far:**
- The **conductor** runs every command below from `packages/escrow`, on the machine that holds the secrets dir. The scripts load the keys themselves and print addresses only.
- Claude rehearsed this on forks (section 7), then ran it once live on Arbitrum Sepolia on Sat 5 Dec 2026 (cases 245-247, r̂ = 0/3; docs/live-demo.md, Escrow class).

## 0. Go / no-go

Start only when **all** of these hold:

1. **Class D is done:** vault A epoch 3's rulings are executed (read class D's epoch: the number the class D runbook's 3b' check printed for `currentEpoch` after harden, normally 3. It is the same N as harden's `class D now runs on A epoch N` line (when it printed one) and the class D keeper's `A epoch N` status lines, and the number given to verify-epoch as `--epoch` (class D runbook 6.1). The keeper command itself takes no epoch flag. Earlier epochs closed empty do not count. If 3b' was not run, it is epoch 2), the keeper's line for that epoch reads `done: Settled, released` (also when all 5 cases were ruled not as promised: the seller is then released 0, class D runbook section 6), and the class D keeper is idle. Class D's publish step (its runbook, section 6) may still be going on, because it uses other keys. At least one class D case must show a juror's vote (its Kleros case page lists the votes). If every class D case ended 0 with no votes, the outside court-8 bots are down and this run would stall the same way: ask Wei Wei.
2. **Outside class D's window,** Sat 5 Dec 12:00-15:30 UTC. As a guard, every sending command of `scripts/live.ts`, and `scripts/deploy.ts --live`, refuses inside it. `src/serve.ts` and `src/keeper.ts` have no such guard. They only work once the live deploy exists, so never start them before this go/no-go has passed. Wei Wei's go (decisions log, 5 Dec 04:15 UTC) names 15:15 UTC. From 15:15 only the fork gate (step 4.1) may run, because it sends nothing real. Everything else waits until 15:30 (section 3).
3. **Wei Wei's explicit go for this live run.** `scripts/live.ts` (sending commands) and `scripts/deploy.ts` refuse without `ESCROW_LIVE=go`. `src/serve.ts` and `src/keeper.ts` do not check it. They are covered because they need the live deployment, and only a deploy with the go can create it.
4. **The fork gate (step 4.1) is green** on a fresh fork of the current block.
5. **There is time:** the run takes about 4 h from the first sale (section 3). The latest start is **Sun 6 Dec 10:00 UTC**, which leaves 3 h of slack before the 17:00 deadline.
6. **DEPLOYER holds at least 0.02 ETH.** The preflight (step 4.2) shows this at the end of its `fund plan` line (`DEPLOYER has … ETH`). This run needs about 0.008 ETH to fund its keys, plus up to about 0.0114 ETH if someone appeals all 3 cases against the jurors and DEPLOYER has to defend them (step 4.8). On Fri 4 Dec DEPLOYER held 0.043 ETH. It drops below 0.02 only if class D had to defend appeals. If it is lower, do not start: ask Wei Wei. The defence money comes back with `(cd ../ops && BELLWETHER_LIVE=1 npx tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute <class D ids> --withdraw)`, but only after those appeal rounds have been ruled, and only if the jurors' side won.

**No collision with class D.** The escrow class uses its own keys, from `BUYER_MNEMONIC` HD 9100-9103 and 9200-9208, so it shares no nonce with class D. Only two DEPLOYER transactions touch shared keys: the funding transfers and `addConsumer`. That is why they run only outside the window. It also has its own ports (4031/4032), its own state dir (`packages/escrow/state`), its own vault, fee pool and template use, and its own VRF consumer on the same subscription.

## 1. Balances, read Fri 4 Dec 09:17 UTC (Arbitrum Sepolia block 334918083, read-only)

| key | address | ETH | USDC | nonce |
|---|---|---|---|---|
| DEPLOYER (funder, VRF sub owner) | `0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9` | 0.043268 | 34.328 | 388 |
| keeper / owner, HD 9100 | `0x9e461c9766B8694Fdb943292d606ea618A0160Bd` | 0 | 0 | 0 |
| seller payout, HD 9101 (never signs) | `0xE75bFc1Fb5DB18022B7Be6b73A569875A886E396` | 0 | 0 | 0 |
| signer, HD 9102 (receipts, commit, close, disclose) | `0xCC3e49cF329404a41600D8D58FCC3cE4973C3495` | 0 | 0 | 0 |
| facilitator relayer, HD 9103 (`operator.authorize`) | `0x6D26F8070Ac854cb05c8f1309aEa7e1173D848eA` | 0 | 0 | 0 |
| buyers, HD 9200-9208 (9 wallets, first `0x312A…324A`) | | 0 | 0 | 0 |

Other values read at the same time:

| what | value |
|---|---|
| VRF subscription | Owned by DEPLOYER. 0.005858 ETH native, 5 requests, 4 consumers |
| `arbitrationCost(court 8, 3 jurors)` | 0.00081 ETH |
| Gas price | 0.02 gwei |
| L1 data price (ArbGasInfo `getL1BaseFeeEstimate`) | 0 today |
| Contract code present | AuthCaptureEscrow `0x3e1e…f622`, ERC3009PaymentCollector `0xE96E…aF8e3`, KlerosCore, USDC, VRF coordinator |

DEPLOYER still has to cover class D first: about 0.01 ETH and 1.30 USDC in the usual worst case (class D runbook, section 1). That leaves about 0.033 ETH and 33 USDC for this run, which is enough. There is one exception. If someone pays for an appeal against the jurors, DEPLOYER pays about 0.0038 ETH per case to defend the ruling. That is up to 0.019 ETH for class D's 5 cases and up to 0.0114 ETH for this run's 3. If both are attacked, DEPLOYER would be about 0.005 ETH short. Go/no-go item 6 checks for this before the run starts.

## 2. Live cost estimate

The estimate comes from `scripts/estimate-live.ts` and is saved in `packages/escrow/data/escrow-live-estimate.json`. It works like this:
- Every transaction of the fork rehearsal is taken with its L2 gas.
- The L1 data component of the same calldata is priced live with `NodeInterface.gasEstimateL1Component`, an `eth_call` that sends nothing.
- Steps only the live run has are added from the exact rail's live medians: `passPeriod` ×3 and `executeRuling` ×1 per dispute, `addConsumer`, and the funding transfers.

| who pays | for what | at today's prices | budget (gas ×10) |
|---|---|---|---|
| keeper 9100 | Deploy vault and operator (7.2M gas), `setTemplateId`, `fundFees` for 4 cases (**0.00324 ETH**), VRF request, sample, `fileDisputes`, `replaceRefused`, Case files, passPeriod/executeRuling, finalize, `settleBatch` | 0.00350 ETH (0.00026 of it gas) | 0.00587 → **funded 0.006** |
| signer 9102 | commit, close, 4 discloses | 0.000016 ETH | 0.00016 → **funded 0.0005** (floor) |
| relayer 9103 | 9 × `operator.authorize` (~350k gas each) | 0.000064 ETH | 0.00064 → **funded 0.001** (floor) |
| DEPLOYER | 3 ETH and 9 USDC transfers, `addConsumer`. Only if someone appeals against the jurors: about 0.0038 ETH per case to defend the ruling (step 4.8), up to 0.0114 ETH | 0.000031 ETH | 0.0003 |
| buyers 9200-9208 | 0.02 USDC each. Paying is gasless (an ERC-3009 signature) | 0.18 USDC | 0.18 USDC |
| VRF subscription | One request | about 0.00003 ETH (class C) | already funded |
| **total** | | **0.0036 ETH + 0.18 USDC** | **0.0075 ETH sent + 0.18 USDC** |

- **Why the ×10 headroom.** On 3 Dec, Arbitrum Sepolia's L1 data price made the exact rail's live receipts up to 9.6× the fork gas for Case files, 5.6× for disclose and 3.1× for deploy. Today it is 0. Even at ×10 the gas is under 0.004 ETH.
- **Arbitration fees dominate the cost.** 0.00081 ETH per case: 3 primaries, plus 1 spare only if a case is refused.
- **Unused fees come back.** `withdraw-fees` returns them to DEPLOYER after the run. If no case is refused, 0.00081 ETH comes back.
- **The USDC never leaves our keys.** Buyers get r̂ × 0.02 back, and the payout key gets the rest. So the net USDC cost is 0.
- **Net ETH spend is 0.0025 to 0.0036 ETH today.** The rest of the 0.0075 ETH stays on the escrow keys for any later run.

## 3. Timeline (UTC)

The long step is the **claim window**. Nobody opens a claim on this vault, so the VRF request waits for the 2 h holdback after the close (`randomnessNotBefore`). The fork confirmed this: the keeper reported `wait: claim window (holdback): randomness in 6534s` right after the close. Kleros then takes about 60-75 min after filing, as class C did.

**Start time.** Wei Wei's go names 15:15 UTC, but only the fork gate (4.1) can run that early: it sends nothing real. Every step that sends (fund, deploy, add-consumer) refuses until 15:30, the end of class D's window (go/no-go item 2). If one prints `refused: inside class D's window` before 15:30, nothing was sent: wait until 15:30 and run it again. Run the preflight (4.2) at 15:30 too, so that its `class D window` line ends `not now`. Whatever the clock says, start nothing that sends until class D's keeper reads `done: Settled, released` (go/no-go item 1).

| plan A: Sat 5 Dec | plan B: Sun 6 Dec | step |
|---|---|---|
| 15:15 | 04:45 | Fork gate (4.1). It sends nothing real, so it may run before 15:30 |
| 15:30 | 05:00 | Go/no-go (section 0), preflight (4.2) |
| 15:40 | 05:10 | fund (4.3), deploy (4.4), add-consumer (4.5). Epoch 0 opens at deploy, and its hour starts then |
| 15:50 | 05:20 | Facilitator and seller up (4.6). 1 test buy, then 8 more, about 1 min (4.7). Seller down |
| 15:55 | 05:25 | Keeper up (4.8). Its first tick commits and closes epoch 0 |
| ~17:55 | ~07:25 | holdback over: VRF request. Chainlink fulfils in about 1 min |
| ~17:57 | ~07:27 | drawSample, 4 discloses, `fileDisputes` (3 court-8 cases), 3 Case files |
| ~18:12 | ~07:42 | passPeriod |
| ~19:00-19:15 | ~08:30-08:45 | Rulings executed, then finalize and `settleBatch` in the same tick. A refusal adds a spare case and about 75 min |
| ~19:20 | ~08:50 | report (4.9), withdraw-fees (4.10), publish (section 6) |

## 4. Commands

Shared environment for every real-network step, in every shell:

```sh
cd /home/user/bellwether/packages/escrow
export PATH=$HOME/.foundry/bin:/tmp/claude-0/foundry-bin:$PATH   # Foundry: `anvil` (step 4.1) is not on the default PATH; ~/.foundry/bin is where class-d-runbook 3-tools reinstalls it
export NODE_USE_ENV_PROXY=1
unset ESCROW_STATE_DIR ESCROW_SELLER_DATA_DIR ESCROW_FORK_RPC_URL FORK_RPC_URL ESCROW_FORK_REAL_KEYS ARB_SEPOLIA_RPC_URL
command -v anvil >/dev/null || echo "anvil not found: reinstall Foundry as in docs/class-d-runbook.md section 3-tools"
```

A leftover fork RPC or state dir would point a "live" command at a fork, or at the wrong state.

### 4.1 Fork gate (sends nothing real, about 1 min)

```sh
bash scripts/e2e-fork.sh       # uses `anvil` from PATH; must end with "all checks passed"
```

Optional: refresh the cost estimate against today's L1 price. It needs a fork that stays up:

```sh
anvil --port 8744 --fork-url https://sepolia-rollup.arbitrum.io/rpc --silent &
ESCROW_FORK_RPC_URL=http://127.0.0.1:8744 ESCROW_STATE_DIR=/tmp/escrow-est npx tsx scripts/demo.ts --fork
ESCROW_FORK_RPC_URL=http://127.0.0.1:8744 ESCROW_STATE_DIR=/tmp/escrow-est npx tsx scripts/estimate-live.ts
kill %1
```

### 4.2 Preflight (read-only)

```sh
npx tsx scripts/live.ts preflight --live --buyers 9
```

Check each of these:
- `class D window: not now`.
- Every contract shows `code`.
- The VRF sub owner shows `(DEPLOYER)`.
- The same VRF sub line shows `native` of at least 0.001 ETH (Fri 4 Dec: 0.005858) and `consumers 1`: only vault A, after class D's harden step (4 if that step was not run). If the balance is lower, stop and ask Wei Wei: this run's random draw would never arrive. If consumers is higher, smoke, B or ffwd were added back: tell Wei Wei before going on. Re-run this preflight at about 17:50, just before the holdback ends, and check the balance again; by then the escrow vault is a consumer too (step 4.5), so expect `consumers 2` (one more than at the first preflight).
- `deployment: none yet`. If a live deployment already exists, stop and ask; do not deploy a second one by accident.
- `deployment: PARTIAL` (audit round 2) means an earlier deploy stopped half way: its contracts are on chain and its journal is in `state/`. Do not deploy again. Finish it with `deploy.ts --live --resume` (step 4.4).
- The fund plan comes to 0.0075 ETH and 9 × 0.02 USDC.

### 4.3 Fund (DEPLOYER → escrow keys, top-up only)

```sh
npx tsx scripts/live.ts fund --live --buyers 9                          # dry run: prints the 12 transfers
ESCROW_LIVE=go npx tsx scripts/live.ts fund --live --buyers 9 --send
```

Since audit round 2, `fund` never sends USDC to a buyer that has already paid (buyer file, keeper state or an `EscrowSale` log); it prints `already paid, not re-funded` instead. For ETH top-ups later in the run, use `fund --live --keys-only` (no buyer USDC at all).

### 4.4 Deploy (keeper 9100)

```sh
ESCROW_LIVE=go npx tsx scripts/deploy.ts --live
```

This deploys BellwetherEscrowVault (v0.2E) and BellwetherEscrowOperator at its predicted address, then runs `setTemplateId(205)` and `fundFees` for 4 cases (0.00324 ETH). It writes `state/arbitrumSepolia-escrow-deployment.json`. Keep that file: every later step reads it.

If it fails part way (receipt timeout, `would revert`, low balance), a journal `state/arbitrumSepolia-escrow-deploy-journal.json` remains, and a plain re-run is refused (exit 2). Fix the cause (for example, top up keeper 9100), then run `ESCROW_LIVE=go npx tsx scripts/deploy.ts --live --resume`. That finishes the same vault and operator and skips every step already mined. `--again` starts a second rail: never without Wei Wei.

The script prints a line telling the subscription owner to call `addConsumer`. That is step 4.5.

### 4.5 VRF consumer (DEPLOYER, the subscription owner)

```sh
ESCROW_LIVE=go npx tsx scripts/live.ts add-consumer --live
npx tsx scripts/live.ts preflight --live --buyers 9     # now: "VRF consumer yes", feePool 0.00324 ETH
```

### 4.6 Facilitator and seller (tmux window `escrow-serve`)

```sh
CHEAT_RATE=0.5 npx tsx src/serve.ts --live
```

- **Startup lines.** It prints `[escrow-facilitator] arbitrumSepolia on :4031` and `[escrow-seller] Sage Research API - escrow on :4032`.
- **Answers.** They come from live Haiku; the key is read from the secrets dir. The cheat draw uses the default kind (wrong citation), the one the fork rehearsed.
- **Keep the seller log private until the rulings.** Its `served … (cheat)` lines are the planted labels.

### 4.7 Buyers (stock `@x402/fetch` plus the vendored auth-capture scheme)

```sh
ESCROW_LIVE=go npx tsx scripts/live.ts buy --live --from 0 --count 1     # one buy; check it on Arbiscan
ESCROW_LIVE=go npx tsx scripts/live.ts buy --live --from 1 --count 8
```

- **What a successful buy prints.** Each buy prints `payment <hash> authorize <tx>`. The authorize tx moves 0.02 USDC from the buyer to the escrow's TokenStore for our operator. The seller payout must still be at 0.
- **If a buy fails.** A failure is not proof that the buyer was not charged. Before you retry that buyer, check `vault.saleOf(buyer, nonce)` and the buyer's USDC. Since audit round 2:
  - a 503 `answer unavailable, not charged (nothing was settled)` is refused before settlement, so it really did not charge;
  - a 402 or 5xx after settlement started may have charged, but the seller store already holds a `served: false` record for it, so the sale can still be committed and disclosed.
- **After the last buy, stop `escrow-serve`** (Ctrl-C), so that no stray sale lands in epoch 1. The keeper reads the seller's store file, not the server.

### 4.8 Keeper (keeper 9100 + signer 9102; tmux window `escrow-keeper`)

```sh
npx tsx src/keeper.ts --live --close-early --interval 60
```

The steps the keeper goes through:

| when | keeper output |
|---|---|
| First tick | `0:commit, 0:close` |
| For about 2 h | `wait: claim window (holdback)` |
| After the holdback | `requestRandomness`, then `drawSample`, `disclose` ×4, `fileDisputes`, Case file ×3 |
| After the rulings | `court`, `finalize`, `settleBatch 9` |

- **Every vault sale must be in the seller store** (audit round 2). The keeper now holds an Open epoch that has a sale the store does not cover. It prints `epoch 0: N vault sale(s) not in the seller store (cannot be disclosed): sale index ...; not closing`, and the next step stays `wait: open, ... not in the seller store`. Such a sale is an outsider's direct `operator.authorize`, or a lost record, and it would be ruled liable if sampled. So read the first tick's output: it must be `0:commit, 0:close` with no such line. After the first tick, `npx tsx scripts/live.ts report --live` also lists `uncoveredSales` per epoch (it must be `[]` for epoch 0; the report needs the keeper state, so it cannot run before the first tick). If the keeper holds on epoch 0, stop it and ask Wei Wei. Either abandon the run (buyers are made whole by `expire` or `reclaim`), or restart the keeper with `--allow-foreign`, which closes anyway. The epoch is then **contaminated**: do not publish r̂ as a measurement. **A hold line for epoch 1 or later is different.** It means someone outside the run paid the operator directly after epoch 0 closed; anyone with test USDC can. Do not stop the keeper for long: epoch 0 still needs it for the draw, the cases and the refunds, and that sale does not change epoch 0's result. Restart it once with `--only-epoch 0` added: press Ctrl-C, then run `npx tsx src/keeper.ts --live --close-early --interval 60 --only-epoch 0`. It continues from the state file and spends nothing on the outsider's epoch. The report lists that sale under `notes`, not as a failure; publish epoch 0 as normal.
- **Appeal override defence** (audit round 2). In each case's appeal period, if anyone funds an appeal for the choice the jurors did not pick, the keeper tries to fund the jurors' choice from keeper 9100 (about 0.0038 ETH a case, capped at `--appeal-defence-cap-wei`, default 0.005 ETH). Keeper 9100 cannot afford this: after the deploy and the 0.00324 ETH of fees it has only about 0.0025 ETH left. So DEPLOYER is the real defender (below). That forces a real new round instead of a free override. Look for:
  - `#<id>: APPEAL DEFENCE ...`: the defence was sent;
  - `ALERT #<id>: ...`: the defence is not possible (over the cap, a tie, or the window has passed).
  - `! appeal check #<id> failed: ...`, repeated every tick (for example `insufficient funds`): keeper 9100 is too short to pay. This is expected, see above.
  - On either line, act within the 45-minute appeal window. From `packages/escrow`, run `(cd ../ops && BELLWETHER_LIVE=1 npx tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute <id>)`. This only reads. If it prints `DEFENCE NEEDED`, run the same command with `--send` added inside the brackets: DEPLOYER pays. The ops scripts refuse a real network without `BELLWETHER_LIVE=1`; the brackets keep that setting and the `cd` out of the escrow shell.
  - An `OVERRIDE` alert, or appeal-guard exiting 2, means the ruling was decided by one-sided funding: the epoch is contaminated. One exception: if someone paid only for the jurors' own side, Kleros still marks it overridden, but the ruling did not change. Compare the `ruling N` that appeal-guard prints with the juror votes on the dashboard's sale panel or the Kleros case page (1 = Not as promised, 2 = As promised). If every vote matches the ruling, it is not contamination. The report will still fail on that line, so tell Wei Wei that the override only confirms the jurors' ruling, and publish only with their go-ahead.
- **Look-alike Case files** (the same check as class D). Anyone can post evidence named "Case file" on a dispute, even before the dispute exists, because dispute ids are predictable. Escrow disputes come right after class D's ids. Right after the keeper prints its Case file lines, and then every 15 min until the rulings, run this read-only check (`BELLWETHER_LIVE=1` is only the ops scripts' real-network guard; this sends nothing):

  ```sh
  (cd ../ops && BELLWETHER_LIVE=1 npx tsx scripts/lookalike.ts --network arbitrumSepolia --dispute <ids> --owner 0x9e461c9766B8694Fdb943292d606ea618A0160Bd --status ../escrow/state/arbitrumSepolia-escrow-class.json)
  ```

  `<ids>` are the escrow dispute ids, comma separated (from the keeper log, or `disputeId` in the state file). `--owner` must be keeper 9100, which submits the escrow Case files. Do not pass `--from-block`: the default start, vault A's deployment block, also catches forgeries posted before the escrow vault existed. It must print `0 look-alike Case file(s)`; read any `other evidence` lines it lists. Do not add `--send`: it posts from the DEPLOYER key, not keeper 9100, and refuses. If it finds a look-alike, no notice can be posted: mark the epoch contaminated and ask Wei Wei.

- **Normal output.** `errors 0` on every line. The keeper skips a failing step and prints it in `errors`; it retries on the next tick.
- **A ruling of 0 (refused).** It triggers `replaceRefused`: the spare is filed from the fee pool, which was funded for this, and needs another Case file and about 75 min.
- **If the VRF word does not come.** The keeper re-requests after 24 h (`VRF_RETRY_AFTER`). If none ever comes, anyone can `expire` 7 days after the holdback. That rules the epoch 1/1, and settle then refunds everyone in full from the escrow.
- **The keeper's last step.** It settles every payment of epoch 0 in one `settleBatch`, then idles at `wait: open, no sales yet` on epoch 1. Stop it after the report.
- **If Bellwether disappears entirely.** Each buyer can still call `escrow.reclaim` once `authorizationExpiry` passes (about 40 days) and get everything back. That path is rehearsed on the fork only.

### 4.9 Report (read-only)

```sh
npx tsx scripts/live.ts report --live       # must end with "all checks passed"
```

The report is written to `data/escrow-report-arbitrumSepolia.json`. These are the checks:
- **Payments:** every settled payment has captured + voided = 0.02 USDC, and each refund is a USDC Transfer from the TokenStore to that buyer, inside the settle tx.
- **Balances:** the TokenStore holds exactly what is still unsettled (0 at the end), and the vault and operator hold no USDC.
- **Disputes:** every dispute is a KlerosCore court-8 dispute of this vault, and no ruling is an appeal override (`overridden`).
- **Coverage** (audit round 2): every vault sale of epoch 0, and of any epoch with a sale of this run, has a seller-store record (`uncoveredSales: []`). A later epoch whose only sales are an outsider's (someone who paid after epoch 0 closed) is listed under `notes` and does not fail the report.
- **Settlement records** (audit round 2): every settled payment carries its settle tx and split. A 0/0 payment passes only if the escrow logged the buyer's `PaymentReclaimed`. The keeper rebuilds the record from `EscrowSettled` when someone else settled or a receipt was lost; if the report still says `no settlement record`, run the keeper once more.
- **Balances** are now compared as deltas: USDC that someone sent unasked to the TokenStore, vault or operator appears under `notes` as an unsolicited deposit and does not fail the report.

### 4.10 Return the fee pool's leftover (owner = keeper 9100 → DEPLOYER)

```sh
ESCROW_LIVE=go npx tsx scripts/live.ts withdraw-fees --live
```

This returns 0.00081 ETH if no case was refused, and nothing otherwise. If an outsider's later epoch still has a case open, it fails with `CourtPending` and returns nothing; skip it (it is only test ETH).

## 5. If something goes wrong

| symptom | action |
|---|---|
| A `live.ts` or `deploy.ts` command prints `refused` | Expected without `ESCROW_LIVE=go`, or inside class D's window. Nothing was sent |
| `deploy` says the deployment file exists | A live escrow vault already exists. Do not pass `--again` without Wei Wei; continue from 4.5 |
| `deploy` says a journal exists, or preflight says `PARTIAL` | A deploy stopped half way. Fix the cause, then `deploy.ts --live --resume` (same vault, no second rail) |
| The keeper holds with `epoch 0: … not in the seller store` | A vault sale has no store record (outsider or lost record). See 4.8: stop and ask Wei Wei; `--allow-foreign` only with the epoch marked contaminated |
| `epoch 1` (or later) `… not in the seller store` | An outsider paid after epoch 0 closed. Keep the run going: restart the keeper with `--only-epoch 0` (4.8). Epoch 0 is not affected; the report lists the sale under `notes` |
| `ALERT` / `APPEAL DEFENCE` / `OVERRIDE` / `! appeal check #<id> failed` in the keeper log | See 4.8, appeal override defence. Within the 45-min appeal window, run `(cd ../ops && BELLWETHER_LIVE=1 npx tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute <id>)`. If it says `DEFENCE NEEDED`, add `--send` (DEPLOYER pays; keeper 9100 cannot afford a defence). An override means contaminated |
| `lookalike.ts` finds a look-alike Case file on an escrow dispute | See 4.8, look-alike Case files. No notice can be posted for escrow (`--send` uses the DEPLOYER key, not keeper 9100): mark the epoch contaminated and ask Wei Wei |
| A buy fails with `would revert` or a timeout | Check `saleOf` and the buyer's USDC. A payment is either in the escrow, with a sale recorded, or still with the buyer |
| The keeper's `errors` repeats the same step for more than 3 ticks | Read `state/arbitrumSepolia-escrow-class.json` (`lastError`). For low gas, top up the keys with `ESCROW_LIVE=go npx tsx scripts/live.ts fund --live --keys-only --send` (ETH only; buyers are never re-funded), or raise `--max-topup-wei` for fees |
| No ruling 2 h after filing | Read the case's stage (read-only): `cast call 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479 'disputes(uint256)(uint96,address,uint8,bool,uint256)' <id> --rpc-url https://sepolia-rollup.arbitrum.io/rpc`. If the 3rd line is still 0 (evidence), no jurors were drawn: the outside Kleros bot that draws court-8 jurors is down (class D runbook, section 5, Kleros). This keeper logs nothing in that case. Ask Wei Wei to contact the Kleros testnet operator. With their go, use the self-draw fallback in class D runbook section 5 with this run's case ids (DEPLOYER pays only gas). Otherwise the keeper calls `passPeriod` and `executeRuling` itself once they are due |
| `! epoch 0: disclose slot N (sale M) failed: ...` in the keeper log (usually `pin response-0x….json failed`: the Kleros IPFS upload service is down) | Stop the keeper at once. 10 min after `drawSample` (the escrow vault's disclosure window is 600 s) it files anyway. The court then sees that sale as NOT DISCLOSED, which is ruled not as promised even for an honest answer. Restart it (4.8 command) only if it is still less than 8 min after `drawSample` and `curl -s -o /dev/null -w '%{http_code}\n' https://kleros-api.netlify.app/.netlify/functions/upload-to-ipfs` prints `405`. Stop it again if the line comes back. Once 10 min have passed, do not restart it: a keeper started then files straight away without disclosing. Leave it stopped and ask Wei Wei (class D runbook, section 5, Keeper, "If a disclose fails") |
| Run late, or it must stop | Kill the keeper. The money stays in the escrow. Restart the keeper any time and it continues from the state file. If it stays stopped, buyers are still made whole by `expire` (full refund) or `reclaim` |

**If the run is dropped, or stopped before every case is ruled.** The README must not keep promising a live run. With Wei Wei, edit the escrow row of the README.md packages table. Keep it on one line, with no `|` character. Replace everything from "Fork-tested only so far" up to and including "and in `[docs/live-demo.md](docs/live-demo.md)`." with one of these:
- Dropped before the deploy (nothing was sent): "Fork-tested only: nothing is deployed on a real network. A live run was planned for Sat 5 Dec but was not done (<one-line reason>)."
- Stopped after the deploy: "Deployed on Arbitrum Sepolia (a test network) on <date> for one live run ([vault](https://sepolia.arbiscan.io/address/<vault>)), but the run was stopped before the court ruled (<one-line reason>), so it has no result. Any buyer payment stays in the escrow and can be taken back with `expire` or `reclaim` (docs/escrow-runbook.md section 4.8)." In this case also replace "Fork only: not yet deployed on a real network." in the README security reviews list with "Reviewed on forks; a live run on <date> was stopped before any ruling.", and replace "Status: fork only; nothing deployed on a real network." in `docs/security/escrow-review.md` line 5 with "Status when written: fork only. A live run on Arbitrum Sepolia on <date> was stopped before any ruling."

Add nothing to `docs/submission.md`, `docs/live-demo.md` or `docs/CREDITS.md`. Commit only these doc edits, then push as in section 6 item 6.

## 6. After the run: publish

Only when the report passes and every dispute has its ruling. Until then, no `mode` labels go anywhere. If the epoch is contaminated (uncovered sales closed with `--allow-foreign`, or an appeal override), publish it only as such, and only with Wei Wei's go-ahead.

1. **Commit** `packages/escrow/data/escrow-report-arbitrumSepolia.json`, plus the deployment file copied to `packages/escrow/data/escrow-deployment-arbitrumSepolia.json`. `state/` is git-ignored.
2. **One line in `docs/submission.md` and in the repo `README.md`:**
   > "Also works with Kleros escrow: buyers paid by x402 auth-capture into Diogo's kleros-x402 escrow (Coinbase commerce-payments); the same court ruled r̂ = L/D, and each buyer got r̂ back from the escrow, never from the seller."

   Link these:
   - the vault and operator on Arbiscan (`https://sepolia.arbiscan.io/address/…`);
   - one `authorize` tx;
   - the `settleBatch` tx, whose USDC Transfers from the TokenStore are the refunds and the capture;
   - the case pages at `https://v2-testnet.kleros.builders/#/cases/<id>/overview`. The ids come after class D's, so read them from the report.

   Then correct the places that still say the escrow is fork-only or not run yet. Otherwise they contradict the new line:
   - `README.md`, escrow row of the packages table: replace "Fork-tested only so far: nothing is deployed on a real network yet; one live run is planned for Sat 5 Dec." with "One live run on Arbitrum Sepolia (a test network) on <date>: [vault](https://sepolia.arbiscan.io/address/<vault>), Kleros cases <ids>, r̂ = L/D; details in `[docs/live-demo.md](docs/live-demo.md)`. A buyer's `reclaim` after expiry is tested on forks only." In the same row, change "after the run they will be in" to "they are in". Keep it on one line, with no `|` character, because it sits inside a table.
   - `README.md`, security reviews list: replace "Fork only: not yet deployed on a real network." with "Reviewed on forks, before the one live run on <date> (docs/live-demo.md)."
   - `docs/security/escrow-review.md` line 5: replace "Status: fork only; nothing deployed on a real network." with "Status when written: fork only. One live run on Arbitrum Sepolia followed on <date> (docs/live-demo.md, Escrow class)."

   If the epoch is published as contaminated, add the same label to these lines.
3. **`docs/live-demo.md`:** a short "Escrow class" section. List the deployment, the dispute ids and rulings, r̂, the per-buyer refund, and the tx links from the report. Then add the labels (honest or cheat for each sampled sale) from the seller store, now that the cases are ruled.
4. **Credits:** `docs/CREDITS.md` has no escrow-rail entry yet. Add one that names:
   - Diogo's kleros-x402 escrow deployment on Arbitrum Sepolia, and his x402 auth-capture patch, vendored in `packages/escrow/vendor/x402-evm-kleros` (see `BELLWETHER-PATCH.md` there);
   - Coinbase commerce-payments v1.1 (`AuthCaptureEscrow`, `ERC3009PaymentCollector`);
   - `@x402/*` 2.33.0.

   The report carries the same credit line.
5. **Leave the escrow r̂ out of the ENS records, the showcase and the dashboard.** The spec, §12, keeps it separate on purpose.
6. **Commit and push.** Commit the edits from items 2-4 (`docs/submission.md`, `README.md`, `docs/security/escrow-review.md`, `docs/live-demo.md`, `docs/CREDITS.md`), then push everything to GitHub, which is what judges read:
   ```sh
   git push origin main
   git log origin/main -1 --oneline   # must show the commit just made
   ```
   If the push is rejected (for example, class D pushed first), stop and ask Wei Wei; never force-push.

## 7. Fork rehearsal, Fri 4 Dec 08:50-09:25 UTC

Every run used anvil forks of Arbitrum Sepolia at the live block. Nothing was sent to a real network.

**Full class, `scripts/e2e-fork.sh` (the acceptance gate).** Each run took 14-17 s of wall time and warped about 40.6 days of fork time.

- **Payments:**
  - 6 buyers (HD 9200-9205, test mnemonic) paid 0.02 USDC each over HTTP. They used stock `@x402/fetch` with the vendored auth-capture client (Diogo's patch), the escrow facilitator on :4031 and the escrow seller on :4032.
  - Each `operator.authorize` moved the 0.02 into the escrow's TokenStore and recorded the sale on the vault's ledger, at about 344k gas.
  - After the payments the TokenStore held 0.12 USDC and the seller 0.
- **Close and VRF.** The signer committed the response root and closed epoch 0 early (n = 6 ≥ k = 3). The keeper requested VRF from the real coordinator. The script played the coordinator with a word chosen so that the decided slots hold both honest and cheat answers; this run needed one try.
- **Court:**
  - The vault drew 3 primaries and 1 spare. The signer disclosed all 4 slots.
  - The keeper filed **disputes 240-242 on the fork's real KlerosCore** (court 8, 3 jurors), paid from the vault's fee pool, and sent a Case file for each to the real EvidenceModule.
- **Rulings (simulated as the KlerosCore callback):**

  | dispute | slot | sale | answer | ruling |
  |---|---|---|---|---|
  | 240 | 0 | 1 | cheat | **0, refused** |
  | 241 | 1 | 2 | honest | 2 |
  | 242 | 2 | 5 | cheat | 1 |
  | 243 | 3, the spare | 4 | honest | 2 |

  The keeper answered the refusal with `replaceRefused`, which filed **dispute 243** for the spare, with its Case file. Then it ran `finalize`. The outcome was **liable 1 / decided 3** (the refused case does not count), so **r̂ = 1/3**.
- **Settlement:** one `settleBatch` for the 6 payments. Each payment captured 0.013334 to the seller and voided **0.006666 back to the buyer**, and each refund is a USDC Transfer from the TokenStore to the buyer.
- **Balances:**
  - Every epoch-0 buyer ended at 0.986666, that is −0.02 + 0.006666.
  - The seller payout got 0.080004 = 6 × 0.013334.
  - The TokenStore, vault and operator all hold 0 USDC.
  - The vault holds 0 ETH and its fee pool is 0: the 4 funded cases were all used.
- **Expiry path:** 2 more buyers paid into epoch 1, which no one ruled. After `authorizationExpiry`:
  - buyer A called `escrow.reclaim` itself and got 0.02 back, with no Bellwether call;
  - the keeper settled buyer B as a full void.

  Both ended at their starting balance.
- **Checks, all passed:**
  - every buyer's final balance;
  - every payment's capture/void split and its refund Transfer;
  - every dispute's court and arbitrable address on KlerosCore;
  - exactly one refusal, on slot 0, replaced by spare slot 3;
  - liable equal to the sampled cheats;
  - no USDC or ETH left in any Bellwether contract.
- **Other runs:**
  - 6 buyers, r̂ = 2/3: the refused case was an honest sale and the spare a cheat; refund 0.013333, capture 0.006667.
  - 8 buyers, r̂ = 2/3.

  Both passed.

**The runbook's own commands, on a fresh fork (:8745, separate state dir):**
- **Funding and deploy:** `live.ts fund --send` made 3 ETH and 6 USDC transfers from a stand-in funder. `deploy.ts`, `live.ts add-consumer` and `preflight` followed.
- **Payments:** `serve.ts` came up, then `live.ts buy --count 6` paid with 6 authorizes. `live.ts report` passed, with 6 held payments and 0.12 USDC in the TokenStore.
- **Keeper:** its first `--once` tick committed and closed the epoch. The next one waited on the holdback. Once the fork clock passed the holdback, it called `requestRandomness` on the real coordinator and subscription.
- **Not run on that fork:** a fork has no Chainlink node, so the word and the rulings come only in the full rehearsal above.

**Other checks:**
- Escrow vitest: 69 passed, plus 4 fork tests that run only with `ESCROW_FORK_TESTS=1`.
- The guard test: no live send without `ESCROW_LIVE=go`, and none inside class D's window.

**Not covered by the rehearsal:**
- Real Kleros jurors, and Chainlink's actual fulfilment.
- The live Haiku seller (the fork uses offline answers).
- IPFS pinning (the fork uses stub CIDs).

The exact rail ran all of these live in classes A to C, and the escrow keeper calls the same code for them.
