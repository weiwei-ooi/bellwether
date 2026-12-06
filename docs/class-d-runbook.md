# Class D runbook: vault A epoch 3, Sat 5 Dec 2026, 13:00 UTC

Class D is class C again, with one change chosen by Wei Wei (decisions log, 4 Dec 04:35 UTC). Cheats are mixed:
- **Wrong citation (`misattribution`):** about half of the cheats. The claim is true, but it cites a section that does not state it. This is the only kind night-1 and class C had.
- **False claim (`falseClaim`):** about half of the cheats. The answer cites the right section and says something that section contradicts. These are the hand-written entries in `packages/showcase/data/false-claims.json`, and no model call is made for them.

Everything else is unchanged: contracts, template 205, the policy text, the x402 rail, the watchdog's claim route, the keeper, Kleros court 8, and the refunds.

The **conductor** runs every command below from the repo root, on the machine that holds the secrets dir and the stores. Claude rehearsed it on a fork first; the conductor then ran it live on Sat 5 Dec 2026 (vault A epoch 3, Kleros cases 240-244, 1 of 5 ruled not as promised; see the README Results). Chain state and balances quoted below were read before that run.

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
| WATCHDOG | `0xFB4a…9d95` | 0.000071 | **0** | fund-fees brings it to 0.004074 ETH (bond 5 x 0.00081 = 0.00405, plus gas). fund.ts gives it 0.10 USDC (5 buys) |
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
| before 12:00 | Harden, first half (step 3b'): dry run, then `--send` without `--close-empty-epoch` (Wei Wei's go-ahead). Takes smoke, B and ffwd off the VRF subscription and withdraws their fee pools now, before an outsider can line up a court case on them |
| 12:15 | Fork rehearsal (step 3a), about 2 min. Optional, but it re-checks the whole path against the live block |
| 12:30 | Pre-flight reads (step 3b) and the harden dry run (step 3b'), then fund (step 3c) |
| 12:50 | Harden, second half (step 3b'): `--send --close-empty-epoch` (it closes A's empty epoch; the VRF and fee steps were already sent before 12:00). Class D then runs on epoch 3, which no outsider can close until one hour after this send (about 13:50) |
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
cast call 0xbAA5068F0bD1417046250A3eDe2B1F27e31383BD 'getJurorBalance(address,uint96)(uint256,uint256,uint256,uint256)' 0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6 8 --rpc-url $R   # 3rd line above 0: the testnet AI juror is still staked in court 8 (18255000000000000000000, i.e. 18255 PNK, on 5 Dec)
cast block-number --rpc-url $R                                             # note it: FROM_BLOCK for step 6.1
git -C /tmp/claude-0/sources/EIPs cat-file -e 'edba685d7f9a99910c0b5bb5d8c99ffd58e9f56d^{commit}' && git -C /tmp/claude-0/sources/ERCs cat-file -e 'd2a890e9f118f2faf784d842fb9b8cc0c9645836^{commit}' && echo sources ok   # watchdog's own clones; if missing, see 3-tools
```

If `currentEpoch` is not 2, someone closed epoch 2 early. Class D will not run on epoch 3 as written:
- Still run harden (3b') as planned. If the new epoch is empty and more than an hour old at 12:50, harden closes it as well. Harden then prints `class D now runs on A epoch N`, which is usually 4. If the new epoch is less than an hour old, harden leaves it open, and its protection from outsiders ends one hour after it opened, not one hour after harden.
- Class D's epoch is whatever `currentEpoch` prints right after the 12:50 harden send (the check at the end of 3b'). Use that number wherever sections 4-7 say 3 (`salesCount`, `--epoch`, the watchdog's `waiting (epoch N)` line, verify-epoch, the showcase rows).
- The keeper commands already carry `--close-early`, so the keeper closes at 65 sales instead of waiting for `epochDuration`.
- If the numbers disagree or anything is unclear, stop and ask Wei Wei.

If `salesCount` of epoch 2 is not `0`, someone paid straight into epoch 2 without going through Sage (anyone can). Do not run class D on epoch 2. Follow the bullet in 3b' that starts "If harden prints `already has N sale(s) before class D`".

**The court depends on two outside Kleros testnet bots, not on our keeper.** Our keeper files the cases and moves them along, but it never picks the jurors. An outside Kleros testnet account (0xeea4…5f13) draws the jurors for court 8. Drawing is a public Kleros step, so if only this bot is down we can draw the jurors ourselves (section 5, self-draw fallback). One testnet AI juror account (0x2453…d8C6) then votes. Court 8 has had no new case since case 239 (3 Dec), so nothing on chain shows that either bot is still running. The juror read above only shows that the juror is still staked. Before 12:50, Wei Wei asks the Kleros testnet operator to confirm that both bots will run Sat 13:00-19:30 UTC, and on Sunday morning in case of delay. If the operator cannot confirm, ask Wei Wei whether to start class D anyway.

### 3b'. Harden (final audit; DEPLOYER sends; Wei Wei's go-ahead)

`packages/ops/scripts/harden.ts` reads the chain and prints a plan; it sends only with `--send`. Rehearsed on an anvil fork of the live deployments (final-audit.md).

```sh
(cd packages/ops && npx tsx scripts/harden.ts --network arbitrumSepolia)                              # dry run: state + plan, at 12:30 with 3b (and before the early send)
(cd packages/ops && npx tsx scripts/harden.ts --network arbitrumSepolia --send)                       # EARLY, as soon as Wei Wei agrees, before 12:00: VRF and fee half only
(cd packages/ops && npx tsx scripts/harden.ts --network arbitrumSepolia --send --close-empty-epoch)   # about 12:50, after 3c and before 4.1
```

- **Send the middle command early** (as soon as Wei Wei agrees, before 12:00). Until smoke and B are off the shared VRF subscription, an outsider can make a one-sale epoch there and request its random word. Once that word arrives, harden can no longer withdraw that vault's fee pool, and a court case can still be filed on it afterwards (final-audit.md F1). Run the dry run first. It must show `pendingRequestExists false` and `courtPending 0` for smoke and B. That early run also prints `note: A epoch 2 is past epochDuration: ANYONE can close it ...`. This is expected: do not add `--close-empty-epoch` before 12:50. At 12:50 the last command then sends only the close of A's epoch, plus a removeConsumer for any vault added back since. After the early send, do not run the fast-forward demo at all before class D is released: it adds ffwd back. If any harden run prints `NOT RETIRED: ...`, class D can go ahead, but tell Wei Wei; section 6 then leaves that vault unretired.

- It removes smoke, B and ffwd as consumers of the shared VRF subscription (class D's request is then the only one the sub pays), withdraws smoke's and B's fee pools to the deployer (an outsider can no longer spend them on forced court cases), and closes vault A's stale epoch 2 while it still has **0 sales**. It refuses while `pendingRequestExists` is true, and does not close an epoch that already has sales unless you add `--close-stale-with-sales` (see below).
- Audit round 2: the close is now sent **first**, before the VRF and fee transactions. Just before sending it, harden re-reads `currentEpoch`, the status and `salesCount` and refuses if anything changed. After the close it checks that the epoch is Settled and empty. Any failure is printed (`FAILED ...`) and the script **exits 1**: then the epoch closed with a sale in it, or was not closed. Do not start the class; run verify-epoch and ask Wei Wei. A `WARNING: A epoch 3 already holds N sale(s)` line means an outsider bought into the new epoch: the keeper will hold it as foreign sales.
- **If harden prints `already has N sale(s) before class D: NOT closing it`** (the dry run shows it as a `note:`; `--send` still sends the VRF and fee transactions, then ends with `FAILED` and exits 1), someone paid straight into epoch 2 without going through Sage. Do not start class D on epoch 2. Anyone can close epoch 2 in the middle of the class, because it is more than an hour old, and the keeper will not close an epoch that holds a sale Sage cannot show. Ask Wei Wei. With their go, run `(cd packages/ops && npx tsx scripts/harden.ts --network arbitrumSepolia --send --close-empty-epoch --close-stale-with-sales)`. Just before closing, it checks again that the number of outsider sales has not changed. It then closes epoch 2 with those sales in it and prints `class D now runs on A epoch 3`. Class D then runs on that new epoch, as planned. Epoch 2 stays an outsider epoch. The keeper pays no court fees for it (at most one VRF request, which releases the outsider's payment to Sage, as for any unclaimed epoch of vault A). If it ever reaches court (the outsider can pay the claim bond), it is not a Bellwether run: say so if asked, and tell Wei Wei before the ENS sync (section 6, item 2). In section 6 item 5, write "vault A's epoch 2 was closed with N outsider sale(s) in it" instead of "closed with no sales".
- **If harden (the dry run or `--send`) stops with `refusing: pendingRequestExists(sub) is true`**, nothing was sent and the epoch was not closed. A random-number request on the shared VRF subscription is still waiting for Chainlink's answer, and harden cannot take the other vaults off the subscription until that answer arrives. Do not start the class. Every 2 minutes, run the dry run again (the first command above) and read its `VRF sub` line. When it says `pendingRequestExists false`, run the `--send --close-empty-epoch` command. If it still says `true` at 12:55, check the subscription balance as in section 5 ("If no sample 15 min after the VRF request") and ask Wei Wei before starting the class. Do not use `packages/ops/scripts/vrf.ts`. If the 12:30 dry run already shows this refusal, start waiting then.
- **If harden instead stops with an error and a long stack trace** (a line with `would revert`, `reverted`, any other `refusing`, or a timeout while waiting for a receipt), its own checks did not run and it printed no `FAILED` list. Do not start the class yet. Wait one minute, then run the dry run again (the first command above) and read A's `current epoch` line. Call N the epoch number the 12:30 dry run showed (usually 2).
  - **Still epoch N, status 1, 0 sales:** the close did not happen. Run the `--send --close-empty-epoch` command again; it closes it now.
  - **Epoch N+1 (or higher) with 0 sales:** the close went through. Check the closed epoch with the 3b commands (same `V` and `R`), using N instead of 2: `salesCount` must print `0`, and the 5th field of `epochView` must be `5` (Settled, empty). If both are right, run the `--send --close-empty-epoch` command again. It leaves the new epoch alone (`nothing to do`) and sends only the VRF and fee transactions that are still missing. It does not print `class D now runs on ...` this time, so use the `currentEpoch` check in the next bullet.
  - **Anything else** (the closed epoch has sales or is not `5`, the new epoch already has sales, or the re-run stops with an error again): do not start the class; run verify-epoch and ask Wei Wei.
- Class D then runs on **epoch 3**, and sections 4-7 below already say 3. Check it now: `cast call $V 'currentEpoch()(uint256)' --rpc-url $R` must print `3`. If 3b showed that epoch 2 had already been closed, it prints a different number, usually 4, matching harden's `class D now runs on A epoch N` line. Then that number is class D's epoch. If step 3b' was not run, class D stays on epoch 2 (only if epoch 2 has 0 sales): use 2 instead of 3 in sections 4-7. The keeper commands carry `--close-early` either way (epoch 3 is younger than `epochDuration`; on epoch 2 the flag changes nothing).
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
  - **If a disclose fails.** The keeper prints a line starting `  ! disclose slot N (sale M) failed:` (or `| error: ... disclose slot ...` on its status line). This usually reads `pin bellwether-A-e3-sale-....json failed`, which means the Kleros IPFS upload service is down. Press Ctrl-C in the keeper terminal **at once** and write down the time of the keeper's `drawSample` line. Here is why. 10 min after `drawSample` (vault A's disclosure window) the keeper files the court cases even if some answers are still undisclosed. The court then sees each such sale as `NOT DISCLOSED`, and the policy rules that "not as promised" even when the answer was honest. Class D's r̂, the refunds and Sage's ENS record would all be wrong, and the ENS counters cannot be lowered. Stopping is safe: while nothing is filed, an answer can be disclosed later.
    - **If it is still less than 8 min after `drawSample`:** check the upload service with `curl -s -o /dev/null -w '%{http_code}\n' https://kleros-api.netlify.app/.netlify/functions/upload-to-ipfs`. It prints `405` when the service answers. If it does, restart the keeper with the 4.6 command and watch it. It discloses the missing slots first and then files. If any `! disclose` line appears again, press Ctrl-C again before the 10 min are up.
    - **Once 10 min have passed since `drawSample`, do NOT restart the keeper.** A keeper started after the window files straight away, before it tries to disclose, so undisclosed sales still go to court as `NOT DISCLOSED`. Leave it stopped, send nothing, and tell Wei Wei at once. She must choose between filing anyway (r̂ and ENS then overstate Sage's harm, and that must be said wherever the numbers are published) and holding class D back. Note: once the window has passed, anyone may call `fileDisputes`, so a stopped keeper cannot stop an outsider from filing. This is unlikely.
  - A ruling of 0 (refused) triggers `replaceRefused`: a spare is filed after a fee-pool top-up of 0.00081 ETH.
  - **If no sample 15 min after the VRF request** (the `next` line still reads `VRF request <id> pending`), Chainlink has not delivered the random number. Check the subscription (read-only):
    `S=51303945332969936018202199920133407561493878239523391368113686902525713857674 C=0x5CE8D5A2BC84beb22a398CCA51996F7930313D61 R=https://sepolia-rollup.arbitrum.io/rpc`
    `cast call $C 'pendingRequestExists(uint256)(bool)' $S --rpc-url $R` prints `true` while the request waits.
    `cast call $C 'getSubscription(uint256)(uint96,uint96,uint64,address,address[])' $S --rpc-url $R`: the 2nd line is the native balance in wei (0.005858 ETH on 4 Dec).
    - If that balance is below about 0.001 ETH, the request is waiting for funds: ask Wei Wei before topping it up. Do not use `packages/ops/scripts/vrf.ts` for it, because it also adds the other vaults back as consumers, which undoes 3b'.
    - Otherwise change nothing and leave the keeper running. It requests again by itself 24 h after the first request (`VRF_RETRY_AFTER`), about Sun 13:21 UTC. The court then needs about 75 min (rulings about 14:40), which leaves about 2 h for section 6 before the 17:00 deadline. The freeze (section 4) still holds until the epoch is released, so the fast-forward demo cannot run before then.
    - Tell Wei Wei at once. Escrow gate 1 ("Class D is done") then cannot be met before Sunday afternoon, which is after the escrow run's latest start (Sun 10:00 UTC), so they should decide early whether to drop the escrow run.
    - If the second request also gets no word, class D cannot be ruled before the deadline: the contract's last resort, `expire`, opens only 7 days after the holdback. Report it as it is, and update the docs as in "If class D is not ruled before the deadline" at the end of section 6.
- **Kleros:** the case pages are at `https://v2-testnet.kleros.builders/#/cases/<id>/overview`. The fork predicted ids 240-244, but other court-8 users may take ids first, so read them from the keeper log.
  - **Jurors must be drawn (outside bot, section 3b).** In class C the jurors were drawn about 9 min after filing. About 30 min after `fileDisputes`, read each case's stage (read-only): `cast call 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479 'disputes(uint256)(uint96,address,uint8,bool,uint256)' <id> --rpc-url https://sepolia-rollup.arbitrum.io/rpc`. The 3rd line is the stage: 0 evidence, 1 commit, 2 vote, 3 appeal, 4 execution. If it is still 0 more than 45 min after filing, or the keeper prints `#<id>: passPeriod not possible yet` on every tick, no jurors were drawn (the keeper's `lastError` stays null in that case, so do not rely on it). Send nothing, leave the keeper running (it moves the cases on by itself once jurors are drawn), and tell Wei Wei at once so they can contact the Kleros testnet operator. Also tell them that the escrow run uses the same court and bots and cannot pass its gate 1 until class D is done.
    **Self-draw fallback:** drawing jurors is a public Kleros step that anyone may run, paying only gas. If the bot is still not drawing 30 min after Wei Wei contacted the operator, and Wei Wei says go, check first (read-only): `(cd packages/ops && BELLWETHER_LIVE=1 npx tsx scripts/self-draw.ts --network arbitrumSepolia --dispute <class D case ids>)`. Then add `--send` and run it again each time it says so (about 4 runs over 5-10 min). It moves Kleros's draw phase on, waits for Kleros's own random number, draws the jurors for each case and puts the phase back. DEPLOYER pays only gas. When it prints `done`, or every listed case shows all 3 seats filled, the keeper moves the cases on by itself. If it says for over 30 min that the random number has not arrived, Kleros's random-number source is down too: stop. This helps only when the drawing bot is down. The Kleros AI juror account still has to vote. Try the read-only check once before 12:50 so you know it runs: `(cd packages/ops && BELLWETHER_LIVE=1 npx tsx scripts/self-draw.ts --network arbitrumSepolia --dispute 239)` should print `staking` with `0` cases waiting, then `done: no case is waiting for jurors. Send nothing.`
  - **If jurors are drawn but nobody votes,** each case ends with ruling 0 (refused). The keeper then files a spare case, at most 2, each costing 0.00081 ETH from DEPLOYER. If every case ends 0, the contract counts the epoch as fully not as promised and refunds every buyer in full (the fail-safe), even though no juror ruled. That is not a court measurement: do not sync ENS or publish r̂ without Wei Wei.
  - If jurors are still not drawn by Sun 6 Dec 13:00 UTC (even after the self-draw fallback), class D cannot be ruled and published before the deadline. Follow "If class D is not ruled before the deadline" at the end of section 6.
- **Look-alike Case files (final audit, round 2):** anyone can post evidence named "Case file" on a dispute, even **before** the dispute exists (ids are sequential and predictable). Right after `fileDisputes`, and then every 15 min while the cases are open, run `(cd packages/ops && npx tsx scripts/lookalike.ts --network arbitrumSepolia --dispute <ids>)` (read-only; the shared environment's `BELLWETHER_LIVE=1` is only the scripts' real-network guard). Do **not** pass `--from-block <filing block>`: the default start is vault A's deployment block, which also catches pre-posted forgeries. It now also catches homoglyph, zero-width, punctuation and leet names, and any item that quotes the genuine Case file's hash. It takes the genuine Case file from `packages/keeper/data/keeper-status.json`, never from the deployer's own notices, and lists every other non-owner evidence item to read. If it finds one, add `--send` inside the parentheses: the deployer posts a notice naming the forgery and the genuine Case file. Look-alikes already answered by a notice are not noticed again. verify-epoch (6.1) accepts these notices next to the Case file; it still fails on a second Case file or any other deployer item.
- **Appeal override (audit round 2):** if only one side funds an appeal, Kleros gives that side the ruling for free (`overridden`). In each appeal period (45 min; the losing side may fund only in the first half), the keeper checks every dispute on each tick. If another choice is funded and the jurors' ruling is not, it funds the jurors' ruling from DEPLOYER (about 0.0038 ETH, cap 0.005 ETH per case via `BELLWETHER_APPEAL_DEFENCE_CAP_WEI`). That forces a real new round. Its status line shows `| APPEAL: ...` for a defence or an alert. On any alert, check by hand: `(cd packages/ops && npx tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute <ids>)` (read-only; `--send` funds the defence from DEPLOYER if the keeper could not). After a defended appeal round, `--withdraw` takes back the deployer's contributions.

## 6. After the rulings: publish

Labels stay secret until `epochView(3)` is Ruled and all 5 disputes are ruled: before that, nothing that carries a label (`mode` or `cheatKind`) is committed or published.

Start this section only when all 5 disputes are ruled and the keeper's `next` line for A epoch 3 reads `done: Settled, released`: the refunds have been pushed to every buyer and the seller's remainder has been paid. At Ruled the refunds are not sent yet, so verify-epoch (item 1) would report failures that are not real; wait for Settled. If all 5 cases are ruled not as promised, every sale is refunded in full and nothing is left for the seller. The keeper still sends `release` (it pays the seller 0 and marks the epoch released), so the line reads `done: Settled, released` as usual. If the line stops at `done: Settled`, the keeper was started from older code: stop it and start it again once, and it sends the release. If instead all 5 cases are ruled as promised (liable 0), nobody is refunded: every refund is 0, the seller keeps the whole revenue, and verify-epoch still ends with `all checks passed` (a 0 refund is never sent, so it is not counted as left owed). That is a normal result: go on with items 1-2.

1. **Audit (read-only):**
   ```sh
   (cd packages/keeper && npx tsx scripts/verify-epoch.ts --network arbitrumSepolia --class A --epoch 3 \
     --receipts-dir ../buyers/data/receipts,../watchdog/data/receipts --from-block <FROM_BLOCK from 3b>)
   pnpm --filter @bellwether/keeper check:labels
   ```
   - verify-epoch must end with `all checks passed`. Its `store modes` line gives the cheat-kind counts for exactly the epoch's on-chain sales (item 4 uses it). It finds each seller record by buyer and payment nonce, as the keeper does, so a record whose epoch field stayed empty (the seller's one lookup right after payment failed; 2 of class C's 65 sales) is still matched and counted.
   - If a buy in 4.4 or 4.5 was charged but returned an error (section 4, "If the sales stop short"), the buyer holds no receipt for it. The receipt line then still passes, but it reads `(64/65); the other 1 was charged but not served ... sale index N`. That is expected: name those sales in the showcase section (item 3) and go on. If the receipt line FAILs, a sale is missing its receipt for some other reason: do not sync ENS; ask Wei Wei.
   - check:labels must report no label for an unruled dispute.
   - Audit round 2: `(cd packages/ops && npx tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute <ids>)` must exit 0. Exit 2 (`OVERRIDDEN`) means a ruling was decided by one-sided appeal funding, not by the jurors: the epoch is contaminated. Do not publish r-hat or sync ENS without Wei Wei.
     One exception, which is not contamination: anyone can pay the appeal fee for the jurors' own side alone, and Kleros then marks the ruling `OVERRIDDEN` even though nothing changed (the keeper's `APPEAL: ... OVERRIDE` alert also fires). So for each dispute it marks `OVERRIDDEN`, compare its `ruling N` with the juror votes: the dashboard's sale panel line `juror 0x..., voted ...`, or the Votes tab of the case page on the Kleros testnet site (1 = Not as promised, 2 = As promised). If every vote of that dispute chose the same answer as the ruling, the ruling is the jurors' own. Note that in the showcase section (item 3) and go on with item 2. If any vote differs, or the jurors tied or refused, it is a real override: stop and ask Wei Wei.
