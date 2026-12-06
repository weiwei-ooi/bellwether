# @bellwether/ops

Scripts that deploy and drive the night-1 Kleros court-8 cases. Every script is idempotent and resumable
(state in `state/<network>-<class>.json`, addresses in `deployments/<network>.json`). `--network fork` (default)
talks to anvil on :8545; `--network arbitrumSepolia` also needs `BELLWETHER_LIVE=1` in the environment.
Keys come only from the secrets directory (`BELLWETHER_SECRETS_DIR`, default `secrets/` at the repo root, gitignored; files `testnet-deployer.env`, `bellwether-keys.env`);
scripts print addresses, never key values.

```
pnpm keys [--network X]                      # create bellwether-keys.env once; print addresses (+ balances)
forge build && tsx scripts/deploy.ts --refresh-abi   # pin the vault ABI/bytecode the scripts use (abi/)
tsx scripts/deploy.ts      --network X       # VRF subscription (vrfSubId is immutable) + 3 vaults
tsx scripts/vrf.ts         --network X       # fund sub to 0.006 ETH, addConsumer x3
tsx scripts/template.ts    --network X       # register template (policyURI must equal cids.json), setTemplateId x3
tsx scripts/fund-fees.ts   --network X       # fee pools (smoke, B), watchdog bond (A), facilitator + seller gas
tsx scripts/run-class.ts   --network X --class smoke|A|B   # sales -> root -> pins -> close -> (claim) -> VRF
                                             #   -> sample -> disclose -> fileDisputes -> Case file evidence -> showcase table
tsx scripts/check-case.ts  --network X --class C            # render the filed cases as the court UI does
tsx scripts/watch.ts       --network X [--loop 300]         # executeRuling/passPeriod, replaceRefused, finalize,
                                                            #   distribute(50), release
tsx scripts/estimate.ts                                     # real-run ETH from the fork gas log (+ L1 data via NodeInterface)
```

Fork rehearsal: `anvil --fork-url https://sepolia-rollup.arbitrum.io/rpc --base-fee 20000000 --gas-price 20000000
--no-priority-fee`, then the same commands with `run-class --no-pin [--real-pin <i>]` and
`watch --simulate-rulings [--refuse <disputeId>]`. On the fork the scripts stub ArbSys (0x64) for the VRF
coordinator and impersonate the coordinator (fixed word) and KlerosCore (`rule`).
Since w1 (docs/security/w1-review.md): `requestRandomness` needs `closedAt + COMMIT_GRACE` (10 min) and, without a
claim, `holdbackEnd`; run-class waits for that (fork: advances time; real network: waits within `--wait-vrf`,
else exits and resumes). The audit-route vaults (smoke, B) use a 15-minute holdback for this reason.
`commitResponses` takes the epoch id; `disclose` is sent by the seller account (seller- or signer-only).
The showcase table goes to `docs/showcase.md` for the real network and `state/showcase-fork.md` for the fork.
Evidence: every filed dispute (primary, or spare via `replaceRefused` in watch.ts) gets exactly ONE item, the
self-contained "Case file: sale <i> of <n>" (`showcase/src/format.ts` `buildCaseFileEvidence`, built in `lib/flow.ts`
from the hash-checked response bytes, its excerpt file and the vault's sale record), submitted right after filing.

Shared lifecycle (since w2): `lib/lifecycle.ts` holds the epoch steps that `run-class.ts`, `watch.ts` and
`packages/keeper` all use: `settleSales` (x402 exact -> `settleX402`), `requestRandomness`/`fulfilOnFork`,
`followDispute` (passPeriod/executeRuling or fork-simulated `rule`), `progressCourt` (replaceRefused with a
capped fee-pool top-up: `watch.ts --max-topup <wei>`, default 0.005 ETH), `finalizeEpoch`, `distributeAll`,
`releaseEpoch`. `lib/flow.ts` `buildCaseFile`/`submitCaseFile` build and submit the Case file from any source,
night-1 showcase files or the seller store. `submitEvidence`/`syncFiled` take an optional persist callback.
For a throwaway fork rehearsal, `BELLWETHER_STATE_DIR` and `BELLWETHER_DEPLOYMENTS_DIR` redirect state, gas log
and deployments. Never set them for real runs.
