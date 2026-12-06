# @bellwether/keeper

One loop over every vault in `packages/ops/deployments/<network>.json` and every epoch of each vault. For each
epoch the pure planner (`src/plan.ts`) picks the next step from chain state and the seller store; the executor
(`src/keeper.ts`) runs it through the shared ops helpers (`packages/ops/lib/lifecycle.ts` and `flow.ts`, the
same code `run-class.ts` and `watch.ts` use), re-reads the chain, and repeats until the epoch waits or is done.
It is idempotent and resumable, since chain state comes first and then `data/keeper-state-<network>.json`. An
error in one vault or epoch is recorded and the loop goes on.

| state | step (sender) |
|---|---|
| Open, at least `--min-sales`, store has records | `commitResponses(e, root)` from the seller store (seller key), within `--commit-lead` of the close or when due |
| Open, due (or `--close-early` with n >= k) | `closeEpoch` (seller key) |
| Closed, root changed, before `closedAt + COMMIT_GRACE` | re-commit |
| Closed, allowed (`closedAt + COMMIT_GRACE`, `holdbackEnd` without a claim) | `requestRandomness` (deployer), retried after `VRF_RETRY_AFTER` |
| word set, no claim, not audited, holdback over | `release` |
| word set, claimed or audited | `drawSample` -> `disclose` every drawn slot the store has (pins the bytes via `showcase/src/ipfs.ts`, checks the store's receipt recovers to the vault signer, proof from the store tree; seller key) -> `fileDisputes` once all primaries are disclosed or the window is over (fee pool topped up if short, capped) -> one **Case file** evidence per dispute right away |
| InCourt | Kleros `passPeriod`/`executeRuling` when due; `replaceRefused` for a ruling-0 primary (fee pool topped up from the deployer when the claim bond does not cover the spare, `--max-topup` per epoch) + the spare's Case file; `finalize` |
| Ruled / Settled | `distribute(e, 50)` until Settled; `release` of the seller remainder; `claimOwed` retry for keys the keeper holds (watchdog), other owed buyers listed |
| Closed/InCourt past `COURT_TIMEOUT` / `VRF_TIMEOUT` | `expire` |

The Case file is `showcase/src/format.ts` `buildCaseFileEvidence`, built by `ops/lib/flow.ts` `buildCaseFile` (shared
with the night-1 path) from the hash-checked response bytes in the seller store, the CID disclosed on chain, the
vault's sale record, and the excerpt from `showcase/data/question-pool.json` by `questionId`. An honest
response gets the `correct` section and a cheat gets the `wrong` one. It is checked against the citation inside
the bytes, and a mismatch is an error. The honest/cheat label never enters the evidence.

**Night-1 epochs** are the ones listed in `packages/ops/state/<deployments>-<class>.json`. The keeper only
follows them: rulings, spares (night-1 Case file from the showcase files), finalize, distribute and release. It
never commits, discloses or files them. On their own network it updates those ops state files and
`docs/showcase.md`, like `watch.ts`. A fork run keeps a private copy.

**Status:** `data/keeper-status.json` (real network) or `data/keeper-status-<fork>-<deployments>.json`. For each
vault: the current epoch and fee pool. For each epoch: status, sales, revenue, the sample (primary and spares), the
disputes (court link, filing and evidence tx links, ruling, the store's mode), the harm rate, refunds (paid out,
per sale, tx links), release, fee top-ups, owed buyers, every keeper tx with a link, the next step and the last error.

```
# real network (project keys). Class C held vault A's open epoch until all buyers had paid (see note below)
BELLWETHER_LIVE=1 NODE_USE_ENV_PROXY=1 tsx src/main.ts --network arbitrumSepolia --loop 60 --min-sales A:60
# fork rehearsal against the real deployments (anvil on :8552)
FORK_RPC_URL=http://127.0.0.1:8552 tsx src/main.ts --network fork --deployments arbitrumSepolia --once --no-pin \
  [--store-dir <dir>] [--simulate-vrf] [--simulate-rulings] [--refuse <disputeId,...>]
FORK_RPC_URL=http://127.0.0.1:8552 tsx scripts/fake-store.ts --network fork --deployments arbitrumSepolia --class A --count 10
FORK_RPC_URL=http://127.0.0.1:8552 tsx scripts/fork-e2e.ts --fresh     # full state machine, asserts, ~4 min
pnpm test                                                               # planner + store/Case-file unit tests
E2E_CONCURRENCY=1 E2E_ANVIL_ARGS="--timeout 20000 --retries 15 --fork-retry-backoff 1000" \
  bash scripts/e2e-agents-fork.sh   # ALL agents on one fresh fork (facilitator, seller, buyers, watchdog, keeper, ffwd); the settings avoid RPC stalls
tsx scripts/verify-epoch.ts --network X [--deployments arbitrumSepolia] --class A --epoch 1 \
  [--store-dir DIR] [--receipts-dir D1,D2] [--from-block N]          # read-only audit: sales/store/receipts, Case files, refunds
```

Note: vault A's epoch 1 opened when night-1 closed it (3 Dec, 19:12 UTC), so its `epochDuration` was already
over when class C ran. Anyone, including a keeper without `--min-sales`, could close it at its first sale.