2. **ENS (Sepolia, ENS keeper key).** Only after verify-epoch passes: an epoch with foreign (outsider) sales or a forced court case is not a clean measurement (final-audit.md); if verify-epoch flags one, ask Wei Wei before syncing. After class D, vault A stays open: an outsider can buy one sale straight into A's next epoch without asking Sage, complain, and get a one-sale "not as promised" ruling (final-audit.md, residual risk 2). sync.ts counts every ruled epoch, so run it only this once for class D, and do not run it again later without Wei Wei. If such an epoch shows up on the site (Sage's page lists it, and the ENS check says the record differs from the vault), it is not a Bellwether run. If a judge asks, say so plainly.
   ```sh
   (cd packages/ens && npx tsx scripts/sync.ts --network sepolia --once --dry-run)   # shows the values it would write
   (cd packages/ens && npx tsx scripts/sync.ts --network sepolia --once)
   pnpm --filter @bellwether/ens lookup sage.bellwether.eth
   ```
   Expect `cases ruled 15`, `epochs ruled 3`, and `sales covered` = 215 + `salesCount` of the class D epoch (280 for 65 sales, 285 after the `--buy 10` fallback). The harm rate becomes (6 + liable) / (10 + decided), which is (6 + liable) / 15 when all 5 cases are ruled.
