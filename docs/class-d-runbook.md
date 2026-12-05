# Class D runbook: vault A epoch 3, Sat 5 Dec 2026, 13:00 UTC

Class D is class C again, with one change chosen by Wei Wei (decisions log, 4 Dec 04:35 UTC). Cheats are mixed:
- **Wrong citation (`misattribution`):** about half of the cheats. The claim is true, but it cites a section that does not state it. This is the only kind night-1 and class C had.
- **False claim (`falseClaim`):** about half of the cheats. The answer cites the right section and says something that section contradicts. These are the hand-written entries in `packages/showcase/data/false-claims.json`, and no model call is made for them.

Everything else is unchanged: contracts, template 205, the policy text, the x402 rail, the watchdog's claim route, the keeper, Kleros court 8, and the refunds.

The **conductor** runs every command below from the repo root, on the machine that holds the secrets dir and the stores. Claude rehearsed on a fork only. Nothing in this file has been run against the real network.

## 0. Chain state, read on Fri 4 Dec, 04:52-04:58 UTC (read-only `cast call`)

| what | value |
|---|---|
| vault A | `0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179`. Price 0.02 USDC, k = 5, spares 2, auditBps 0 (claim route only), epochDuration 3600 s, holdback 7200 s, templateId 205 |
| `currentEpoch()` | **2** |
| epoch 2 | **Open** (status 1). Opened Thu 3 Dec 21:29:53 UTC, the moment class C closed. 0 sales, no root, feePool 0 |
| epoch 1 (class C) | Settled and released. Liable 4 of 5, paid out 1.04 USDC |
| `sage.bellwether.eth` | Harm rate 0.60 (CI 0.31-0.84), 10 cases, 2 epochs, 215 sales, 2.24 USDC refunded. Updated 3 Dec 22:54:53 UTC |

Epoch 2 has been past its `epochDuration` since Thu 22:29:53 UTC, which has two consequences:
- **Anyone can close it.** `closeEpoch()` succeeds for any caller at any time. If someone closes it before Saturday with 0 sales, it is Settled empty and epoch **3** opens. Harden (step 3b') may then close that one too, so class D can end up on epoch 3 or 4. Step 3b' says how to find the right number.
- **The keeper closes it as soon as `--min-sales` is reached.** No one has to wait for the hour to pass. Start the keeper only after every sale is on chain.
- **Final audit:** because anyone can close it, a griefer can also close it *during* the swarm and split class D over two epochs. Step 3b' closes it while it is still empty, so class D runs on a fresh epoch 3 that only the seller can close for an hour. The same step detaches the other vaults from the shared VRF subscription (an outsider could otherwise drain it before class D's request). See docs/security/final-audit.md.

## 1. Balances, and what Saturday needs

Read on Fri 4 Dec at 04:54 UTC on Arbitrum Sepolia (public addresses, `cast balance` / `balanceOf`):

