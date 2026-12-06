# @bellwether/ffwd: the fast-forward demo (NOT Kleros)

**This is not a Kleros court.** The fast-forward demo is a separate BellwetherVault, **"Sage Research API ffwd"**.
Its arbitrator is `MockArbitrator`, and a **Claude juror bot** rules its disputes, so a judge can watch the whole
loop (sales, audit, sample, case files, rulings, refunds) in minutes rather than the hour or more that each real Kleros case takes on the testnet (a mainnet Kleros court usually takes days). Every real
case stays on Kleros court 8 (vaults smoke, A and B in `packages/ops`). The names, log lines, the deployments file
and the rulings file all say "FAST-FORWARD (not Kleros)".

| piece | what it is |
|---|---|
| `MockArbitrator` | `packages/contracts/src/mocks/MockArbitrator.sol`. Its ABI and bytecode are pinned in `abi/`. Owner = DEPLOYER, `arbitrationCost` = 1 gwei, owner-only `giveRuling`. |
| vault "Sage Research API ffwd" | the same `BellwetherVault` bytecode as the ops vaults (`packages/ops/abi`). Seller and signer use `SELLER_A_PK`, so it is the same seller agent as vault A. epochDuration 120 s, holdback 300 s, disclosureWindow 60 s, k = 3, spares = 1, auditBps 10000 (every epoch is audited). It uses template 205 and the ops VRF subscription. |
| `FfwdEvidenceModule` | `contracts/FfwdEvidenceModule.sol`: the same `submitEvidence` / `Evidence` ABI as Kleros' EvidenceModule, with its own id space (see below). |
| Claude juror | `lib/juror.ts`. It reads the dispute's "Case file" from the Evidence logs and rules under `packages/template/policy.md` (verbatim), using `claude-haiku-5-5` at low effort. It can only rule 1 or 2 (validated output, never 0), then calls `giveRuling` as the DEPLOYER. |
| sales | `data/ffwd-sales.json`: six class-A showcase answers (3 honest, 3 cheats), re-signed as "Sage Research API ffwd" (`scripts/build-sales.ts`). |

## Run it

```
pnpm --filter @bellwether/ffwd run:fork                    # fresh anvil fork on :8553, whole loop, ~15 s
BELLWETHER_LIVE=1 pnpm --filter @bellwether/ffwd run:live  # Arbitrum Sepolia, whole loop, ~12-14 min
pnpm --filter @bellwether/ffwd test && pnpm --filter @bellwether/ffwd typecheck
pnpm --filter @bellwether/ffwd estimate                    # real-network ETH from the fork gas log (eth_call only)
```

The fork and live runs are for the operator: they need the project's key files and an Anthropic API key for the Claude juror. Without them, the `test` and `typecheck` line runs offline.

`scripts/run.sh fork|live` is the one command. It runs `scripts/demo.ts`, which is idempotent and resumable.
State lives in `state/<network>.json` and addresses in `deployments/<network>.json`, so rerunning after an error
picks up where it stopped. One run is one vault epoch:

1. Deploy once: MockArbitrator, FfwdEvidenceModule and the vault, then `setTemplateId(205)` and `addConsumer`. Top up the fee pool to (k + spares) × 1 gwei, and top up gas for seller A and the facilitator to 0.0005 ETH if either is below 0.0002 ETH.
2. 6 sales. The deployer sends each buyer (HD index 5000+i) 0.02 USDC. Each buyer signs an EIP-3009 authorization, and the facilitator calls `settleX402`. This is the ops settle path.
3. The seller commits the signed-response Merkle root. The response files are pinned (Kleros pinning on the real network, stub CIDs with `--no-pin` on a fork). The seller then closes the epoch.
4. `requestRandomness` waits for `closedAt + COMMIT_GRACE` (10 min, a vault constant), then Chainlink VRF v2.5 runs. On a fork the script advances time and impersonates the coordinator.
5. `drawSample` runs, the seller discloses all 4 drawn slots, and `fileDisputes` opens 3 disputes on MockArbitrator.
6. One "Case file: sale N of 6" per dispute. It is built by `packages/ops/lib/flow.ts caseFileEvidence`, the same builder the court-8 cases use.
7. The Claude juror rules each dispute and appends its justification to `data/ffwd-rulings.json` (`data/ffwd-rulings-fork.json` on a fork).
8. `finalize`, `distribute`, `release`. Every buyer gets `0.02 × liable / decided` back, and the seller keeps the rest.

Options: `--juror external` makes the demo wait while a separate bot rules (`pnpm --filter @bellwether/ffwd juror --network X --loop 5`). `--evidence kleros` sends the case files to the shared Kleros EvidenceModule instead. `--until <step>` stops after a step.

## Why the ffwd case files do not go to Kleros' EvidenceModule by default

MockArbitrator numbers its disputes 0, 1, 2, ..., and the vault uses the dispute id as `externalDisputeID`. The
Kleros testnet EvidenceModule is shared by every arbitrable, and other projects' cases already have evidence under
small external ids. On 3 Dec 2026, ids 4, 6, 24 and 27-49 had evidence (read-only `getLogs`). The Kleros UI shows
evidence by external id, so ffwd case files sent there would appear inside unrelated real Kleros cases.
`FfwdEvidenceModule` keeps them apart. The juror reads both modules and accepts an item only when all of these hold:

- the submitter is the DEPLOYER (the keeper),
- the name starts with "Case file:",
- it names this vault, this buyer, this nonce and the case page's responseHash.

A fork run with `--evidence kleros` showed the filter working. It ignored a stranger's evidence on id 4 and ruled from ours.

## Safety

- Keys come only from `packages/ops/lib/keys.ts`. They are never printed, and never reach the model.
- Case files, answers and excerpts are untrusted data. They are fenced in `<case_file>` / `<case_page>` (an injected closing tag is neutralized), and the system prompt tells the model to ignore any instruction inside them.
- The verdict must match the schema `{ruling: 1|2, justification}` and pass `parseVerdict`. If 3 attempts fail, the bot throws and gives no ruling, so it never sends ruling 0.
- A dispute whose case page says "not disclosed" is ruled 1 by the policy rule, without a model call.
- `--network arbitrumSepolia` needs `BELLWETHER_LIVE=1`, which is the ops guard.