3. **Showcase:** add a "Class D: vault A epoch 3" section to `docs/showcase.md`, after the class C section and in the same format. Take every value from `packages/keeper/data/keeper-status.json` (A epoch 3):
   - for each dispute: the dispute, slot, sale, `mode` with `cheatKind`, written in the dashboard's words ("cheat (false statement)" for `falseClaim`, "cheat (wrong citation)" for `misattribution`, plain "honest" otherwise), and the ruling;
   - the court, file and evidence links;
   - the lifecycle txs (claim, randomness, sample, filing, finalize, distribute, release). The claim tx is the one exception: keeper-status.json does not record it, because the watchdog sends the claim, not the keeper. Copy it from `claim.tx` in the watchdog's note `packages/watchdog/data/notes/arbitrumSepolia-0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179-3.json` (the same file item 4 uses). If that field is `null` (for example, after a watchdog re-run), use the `claim: {"tx": ...}` line in the watchdog terminal (4.5);
   - the epoch's cheat-kind counts from verify-epoch;
   - the result line: liable/decided, r̂, the per-sale refund, and whether the juror agreed with each planted label.
4. **Web edits, ground truth and dashboard build.** The build copies these hand-written values into the site, so make them first:
   - Take the number of cheats (add up every `cheat/...` count) and the number of sales from verify-epoch's `store modes` line in item 1; all the counts on that line add up to the number of sales. Add that epoch to `PLANTED_TOTALS` in `packages/web/src/components/EpochView.tsx` as `{ cheats, sales }`. Do not count rows in `packages/seller/data/seller-arbitrumSepolia.jsonl` by hand: each sale also has an unserved row written before payment, and a row's epoch can be empty.
   - Update the Sage note (`DEMO_SELLER_NOTE` in `packages/web/src/components/SellerView.tsx`). Keep its first sentence ("On about 40% of sales ...") as it is. Replace everything after it with this template, filling in every number (none of the current numbers stay): "In its three epochs with sales it actually cheated on C of S sales (P%). The court judged D of the S sales, picked at random, and X of those D happened to be cheats. It ruled Y of them not as promised, so its record now reads R%, with a 95% interval of L% to H%. The true P% is inside that interval: a small sample can land above or below the true rate." Where each number comes from:
     - C = 91 + the class D cheat count from the first bullet (the seller store, also added to `PLANTED_TOTALS`). Not from ENS.
     - S = `sales covered` and D = `cases ruled`, both from the ENS lookup in item 2.
     - P = C / S as a whole percent.
     - X = 6 + the class D court cases (refused ones left out) whose planted label is cheat, from the showcase result line in item 3. Not from ENS, and not by counting `ground-truth.json`, which also lists refused cases.
     - Y = 6 + the class D cases the court ruled not as promised (item 3). If Y equals X, write "and the court agreed on each one, so its record now reads ..." instead of "It ruled Y of them not as promised, so ...".
     - R, L and H = the harm rate and 95% CI from the ENS lookup, as whole percents.
     - If P is outside L to H, write "The true P% falls outside that interval, which happens about 1 time in 20: a small sample can land above or below the true rate." Say that clause only once.
     - Do not write "first two epochs" or "first three epochs": class D's epoch number can be 2, 3 or 4 (section 3b).
   - Only if you have checked each of the watchdog's class D verdicts against its purchases' `mode` in the seller store (every `unsupported` is a cheat and every `supported` is honest): add the epoch to `WATCHDOG_KEY_CHECK` in `packages/web/src/lib/watchdog.ts` as `{ purchases, flagged }` (the number of purchases and of `unsupported` verdicts in its note). The site then says the answer key agrees with all its verdicts. If even one verdict disagrees, leave it out: the site then says nothing either way.
   - If the class D epoch's sales were sent without x402's web checkout, add it to the script-sent list in `packages/web/src/lib/chain.ts` (`salesDetail`).
   - **If harden (3b') was sent**, its last "after" lines show `smoke` and `B` with `consumer no` and `courtPending 0`, and no harden run printed `NOT RETIRED`: in `packages/web/src/lib/config.ts` replace `export const RETIRED_VAULTS = new Set<string>([]);` with `export const RETIRED_VAULTS = new Set<string>(["0x9d3e6724d53e875c08b9383958b5f6f05e97b7f9", "0x505dd72a254c5bd2d3375c558284b77b609b4734"]);` (the smoke vault and vault B). This is the site's half of item 5's README "Retired 5 Dec" edit. When you check the new build below, also open http://127.0.0.1:3150/bellwether/seller/atlas.bellwether.eth/ (the note under the record must say "retired on 5 Dec") and vault B's epoch 1 page (the "Retired on 5 Dec" box). Vault B's epoch 0 page and its home-page card must say "was set to audit every epoch", not "audits every epoch". If harden was not sent, or smoke or B showed `courtPending` above 0 or a `NOT RETIRED` line, leave the set empty, skip item 5's "retired" README edits, and tell Wei Wei. After harden, do not run `packages/ens/scripts/update-context.ts`: it would write "Every batch is audited" onto atlas.bellwether.eth.
   - **Check who voted in each class D case** (this works on the running dashboard; no build needed). Open http://127.0.0.1:3150/bellwether/epoch/?vault=0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179&n=3, click each case in the sample table, and look under the votes. The panel lists every juror's address. It says "holding all N seats on this case" only when 0x2453…d8C6 cast every vote. Any other address means another juror took a seat. You can also read the votes on `https://v2-testnet.kleros.builders/#/cases/<id>/overview`.
   - **If 0x2453…d8C6 cast every class D vote:** change the case range and date to the new last case id and date (for example "cases 226 to 244 (our runs on 3 and 5 Dec, UTC)") in these places: "cases 226 to 239 (our runs on 3 Dec, UTC)" in `packages/web/src/app/mechanism/page.tsx` (Honest limits, "One testnet juror"), the `TESTNET_JUROR` comment in `packages/web/src/lib/config.ts`, and "226-239" in README.md (the "As of" line, the Kleros cases row in "What is live", the "Testnet AI juror" bullet and Honest limits) and docs/submission.md.
   - **If any other juror voted:** the class D page's sample line changes by itself to "The Kleros testnet jurors agreed …", and each case panel lists its jurors. Every hand-written claim that one AI juror cast every vote or held all three seats must then be limited to cases 226-239, with a sentence naming who else voted in class D. These places are: `packages/web/src/components/Home.tsx` (the "Cases ruled" counter's sub-line); `packages/web/src/app/mechanism/page.tsx` (the "Jurors (here, one AI juror account …)" sentence, the "in this demo one testnet AI juror held all three" sentence and the "One testnet juror" item); the `TESTNET_JUROR` comment in `config.ts`; README.md (the "As of" line, the sentence under the Results heading, the "Juror (one account, all 3 seats)" column title and its note, the "Testnet AI juror" bullet and Honest limits); TESTING.md step 1 (the sample-table bullet) and step 2 (the Voting tab); docs/submission.md; and docs/live-demo.md ("A single AI juror?"). Ask Wei Wei before publishing if unsure.
   - Footer: in `packages/web/src/app/layout.tsx` change "Written by hand from our 3 and 4 Dec runs" to "Written by hand from our 3 to 5 Dec runs", and make the same change in TESTING.md's step 1 intro ("Some notes were written by hand from our 3 and 4 Dec runs" becomes "... from our 3 to 5 Dec runs").
   ```sh
   pnpm --filter @bellwether/web ground-truth      # gated on chain: only Ruled/Settled epochs with ruled disputes
   ```
   - Check that `packages/web/public/ground-truth.json` now holds A epoch 3, with `kind` (`misattribution` or `falseClaim`) on each cheat case. (keeper-status.json calls the same field `cheatKind`; the generator renames it.)
   - Then build the dashboard: `FEATURED_EPOCH=A:1 NEXT_PUBLIC_BASE_PATH=/bellwether pnpm --filter @bellwether/web build`. The prebuild re-runs sync-data, which picks up the published watchdog note `packages/watchdog/data/notes/arbitrumSepolia-0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179-3.json`, and ground-truth. `FEATURED_EPOCH=A:1` keeps class C (vault A epoch 1, the epoch with the Uniswap conversions) as the home page's top banner ("Open this epoch →") and its first, wide card. TESTING step 1, docs/live-demo.md and the video script in docs/submission.md all walk through class C that way. Without it, the build puts class D in the banner and on the wide card, because it is now the latest epoch the watchdog claimed. The sync-data line of the build log should end with `featured 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179 epoch 1` (not `featured by rule`). With class D added, the cards below the wide one are vault A epoch 0 and class D side by side, then vault B epoch 0 across the full width; item 5 updates TESTING step 1's card sentence to match. (If you would rather feature class D, build with `FEATURED_EPOCH=A:3` instead. Then item 5 must also rewrite TESTING step 1's "wide card" and "'Open this epoch →' in the banner" sentences (class C is then reached with "Open Sage Research API, epoch 1 →" on its smaller card), and the video script's "Click the vault A epoch 1 card".) The gh-pages branch needs a `.nojekyll` file at its root (the `_next/` folder is otherwise dropped); `public/.nojekyll` now puts it in `out/`.
   - Check the new build on this machine before anything goes public. The dashboard server (port 3150, `packages/web/scripts/serve.mjs`) serves `packages/web/out` straight from disk, so it needs no restart. Open http://127.0.0.1:3150/bellwether/ (hard refresh) and check that vault A epoch 3 appears with its rulings and its planted-cheat note, that the banner at the top still describes vault A epoch 1 (80% back, 61 buyers, cases #235-#239) and its "Open this epoch →" opens that epoch, and that Sage's page shows the new note. If the server is not running, start it in a second terminal with `NEXT_PUBLIC_BASE_PATH=/bellwether pnpm --filter @bellwether/web serve`. If something is wrong, fix it and rebuild before going on.