| key | address | ETH | USDC | needs for class D |
|---|---|---|---|---|
| DEPLOYER | `0x4f24…ADb9` | 0.043268 | 34.328 | About 0.0042 ETH to fund-fees (the watchdog bond), plus 1.30 USDC and about 0.0002 ETH gas to fund the buyers. Keeper: about 0.0003 ETH (VRF request, sample, fileDisputes, 5 Case files, passPeriod/executeRuling, distribute, release), plus 0.00081 ETH for each refused dispute (capped at 0.005 per epoch). Worst case is about 0.01 ETH, which leaves about 0.033 ETH. Audit round 2: plus about 0.0038 ETH per case if someone funds an appeal against the jurors (the keeper's appeal defence, section 5); 0.019 ETH if all 5 are attacked, which still fits, but it can leave too little for the escrow run on the same key (escrow runbook, section 0, item 6) |
| FACILITATOR | `0xfbB9…8A87` | 0.006649 | 0 | About 0.0014 ETH for 65 settles. It is already above its 0.0066 target, so fund-fees sends it nothing |
| SELLER_A | `0x822b…3fC7` | 0.000481 | 2.14 | About 0.00007 ETH (commit, close, 7 discloses). It is above its 0.000236 target |
| WATCHDOG | `0xFB4a…cd95` | 0.000071 | **0** | fund-fees brings it to 0.004074 ETH (bond 5 x 0.00081 = 0.00405, plus gas). fund.ts gives it 0.10 USDC (5 buys) |
| VRF sub (native) | coordinator `0x5CE8…3D61` | 0.005858 | - | One request. Class C's cost about 0.00003 |
| ENS keeper (Sepolia L1) | `0x9D2e…bf8E` | 0.005000 | - | One `writeRecord` for Sage, about 360k gas |

`arbitrationCost(court 8, 3 jurors)` was 0.000810 ETH when the fork read it (live block). Re-read it on the day; fund-fees prints it.

**Buyer HD indices: 3100-3159** (60 wallets). The range has not been used before:
- class C used 3000-3059, and indices 0-2999 belong to night-1 (fund.ts refuses them);
- the fork rehearsals use 3900+;
- on 4 Dec all 60 addresses held 0 USDC and had nonce 0 on Arbitrum Sepolia, and none of them is among class C's receipt holders.

Keep 3160-3179 free for the optional guarded round in step 7.

## 2. Timeline (UTC, Sat 5 Dec)

Class C's live timings: 60 swarm sales in about 35 s. VRF requested 11 min after the close, sample and filing 1 min after that, passPeriod 15 min after filing, rulings executed 61-73 min after filing, and finalize, distribute and release in the same tick.

| time | step |
|---|---|
| 12:15 | Fork rehearsal (step 3a), about 2 min. Optional, but it re-checks the whole path against the live block |
| 12:30 | Pre-flight reads (step 3b) and the harden dry run (step 3b'), then fund (step 3c) |
| 12:50 | Harden (step 3b'): `--send --close-empty-epoch`. Class D then runs on epoch 3, which no outsider can close until one hour after this send (about 13:50) |
| 13:00 | Facilitator and seller up (step 4) |
| 13:02 | One sale from buyer #3100, checked on arbiscan |
| 13:05 | Swarm #3101-3159, about 1 min |
| 13:07 | Watchdog buys 5 and judges, 1-2 min. It keeps running until the claim |
| 13:10 | Keeper starts, but only after the watchdog prints `claim: epoch still Open ... waiting (epoch 3)` (step 4.6). Commit and close happen in the first tick, and the watchdog claims within 30 s |
| ~13:21 | VRF requested (close + `COMMIT_GRACE` 10 min). Chainlink fulfils in about 1 min (if it has not after 15 min, see section 5, Keeper) |
| ~13:23 | drawSample, 7 discloses, `fileDisputes` (5 court-8 cases), 5 Case files, all in one tick |
| ~13:25 | Nothing to send. Do **not** run harden `--restore`: the keeper is still sending from DEPLOYER, and smoke, B and ffwd stay off the VRF subscription (step 3b') |
| ~13:38 | passPeriod on each dispute |
| ~14:25-14:40 | The testnet AI juror votes, then executeRuling ×5, finalize, distribute (2 txs), release |
| ~14:45 | Publish (step 6) |

## 3. Before 13:00

Paste this into **every terminal you open**, including each new terminal in section 4 (4.1, 4.2, 4.5 and 4.6 each get their own). A new terminal does not inherit it.

```sh
cd /home/user/bellwether
export PATH=/tmp/claude-0/foundry-bin:$PATH   # Foundry: `cast` (3b) and `anvil` (3a) are not on the default PATH
export NODE_USE_ENV_PROXY=1
unset BELLWETHER_STATE_DIR SELLER_DATA_DIR BELLWETHER_RECEIPTS_DIR WATCHDOG_RECEIPTS_DIR ARB_SEPOLIA_RPC_URL FORK_RPC_URL
command -v cast >/dev/null || echo "cast not found: see 3-tools"
```

Then, in every terminal **except the fork rehearsal's (3a)**, also run:

```sh
export BELLWETHER_LIVE=1   # the scripts refuse a real network without it
```

Every command that works inside a package is wrapped in `( ... )`. It runs in that package and the terminal stays at the repo root, so the next command still finds `packages/...`.

The `unset` line matters:
- The keeper refuses `BELLWETHER_STATE_DIR` on a real network.
- A leftover fork `ARB_SEPOLIA_RPC_URL` would make the ENS sync mirror fork rulings into real ENS (ens-review F6).

### 3-tools. Tools that live in /tmp (check before 3a)

Foundry (`cast`, `anvil`) and the watchdog's own copies of ethereum/EIPs and ethereum/ERCs live under `/tmp/claude-0`. A machine restart or cleanup can delete them. Without the copies the watchdog stops before judging anything (it fails closed). Check both:

```sh
cast --version            # expect 1.5.1
git -C /tmp/claude-0/sources/EIPs cat-file -e 'edba685d7f9a99910c0b5bb5d8c99ffd58e9f56d^{commit}' && \
git -C /tmp/claude-0/sources/ERCs cat-file -e 'd2a890e9f118f2faf784d842fb9b8cc0c9645836^{commit}' && echo sources ok   # commits pinned in packages/showcase/data/question-pool.json
```

- **If `cast` is not found:** reinstall Foundry 1.5.1 with `curl -L https://foundry.paradigm.xyz | bash && ~/.foundry/bin/foundryup -i 1.5.1`, then `export PATH=$HOME/.foundry/bin:$PATH FOUNDRY_BIN=$HOME/.foundry/bin` in every terminal (the 3a script reads `FOUNDRY_BIN`).
- **If `sources ok` does not print:** rebuild the copies. This fetches only the two pinned commits and takes about a minute:
  `for p in EIPs:edba685d7f9a99910c0b5bb5d8c99ffd58e9f56d ERCs:d2a890e9f118f2faf784d842fb9b8cc0c9645836; do d=/tmp/claude-0/sources/${p%%:*}; git init -q $d && git -C $d fetch -q --depth 1 https://github.com/ethereum/${p%%:*} ${p#*:}; done`
  Then run the check again.

### 3a. Fork rehearsal (sends nothing to a real network)

```sh
E2E_PORT=8610 E2E_BUYERS=60 E2E_FIRST_INDEX=3100 E2E_SKIP_FFWD=1 \
E2E_CONCURRENCY=1 E2E_ANVIL_ARGS="--timeout 20000 --retries 15 --fork-retry-backoff 1000" \
CHEAT_MODE=mix CHEAT_RATE=0.4 CHEAT_FALSE_SHARE=0.5 \
  bash packages/keeper/scripts/e2e-agents-fork.sh
```

Run it in a shell **without** `BELLWETHER_LIVE`, and set `E2E_DIR` if you want to keep the logs. The fork's facilitator and seller use ports 4610 and 4611 (`E2E_PORT` minus 4000, plus 1). Do not point them at 3150, which the dashboard server uses, or at the live 4021/4022; the script now stops at once if any of its ports is taken.
- **Expected result:** `all checks passed`, then `done`.
- **Before or after 3b':** the rehearsal works either way. After harden it forks the new, young epoch 3, and its keeper (now run with `--close-early`) closes it as soon as all its sales are in.
- **If no output appears for a minute:** the upstream RPC has stalled anvil. That happened twice on 4 Dec with the defaults (concurrency 6, no anvil timeout), and twice more at concurrency 3 during the final audit. At concurrency 1 it passed 3 of 3. Kill the run and start it again.
- **The watchdog note:** the rehearsal writes it to `packages/watchdog/data/notes/fork-<vault>-<epoch>.json`. Only fork notes are written there, never the arbitrumSepolia note.

### 3b. Pre-flight reads (read-only)

```sh
V=0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179; R=https://sepolia-rollup.arbitrum.io/rpc
cast call $V 'currentEpoch()(uint256)' --rpc-url $R                       # expect 2
cast call $V 'salesCount(uint256)(uint256)' 2 --rpc-url $R                 # expect 0
cast call $V 'epochView(uint256)((uint64,uint64,uint64,uint64,uint8,bytes32,uint256,uint256,uint256,bool,address,uint32,uint32,uint32,uint256,uint64,bool,bool))' 2 --rpc-url $R   # 5th field 1 = Open
cast block-number --rpc-url $R                                             # note it: FROM_BLOCK for step 6.1
git -C /tmp/claude-0/sources/EIPs cat-file -e 'edba685d7f9a99910c0b5bb5d8c99ffd58e9f56d^{commit}' && git -C /tmp/claude-0/sources/ERCs cat-file -e 'd2a890e9f118f2faf784d842fb9b8cc0c9645836^{commit}' && echo sources ok   # watchdog's own clones; if missing, see 3-tools
```

If `currentEpoch` is not 2, someone closed epoch 2 early. Class D will not run on epoch 3 as written:
- Still run harden (3b') as planned. If the new epoch is empty and more than an hour old at 12:50, harden closes it as well. Harden then prints `class D now runs on A epoch N`, which is usually 4. If the new epoch is less than an hour old, harden leaves it open, and its protection from outsiders ends one hour after it opened, not one hour after harden.
- Class D's epoch is whatever `currentEpoch` prints right after the 12:50 harden send (the check at the end of 3b'). Use that number wherever sections 4-7 say 3 (`salesCount`, `--epoch`, the watchdog's `waiting (epoch N)` line, verify-epoch, the showcase rows).
- The keeper commands already carry `--close-early`, so the keeper closes at 65 sales instead of waiting for `epochDuration`.
- If the numbers disagree or anything is unclear, stop and ask Wei Wei.

### 3b'. Harden (final audit; DEPLOYER sends; Wei Wei's go-ahead)

`packages/ops/scripts/harden.ts` reads the chain and prints a plan; it sends only with `--send`. Rehearsed on an anvil fork of the live deployments (final-audit.md).

```sh
(cd packages/ops && npx tsx scripts/harden.ts --network arbitrumSepolia)                              # dry run: state + plan, at 12:30 with 3b
(cd packages/ops && npx tsx scripts/harden.ts --network arbitrumSepolia --send --close-empty-epoch)   # about 12:50, after 3c and before 4.1
```

- It removes smoke, B and ffwd as consumers of the shared VRF subscription (class D's request is then the only one the sub pays), withdraws smoke's and B's fee pools to the deployer (an outsider can no longer spend them on forced court cases), and closes vault A's stale epoch 2 while it still has **0 sales**. It refuses while `pendingRequestExists` is true, and never closes an epoch that has sales.
- Audit round 2: the close is now sent **first**, before the VRF and fee transactions. Just before sending it, harden re-reads `currentEpoch`, the status and `salesCount` and refuses if anything changed. After the close it checks that the epoch is Settled and empty. Any failure is printed (`FAILED ...`) and the script **exits 1**: then the epoch closed with a sale in it, or was not closed. Do not start the class; run verify-epoch and ask Wei Wei. A `WARNING: A epoch 3 already holds N sale(s)` line means an outsider bought into the new epoch: the keeper will hold it as foreign sales.
- Class D then runs on **epoch 3**, and sections 4-7 below already say 3. Check it now: `cast call $V 'currentEpoch()(uint256)' --rpc-url $R` must print `3`. If 3b showed that epoch 2 had already been closed, it prints a different number, usually 4, matching harden's `class D now runs on A epoch N` line. Then that number is class D's epoch. If step 3b' was not run, class D stays on epoch 2: use 2 instead of 3 in sections 4-7. The keeper commands carry `--close-early` either way (epoch 3 is younger than `epochDuration`; on epoch 2 the flag changes nothing).
- Epoch 3's protection lasts one hour from the moment harden sends: after that anyone can close it again, and harden cannot be re-run on it. So run harden as late as is safe. If step 4 is going to start late, run harden late as well.
- Do **not** run `--restore` on Saturday. Smoke and B are not needed again. The fast-forward demo adds the ffwd vault back by itself: its deploy step sends `addConsumer ffwd` when the vault is missing. So run the fast-forward demo only after class D's epoch is released **and** after the escrow run's VRF word has arrived (escrow runbook 4.8 shows `drawSample`), or once Wei Wei has dropped the escrow run. Until then, an outsider could empty the shared subscription with cheap one-sale epochs on ffwd, smoke or B before the escrow run's request.

### 3c. Fund (DEPLOYER pays)

```sh
(cd packages/ops && npx tsx scripts/fund-fees.ts --network arbitrumSepolia --classes A)           # watchdog bond + gas, about 0.0040 ETH
(cd packages/buyers && npx tsx scripts/fund.ts --network arbitrumSepolia --index-range 3100-3159 --watchdog 5)   # 1.30 USDC
```

Expected output:
- fund-fees: `WATCHDOG ... -> target 0.004074 ETH`, and nothing for FACILITATOR or SELLER.
- fund.ts: `61/61 wallets need USDC, total 1.300000 USDC`, then `all 61 wallets funded`.

## 4. 13:00: the class

Each `(keep running)` command gets its own terminal.

```sh
# 4.1 facilitator (keep running)
(cd packages/facilitator && npx tsx src/main.ts --network arbitrumSepolia --port 4022)

# 4.2 seller with the class D cheat mix (keep running)
(cd packages/seller && CHEAT_MODE=mix CHEAT_RATE=0.4 CHEAT_FALSE_SHARE=0.5 \
  npx tsx src/main.ts --network arbitrumSepolia --class A --port 4021 --facilitator http://127.0.0.1:4022 --seed-cache)
#   must print: CHEAT_RATE 0.4, cheats mixed (0.5 false claims); curl -s 127.0.0.1:4021/health shows cheatMix
#   (ports 4021/4022 as for class C: sage.bellwether.eth's agent-endpoint[x402] names 127.0.0.1:4021)

# 4.3 one sale, then check its settle tx on sepolia.arbiscan.io
(cd packages/buyers && npx tsx scripts/swarm.ts --network arbitrumSepolia --index-range 3100-3100 --seller http://127.0.0.1:4021)

# 4.4 the other 59 (idempotent: #3100 is skipped, a re-run skips every buyer with a receipt)
(cd packages/buyers && npx tsx scripts/swarm.ts --network arbitrumSepolia --index-range 3100-3159 --seller http://127.0.0.1:4021 --concurrency 6)

# 4.5 watchdog (keep running until it prints  claim: {"tx": ...})
(cd packages/watchdog && npx tsx scripts/run.ts --network arbitrumSepolia --vault A --seller http://127.0.0.1:4021 --buy 5)
#   it now survives RPC errors while it waits for the close. If it dies anyway AFTER the close, re-run it with
#   --epoch <the class epoch> (a plain re-run targets the next, open epoch); it keeps its receipts.

# 4.6 the keeper (keep running for the court phase). Start it ONLY after the watchdog terminal (4.5) shows its 5
#   'judgment' lines AND then the line  claim: epoch still Open: a claim is only possible after it closes; waiting (epoch 3)
#   The keeper closes the epoch in its first tick once 65 sales are in. Started earlier, it can close the epoch before
#   the watchdog has judged its answers, and then the fallback below is no longer possible.
#   If the watchdog instead exits without any 'claim:' line, do NOT start the keeper: see 'If the watchdog judges all 5 supported' below.
#   salesCount(3) should then be 65 (60 + the watchdog's 5); if it is lower, see 'If the sales stop short' below:
#   cast call 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179 'salesCount(uint256)(uint256)' 3 --rpc-url https://sepolia-rollup.arbitrum.io/rpc
(cd packages/keeper && npx tsx src/main.ts --network arbitrumSepolia --class A --loop 60 --min-sales A:65 --close-early)
```

**If the sales stop short of 65 (or 70 after the fallback below):** the keeper keeps the epoch open for good; it does not close at `epochDuration` while it is short. First re-run 4.4 once; it retries only buyers without a receipt. If its summary still shows `failed`, check each failed buyer with `saleOf` and its USDC (packages/README-agents.md, "If buys fail"). A failed buy can still have been charged: it then already counts, and a re-run cannot buy again because each buyer was funded for one sale. Once the watchdog has printed its `judgment` lines, look at the keeper's line `open, holding until 65 sales (N so far)`. If it has no `not in the seller store` part, stop the keeper and start it again with `--min-sales A:N`, using that N. If it does have that part, do not lower the target: run verify-epoch and ask Wei Wei.

**Final audit, foreign sales:** the keeper no longer closes an epoch that holds vault sales the seller store does not cover (someone's direct `settleX402`): those cannot be disclosed and would be ruled liable if sampled. Its `next` line then reads `open, N vault sale(s) not in the seller store ... not closing`, and only store-backed sales count toward `--min-sales`. Check the sales with verify-epoch before deciding; `--allow-foreign` restores the old close.

**Final audit, showcase:** the keeper now rewrites only the generated table of `docs/showcase.md` and keeps every hand-written `## ` section after it. Still, stop the keeper before you edit the file in step 6, and if a section ever disappears, `git checkout docs/showcase.md`.

The keeper needs `--class A` only: smoke, B, and A epochs 0 and 1 are all Settled. Its default budgets apply: `--max-topup` 0.005 ETH, `--max-spend` 0.01 ETH, and `--min-deployer-balance` 0.002 ETH.

**Freeze, from 12:00 UTC until the keeper shows A's class D epoch as released:** run nothing that signs with DEPLOYER, FACILITATOR or SELLER_A unless this runbook lists it. That includes `packages/ops/scripts/watch.ts` and the fast-forward demo (`BELLWETHER_LIVE=1 pnpm --filter @bellwether/ffwd run:live`, or `packages/ffwd/scripts/run.sh live`). The fast-forward demo uses all three keys, so its transactions would collide with the class's own. Its deploy step also adds the ffwd vault back to the VRF subscription, which undoes step 3b'. Run it only when step 3b' says (after class D is released, and after the escrow run's VRF word or once Wei Wei has dropped the escrow run).

**If the watchdog judges all 5 supported** (probability 0.6^5 = 8%), it exits without any `claim:` line:
1. Do not start the keeper. The epoch must still be Open for the watchdog to buy more.
2. Run `(cd packages/buyers && npx tsx scripts/fund.ts --network arbitrumSepolia --watchdog 5 --only-watchdog)`. Never re-run fund.ts with the buyer range.
3. Repeat 4.5 with `--buy 10`. It keeps its first 5 receipts, buys 5 more and judges all 10.
4. Only once it prints `claim: epoch still Open ... waiting (epoch 3)`, start the keeper as in 4.6 but with `--min-sales A:70 --close-early`. If it exits without a `claim:` line again, do not start the keeper: ask Wei Wei.

## 5. What to watch

- **Seller:**
  - The startup line must say `cheats mixed (0.5 false claims)`. If it says `misattributions`, `CHEAT_MODE` did not reach the process: stop before any sale.
  - Each `[answer] served` line shows `(cheat/falseClaim)` or `(cheat/misattribution)`. **Do not paste these lines anywhere public** until the cases are ruled: they are the planted labels.
- **Facilitator:**
  - Every settle should read `success=true`.
  - `bellwether_settle_would_revert` or `settlement_pending` on a buy is not proof that the buyer was not charged. Check `vault.saleOf(buyer, nonce)` and the buyer's USDC before re-running (README-agents.md, "If buys fail").
- **Watchdog:**
  - It must print 5 `judgment` lines, at least one `unsupported`, `open_claim`, then `claim: {"tx": ...}` within 30 s of the close.
  - New in class D: a `supported` verdict must quote text that is in the section. A bad quote comes back to the model as a tool error, and it retries. This only proves the quote is real source text, not that it supports the claim (final audit): an answer that embeds its own "supporting" quote is stopped only by the model's prompt.
  - The claim now follows the final judgments in code: if any receipt is judged unsupported, the claim is sent even if the model never calls `open_claim`, and a verdict changed back to supported cancels it.
  - On the fork, live Haiku judged 18 of 18 answers correctly (step 8), including all 7 false claims. If you see repeated `record_judgment` errors or `not judged`, stop the watchdog before the close and re-run it. It keeps its receipts.
- **Keeper:**
  - The `next` line for A epoch 3 should step through roughly: holding until 65 sales, commit, close, VRF, sample, disclose ×7, file, Case file ×5, court, ruled, distribute, released.
  - `lastError` should stay null.
  - A ruling of 0 (refused) triggers `replaceRefused`: a spare is filed after a fee-pool top-up of 0.00081 ETH.
  - **If no sample 15 min after the VRF request** (the `next` line still reads `VRF request <id> pending`), Chainlink has not delivered the random number. Check the subscription (read-only):
    `S=51303945332969936018202199920133407561493878239523391368113686902525713857674 C=0x5CE8D5A2BC84beb22a398CCA51996F7930313D61 R=https://sepolia-rollup.arbitrum.io/rpc`
    `cast call $C 'pendingRequestExists(uint256)(bool)' $S --rpc-url $R` prints `true` while the request waits.
    `cast call $C 'getSubscription(uint256)(uint96,uint96,uint64,address,address[])' $S --rpc-url $R`: the 2nd line is the native balance in wei (0.005858 ETH on 4 Dec).
    - If that balance is below about 0.001 ETH, the request is waiting for funds: ask Wei Wei before topping it up. Do not use `packages/ops/scripts/vrf.ts` for it, because it also adds the other vaults back as consumers, which undoes 3b'.
    - Otherwise change nothing and leave the keeper running. It requests again by itself 24 h after the first request (`VRF_RETRY_AFTER`), about Sun 13:21 UTC. The court then needs about 75 min (rulings about 14:40), which leaves about 2 h for section 6 before the 17:00 deadline. The freeze (section 4) still holds until the epoch is released, so the fast-forward demo cannot run before then.
    - Tell Wei Wei at once. Escrow gate 1 ("Class D is done") then cannot be met before Sunday afternoon, which is after the escrow run's latest start (Sun 10:00 UTC), so she should decide early whether to drop the escrow run.
    - If the second request also gets no word, class D cannot be ruled before the deadline: the contract's last resort, `expire`, opens only 7 days after the holdback. Report it as it is.
- **Kleros:** the case pages are at `https://v2-testnet.kleros.builders/#/cases/<id>/overview`. The fork predicted ids 240-244, but other court-8 users may take ids first, so read them from the keeper log.
- **Look-alike Case files (final audit, round 2):** anyone can post evidence named "Case file" on a dispute, even **before** the dispute exists (ids are sequential and predictable). Right after `fileDisputes`, and then every 15 min while the cases are open, run `(cd packages/ops && npx tsx scripts/lookalike.ts --network arbitrumSepolia --dispute <ids>)` (read-only; the shared environment's `BELLWETHER_LIVE=1` is only the scripts' real-network guard). Do **not** pass `--from-block <filing block>`: the default start is vault A's deployment block, which also catches pre-posted forgeries. It now also catches homoglyph, zero-width, punctuation and leet names, and any item that quotes the genuine Case file's hash. It takes the genuine Case file from `packages/keeper/data/keeper-status.json`, never from the deployer's own notices, and lists every other non-owner evidence item to read. If it finds one, add `--send` inside the parentheses: the deployer posts a notice naming the forgery and the genuine Case file. Look-alikes already answered by a notice are not noticed again. verify-epoch (6.1) accepts these notices next to the Case file; it still fails on a second Case file or any other deployer item.
- **Appeal override (audit round 2):** if only one side funds an appeal, Kleros gives that side the ruling for free (`overridden`). In each appeal period (45 min; the losing side may fund only in the first half), the keeper checks every dispute on each tick. If another choice is funded and the jurors' ruling is not, it funds the jurors' ruling from DEPLOYER (about 0.0038 ETH, cap 0.005 ETH per case via `BELLWETHER_APPEAL_DEFENCE_CAP_WEI`). That forces a real new round. Its status line shows `| APPEAL: ...` for a defence or an alert. On any alert, check by hand: `(cd packages/ops && npx tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute <ids>)` (read-only; `--send` funds the defence from DEPLOYER if the keeper could not). After a defended appeal round, `--withdraw` takes back the deployer's contributions.

## 6. After the rulings: publish

Labels stay secret until `epochView(3)` is Ruled and all 5 disputes are ruled: before that, nothing that carries a label (`mode` or `cheatKind`) is committed or published.

Start this section only when all 5 disputes are ruled and the keeper's `next` line for A epoch 3 reads `done: Settled, released`: the refunds have been pushed to every buyer and the seller's remainder has been paid. At Ruled the refunds are not sent yet, so verify-epoch (item 1) would report failures that are not real; wait for Settled. If all 5 cases are ruled not as promised, every sale is refunded in full, nothing is left for the seller, and the line stops at `done: Settled`. Then verify-epoch's `seller remainder released` is the one expected failure; every other check must pass.

1. **Audit (read-only):**
   ```sh
   (cd packages/keeper && npx tsx scripts/verify-epoch.ts --network arbitrumSepolia --class A --epoch 3 \
     --receipts-dir ../buyers/data/receipts,../watchdog/data/receipts --from-block <FROM_BLOCK from 3b>)
   pnpm --filter @bellwether/keeper check:labels
   ```
   - verify-epoch must end with `all checks passed`. Its `store modes` line gives the cheat-kind counts for the whole epoch.
   - check:labels must report no label for an unruled dispute.
   - Audit round 2: `(cd packages/ops && npx tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute <ids>)` must exit 0. Exit 2 (`OVERRIDDEN`) means a ruling was decided by one-sided appeal funding, not by the jurors: the epoch is contaminated. Do not publish r-hat or sync ENS without Wei Wei.
2. **ENS (Sepolia, ENS keeper key).** Only after verify-epoch passes: an epoch with foreign (outsider) sales or a forced court case is not a clean measurement (final-audit.md); if verify-epoch flags one, ask Wei Wei before syncing.
   ```sh
   (cd packages/ens && npx tsx scripts/sync.ts --network sepolia --once --dry-run)   # shows the values it would write
   (cd packages/ens && npx tsx scripts/sync.ts --network sepolia --once)
   pnpm --filter @bellwether/ens lookup sage.bellwether.eth
   ```
   Expect `cases ruled 15`, `epochs ruled 3`, and `sales covered` = 215 + `salesCount` of the class D epoch (280 for 65 sales, 285 after the `--buy 10` fallback). The harm rate becomes (6 + liable) / (10 + decided), which is (6 + liable) / 15 when all 5 cases are ruled.
3. **Showcase:** add a "Class D: vault A epoch 3" section to `docs/showcase.md`, after the class C section and in the same format. Take every value from `packages/keeper/data/keeper-status.json` (A epoch 3):
   - for each dispute: the dispute, slot, sale, `mode` with `cheatKind` ("cheat (false claim)" or "cheat (wrong citation)"), and the ruling;
   - the court, file and evidence links;
   - the lifecycle txs (claim, randomness, sample, filing, distribute, release);
   - the epoch's cheat-kind counts from verify-epoch;
   - the result line: liable/decided, r̂, the per-sale refund, and whether the juror agreed with each planted label.
4. **Web edits, ground truth and dashboard build.** The build copies these hand-written values into the site, so make them first:
   - Count the `"mode":"cheat"` rows for the class D epoch in `packages/seller/data/seller-arbitrumSepolia.jsonl`. Add that epoch to `PLANTED_TOTALS` in `packages/web/src/components/EpochView.tsx`.
   - Update the Sage note (`DEMO_SELLER_NOTE` in `packages/web/src/components/SellerView.tsx`) with Sage's new totals and record from the ENS lookup in item 2. Keep its wording: "judged N of the M sales", "6 of those 10", "95% interval", and say only once that a small sample can land above or below the true rate.
   - If the class D epoch's sales were sent without x402's web checkout, add it to the script-sent list in `packages/web/src/lib/chain.ts` (`salesDetail`).
   - If the same juror account cast every class D vote, change "cases 226 to 239 (our runs on 3 Dec, UTC)" in `packages/web/src/app/mechanism/page.tsx` (Honest limits, "One testnet juror") and the `TESTNET_JUROR` comment in `packages/web/src/lib/config.ts` to the new last case id and date. If it did not, keep them and add a sentence naming who voted in the class D cases.
   ```sh
   pnpm --filter @bellwether/web ground-truth      # gated on chain: only Ruled/Settled epochs with ruled disputes
   ```
   - Check that `packages/web/public/ground-truth.json` now holds A epoch 3, with `kind` (`misattribution` or `falseClaim`) on each cheat case. (keeper-status.json calls the same field `cheatKind`; the generator renames it.)
   - Then build the dashboard: `NEXT_PUBLIC_BASE_PATH=/bellwether pnpm --filter @bellwether/web build`. The prebuild re-runs sync-data, which picks up the published watchdog note `packages/watchdog/data/notes/arbitrumSepolia-0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179-3.json`, and ground-truth. The gh-pages branch needs a `.nojekyll` file at its root (the `_next/` folder is otherwise dropped); `public/.nojekyll` now puts it in `out/`.
   - Check the new build on this machine before anything goes public. The dashboard server (port 3150, `packages/web/scripts/serve.mjs`) serves `packages/web/out` straight from disk, so it needs no restart. Open http://127.0.0.1:3150/bellwether/ (hard refresh) and check that vault A epoch 3 appears with its rulings and its planted-cheat note, and that Sage's page shows the new note. If the server is not running, start it in a second terminal with `NEXT_PUBLIC_BASE_PATH=/bellwether pnpm --filter @bellwether/web serve`. If something is wrong, fix it and rebuild before going on.
5. **Update the numbers written by hand in the docs.** README.md (the "As of" line at the top, the "What is live" ENS row, the Results table and the "In total" line), TESTING.md (the date line at the top, step 1's home counters, cards, Sage record and buyer lookup, step 3's ENS values, step 4's Sage line), docs/submission.md and docs/live-demo.md quote the totals from before class D (14 cases, 278 sales, 2.30 USDC, 213 wallets) and Sage's old record (0.60, 0.31-0.84, 10 cases, 2.24 USDC, 215 sales). Replace them with what the new build at http://127.0.0.1:3150/bellwether/ (item 4), `pnpm --filter @bellwether/ens lookup sage.bellwether.eth` and `pnpm --filter @bellwether/ens guard:rehearse --network sepolia` now show. Add a class D row to the README Results table (with its dashboard link) and a class D card to TESTING step 1. Keep the line that one testnet AI juror account held all 3 seats. If Sage's new rate is above 0.70 (5 of 5 not as promised gives 0.73), "drag to 0.70: Pays" in TESTING step 1 and docs/live-demo.md no longer holds: use 0.80 instead. Update the README class C sentence after the Results table with the new totals and record.
6. **Commit** `packages/keeper/data/keeper-status.json`, `packages/keeper/data/keeper-state-arbitrumSepolia.json`, `packages/ens/data/ens-status.json` (Sage's new record from item 2), `packages/ops/state/arbitrumSepolia-gas.json`, `packages/web/public/ground-truth.json`, `docs/showcase.md`, the web source edits from item 4, the generated web data and the doc updates from item 5 together, after check:labels passes. Class C's publish commit (ed99bfe) included the same three state files; without them GitHub keeps Sage's old record next to the new docs. Then push it to GitHub, because the repo at https://github.com/weiwei-ooi/bellwether is what judges read, and the deploy in item 7 names this commit:
   ```sh
   git push origin main
   git log origin/main -1 --oneline   # must show the commit just made
   ```
   If the push is rejected, stop and ask Wei Wei; never force-push.
7. **Deploy the dashboard** (after the push in item 6, so the deploy names the commit it came from). There is no CI: the site is the `gh-pages` branch, whose root is exactly the contents of `packages/web/out`. Run from the repo root:
   ```sh
   ( set -e
     test -f packages/web/out/.nojekyll || { echo "STOP: out/.nojekyll missing, rebuild"; exit 1; }
     git fetch origin gh-pages
     SHA=$(git rev-parse --short HEAD)
     rm -rf /tmp/ghp && git worktree prune
     git worktree add --detach /tmp/ghp origin/gh-pages
     git -C /tmp/ghp rm -rq . && cp -a packages/web/out/. /tmp/ghp/
     git -C /tmp/ghp add -A && git -C /tmp/ghp commit -m "deploy dashboard from $SHA"
     git -C /tmp/ghp push origin HEAD:gh-pages
     git worktree remove /tmp/ghp )
   ```
   Paste the whole block at once. The round brackets make it stop at the first line that fails and print that line's error, while the terminal stays open. Fix the cause, then paste the whole block again: it clears any leftover /tmp/ghp first. If it stops at `commit` with "nothing to commit", the site already shows this build and nothing needs to be pushed. Pages takes a minute or two to update. Then open https://weiwei-ooi.github.io/bellwether/ (hard refresh) and check that it matches what you checked locally in item 4: vault A epoch 3 with its rulings.

## 7. Optional: ENS-guarded buyer round (PLACEHOLDER, pending Wei Wei's go-ahead)

**Not scheduled, and no script for it exists yet.**
- **What exists:** `guardedFetch` (`packages/ens/src/guard.ts`) and the read-only rehearsal `pnpm --filter @bellwether/ens guard:rehearse --network sepolia`. The rehearsal uses a mock seller and signs nothing that settles.
- **The idea:** after step 6.2 has updated Sage's record, a few fresh buyers (HD 3160-3179, reserved) ask `sage.bellwether.eth` through `guardedFetch` with `--max-harm-rate 0.2`. Each refuses before signing anything, because Sage's court-measured harm rate is above the threshold (0.60 today).
- **Constraints, if approved:**
  - It must run after class D's epoch (3) has closed.
  - Use a threshold below Sage's rate, so that no payment is made. Any sale that went through would land in epoch 4 and need its own keeper follow-up.
  - It needs a small buyer-side flag (a guarded mode in `swarm.ts`), built and fork-tested first.
  - It costs nothing on chain when every buyer refuses.

## 8. Fork rehearsal, Fri 4 Dec 05:05-05:07 UTC

The command in 3a was run on anvil :8610, a fresh fork of Arbitrum Sepolia at the live block, against the live deployments and vault A's open epoch 2. It sent nothing to a real network.

- **Sales:** 65 = 60 stock-x402 buyers (HD 3100-3159, 22 s at concurrency 3) + 5 watchdog buys. Every sale has a buyer-held receipt that matches the seller store.
- **Cheat kinds (seller store):** 44 honest and 21 cheats (32%; the rate is 0.4, so this is sampling noise). Of the cheats, 14 were wrong citations and 7 were false claims, also noise at a share of 0.5: over 20,000 synthetic draws, the share of false claims came out at 0.508.
- **Watchdog (live Haiku):** it bought erc20-decimals, erc20-zero-transfer, erc20-approve-race, eip1559-burn and eip1559-supply, and judged 5 of 5 correctly:
  - the 2 wrong citations as `unsupported`;
  - the 3 honest answers as `supported`, each with a verbatim quote that the code accepted;
  - then it sent `openClaim`, bond 0.00405 ETH.

  None of its 5 buys happened to be a false claim. To test that kind, the same agent (same prompt, tools and code checks, no chain call) then judged 13 buyer receipts from the run: all 7 false claims as `unsupported`, each with the contradiction stated (0x05 vs 0x03, 8/16 vs 3/6, 100,000 vs 30,000 gas, and so on), 3 wrong citations as `unsupported`, and 3 honest answers as `supported`. It got 13 of 13 right.
- **Keeper:** commit, close, VRF (simulated coordinator), sample [61, 11, 5, 29, 53] + spares [0, 40], 7 discloses, then disputes 240-244 filed on the real KlerosCore, with one Case file each.
  - 240 (sale 61): cheat, wrong citation.
  - 241 (sale 11): honest.
  - 242 (sale 5): cheat, false claim.
  - 243 (sale 29): honest.
  - 244 (sale 53): honest.
- **Rulings:** simulated (KlerosCore impersonated; it rules from the planted label), so they test the pipeline, not the juror. The result was 2/5 liable, so each of the 65 sales got 0.008 USDC back, pushed, with none left owed. The seller remainder was released. The fork keeper status, written after the rulings, carries `cheatKind` on 240 and 242.
- **verify-epoch.ts:** 15/15 PASS, `all checks passed`.
- **Two earlier attempts (04:53 and 04:59) stalled:** anvil stopped answering after 8-9 sales, with the upstream RPC healthy. They were killed and nothing was kept. The third attempt used `E2E_ANVIL_ARGS` (anvil request timeout and retries) and `E2E_CONCURRENCY=3`, both added to the script for this, and ran without a stall.