5. **Update the numbers written by hand in the docs.** README.md (the "As of" line at the top; in "What is live", the Kleros cases row (add links for the class D cases), the ENS row, including its parenthetical sum of the overall totals (Sage's cases and USDC, Atlas's 3 cases and the smoke vault's 1 case and 0.06 USDC), and the ENS writer row's "latest Sage write" link (replace `0x2aeb…e651` and its URL with the Sepolia tx that item 2's sync printed after `✓ sage.bellwether.eth: wrote`; it is also the `"tx"` of sage.bellwether.eth in `packages/ens/data/ens-status.json`; keep the short form, first 4 and last 4 hex digits after `0x`, as the link text); in Results, the opening "All 14 cases were decided by one testnet AI juror account", the table, the "In total" line and "One AI juror account on 14 cases"; Honest limits, "Every vote in cases 226-239"), TESTING.md (the date line at the top, step 1's home counters, cards, Sage record and buyer lookup, step 3's ENS values, step 4's Sage line and its "Optional flags" sentence "`--max-harm-rate 0.7` raises the buyer's limit above Sage's 0.60"), docs/submission.md and docs/live-demo.md quote the totals from before class D (14 cases, 278 sales, 2.30 USDC, 213 wallets) and Sage's old record (0.60, 0.31-0.84, 10 cases, 2.24 USDC, 215 sales). Replace them with what the new build at http://127.0.0.1:3150/bellwether/ (item 4), `pnpm --filter @bellwether/ens lookup sage.bellwether.eth` and `pnpm --filter @bellwether/ens guard:rehearse --network sepolia` now show. Add a class D row to the README Results table (with its dashboard link) and a class D card to TESTING step 1. Keep the line that one testnet AI juror account held all 3 seats only if item 4's check found 0x2453…d8C6 in every class D seat; otherwise reword it everywhere item 4 lists. If Sage's new rate is above 0.70 (5 of 5 not as promised gives 0.73), "drag to 0.70: Pays" in TESTING step 1 and docs/live-demo.md and `--max-harm-rate 0.7` in TESTING step 4 no longer hold: use 0.80 instead. Change the README and TESTING juror lines ("All 14 cases", "on 14 cases", "cases 226-239") only under the same condition as the juror check in item 4: if another account voted in a class D case, keep them and add a sentence naming who voted in the class D cases. In README's Results intro, replace "Class D is the live run on Sat 5 Dec on a later epoch of vault A; its row is added once it is ruled." with "Class D is vault A's epoch 3 (Sat 5 Dec); vault A's epoch 2 was closed with no sales." (use the real epoch numbers from 3b'). Update the README class C sentence after the Results table with the new totals and record. If item 4 filled `RETIRED_VAULTS`, also mark the smoke vault and vault B as retired in README "What is live". In the smoke row, replace `in no ENS record)` with `in no ENS record; retired 5 Dec, see below)`. In the vault B row, replace `(audit route, k = 3)` with `(audit route, k = 3; retired 5 Dec, see below)`. Under the table, add this line: "Retired 5 Dec: before class D, the smoke vault and vault B were taken off the shared Chainlink VRF subscription and their court-fee pools were withdrawn, so outsiders could not force court cases on them (`[final-audit.md](docs/security/final-audit.md)`, F1). They can no longer send an epoch to court. A sale paid into either one now would be refunded in full, 7 days after its holdback ends. Their epoch 0 results below are unchanged." Do not run harden `--restore` to undo this. Then run `grep -rn --exclude-dir=generated '14 cases\|14 real\|226-239\|226 to 239\|fourteen\|3 and 4 Dec' README.md TESTING.md docs/submission.md docs/live-demo.md packages/web/src` and fix each hit that class D has made wrong. Leave hits that are still true history as they are, such as night 1's "cases 226-234".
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

**If class D is not ruled before the deadline.** The docs must not keep promising a result. With Wei Wei, make these edits (<N> is class D's epoch, from 3b'):
- `README.md`, the paragraph just before the Results table: replace "Class D is the live run on Sat 5 Dec on a later epoch of vault A; its row is added once it is ruled." with "Class D, a live run on vault A epoch <N> on Sat 5 Dec, was not ruled before the deadline (<one-line reason>), so it has no row."
- `TESTING.md`, "Names used below": replace "class D = the live run on Sat 5 Dec, on a later epoch of vault A" with "class D = the live run on Sat 5 Dec on vault A epoch <N>, not ruled before the deadline".
- `TESTING.md`, opening paragraph: replace "The plan for Saturday is to close vault A's epoch 2 with no sales (the site then says "Closed with no sales") and run class D on epoch 3." with "On Saturday class D ran on vault A epoch <N> but was not ruled before the deadline (<one-line reason>), so Sage's record does not include it." Keep the next sentence ("During and after class D, several values here change ..."): the dashboard reads the chain live, so class D's sales still change its counters.

If class D never started, write "did not run (<one-line reason>)" in the same three places instead. Do not touch the totals or Sage's record anywhere. Do not commit `keeper-status.json`, `ground-truth.json` or anything else that carries a label: class D's labels stay secret while its cases are unruled. Commit only these doc edits, then push as in item 6 (never force-push).

## 7. Optional: ENS-guarded buyer round (not run)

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
