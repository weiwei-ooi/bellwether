// Exported from the Claude Code session that built Bellwether (workflow run wf_d2d761cb-0ca).
// Workflow: uniswap-refunds-build. First run: 2026-12-04 01:08 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'uniswap-refunds-build',
  description: 'Implement BellwetherRefundConverter (Uniswap v4) per docs/spec/uniswap-refunds.md: build + fork tests, adversarial review, fixes, live deploy and demo conversions, dashboard, FEEDBACK.md',
  phases: [
    { title: 'Build', detail: 'contract, fork tests, convert-refunds.ts, watchdog ENS preference' },
    { title: 'Review', detail: 'security and correctness, two lenses' },
    { title: 'Fix', detail: 'apply confirmed findings' },
    { title: 'Live', detail: 'pool, converter, 5 conversions + 1 fallback on Arbitrum Sepolia' },
    { title: 'Show', detail: 'dashboard, README pointers, FEEDBACK.md, verify' },
  ],
}
const COMMON = `
Repo /home/user/bellwether (Bellwether; ETHGlobal Agentic Markets, deadline Sun 6 Dec 17:00 UTC). THE SPEC: docs/spec/uniswap-refunds.md (read fully; it also cites the prototype at /tmp/claude-0/-home-user/fdd16d72-0911-5965-b605-8fd041d93e91/scratchpad/rc-proto/). Also read README.md, docs/spec/vault-v0.md, packages/README-agents.md, docs/security/night2-review.md.
Toolchain: Foundry 1.5.1 at /tmp/claude-0/foundry-bin (add to PATH), solc 0.8.30 offline (~/.svm), forks via anvil --fork-url https://sepolia-rollup.arbitrum.io/rpc on ports 8600-8699. Node: NODE_USE_ENV_PROXY=1; real-network scripts require BELLWETHER_LIVE=1 (follow the existing ops/keeper conventions in packages/ops/lib: keys, config, chain, pin; ensureExtraKeys for a new relayer key).
HARD RULES:
- Secrets in /mnt/project-files/hackathon/secrets/ (*.env): never print, cat, copy or commit; scripts load them. Keys never enter your context or logs.
- Do not modify the deployed vault contract source semantics (packages/contracts/src/BellwetherVault.sol) or the keeper/facilitator/seller x402 path. The converter sits beside the vaults.
- Commit only the files you change with 'git commit <paths> -m ...' ending with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
  Do not push.
- ETH budget: the deployer 0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9 must keep at least 0.009 ETH on Arbitrum Sepolia (reserved for Saturday's court class). Check before any live step; stop and report if a step would breach it.
- Never commit planted labels for epochs not yet ruled (all current epochs are ruled).
- 4 CPUs: no parallel heavy builds; stop anvil/servers you start.
`
phase('Build')
const build = await agent(COMMON + `
TASK (Build, fork only — no real transactions):
1. Implement BellwetherRefundConverter in packages/contracts/src/uniswap/ per the spec (no owner, no standing allowances, EIP-3009 ReceiveWithAuthorization with the order-hash nonce, refundOf recomputed from vault state, per-order isolation in convertBatch, PoolManager unlock/swap/sync/settle/take, native ETH or WETH9 payout, fallback returns USDC in the same tx with ConversionFellBack, slippage minOut signed by the buyer). Use v4-core 1.0.2 types (vendor them as the repo does with other libs; check packages/contracts/setup-libs.sh and foundry.toml remappings; GitHub release tarballs/codeload work through the proxy, npm too).
2. Foundry tests: unit tests with mocks AND fork tests against the real PoolManager on Arbitrum Sepolia and live vault A (class C refunds), incl. pool init+seed in the test, success to ETH, success to WETH, receiver rejecting ETH, slippage fallback, wrong vault/sale, replayed authorization, front-run of receiveWithAuthorization by a third party, batch with one bad order, reentrancy from the payee. All existing contract tests must still pass (forge test).
3. Scripts: packages/uniswap (new workspace package @bellwether/uniswap) with: pool.ts (create + seed the USDC/WETH9 fee-100 ts-1 pool at the Chainlink ETH/USD price, explicit gas limits per the spec's gotcha; idempotent), deploy.ts (converter), sign-order.ts / convert-refunds.ts (buyer kit: reads preference from ENSIP-31 record if the buyer has a name, else a config file; quotes via v4 Quoter; refuses to sign if > 5% worse than Chainlink; relayer submits convertBatch), all with --fork and live modes, state in packages/uniswap/state/<network>.json. Vitest unit tests for encoding and the order hash (must match Solidity).
4. Watchdog ENS name: per the spec's open question 2, prepare (fork-rehearsed, not live) a script to register watchdog.bellwether.eth with an ENSIP-31 refund preference (ETH), reusing packages/ens setup-lib patterns. Note the exact gas.
5. Run a full fork rehearsal end to end (pool, deploy, sign, convert 5 class C buyers + 1 fallback) and record the outputs.
Commit. Return: files, test counts, fork rehearsal output (gas per step, effective prices), and anything that deviates from the spec.`, { label: 'build:converter', phase: 'Build' })

phase('Review')
const FINDINGS = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: {
  title: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] }, file: { type: 'string' },
  scenario: { type: 'string' }, poc: { type: 'string', description: 'how you reproduced it (test path) or why it is reachable' }, fix: { type: 'string' } },
  required: ['title', 'severity', 'file', 'scenario', 'poc', 'fix'] } } }, required: ['findings'] }
const LENSES = [
  'Fund safety and authorization: can anyone take another buyer\'s refund or the converter\'s balance, redirect a payout, swap at a bad price, grief a batch, replay or front-run the EIP-3009 authorization, exploit unlock callback reentrancy, native ETH sends, WETH unwrap, rounding in refundOf vs what the vault actually paid (Refund events, owed/claimOwed path, zero refunds, fail-safe epochs), fee-on-transfer or USDC blacklist behaviour.',
  'Integration correctness: v4 delta accounting (sync/settle/take order, currency ordering, zeroForOne, sqrtPriceLimit), pool key and id, Quoter usage, Chainlink staleness and decimals, signature/hash parity between TS and Solidity, script idempotency and failure resume, gas/L1 fee assumptions, and whether the fork tests really exercise the live contracts.',
]
const reviews = await parallel(LENSES.map((l, i) => () => agent(COMMON + `
Builder report: <r>${build}</r>
TASK: adversarial review of the new converter code and scripts. Lens: ${l}
Reproduce each finding with a Foundry or vitest PoC in a scratch copy (/tmp/claude-0/uni-review/${i}/), never editing the repo. Only real defects.`, { label: `review:${i}`, phase: 'Review', schema: FINDINGS })))
const findings = reviews.filter(Boolean).flatMap(r => r.findings)
log(`${findings.length} review findings`)

phase('Fix')
const fix = findings.length ? await agent(COMMON + `
Findings: ${JSON.stringify(findings, null, 1)}
TASK: verify each (reproduce), fix the real ones with regression tests, re-run forge test and package tests, re-run the fork rehearsal, write docs/security/uniswap-review.md (each finding: status and reason). Commit. Return per-finding status.`, { label: 'fix:review', phase: 'Fix' }) : 'no findings'

phase('Live')
const live = await agent(COMMON + `
Build: <r>${String(build).slice(0, 4000)}</r>
Fixes: <r>${String(fix).slice(0, 4000)}</r>
TASK (Live on Arbitrum Sepolia, real transactions allowed within the ETH budget): check balances first. Then: create and seed the pool (if still uninitialized; otherwise follow the spec's fallback), deploy the converter, fund a new relayer key minimally (ensureExtraKeys pattern; tiny ETH from the deployer), then convert the refunds of 5 class C buyers (vault A epoch 1; pick buyers by index from the buyers package's derivation, and they must not have spent the refund — check balances) to ETH, plus 1 deliberate fallback (e.g. a minOut that cannot be met) that returns USDC. Also run the watchdog.bellwether.eth ENSIP-31 registration on Sepolia (ENS keeper/deployer key per packages/ens conventions; check Sepolia ETH first) and convert the watchdog's class C refund using its ENS preference. Record every tx in packages/uniswap/state/arbitrumSepolia.json and a human-readable docs/uniswap-demo.md (tx links, effective price vs Chainlink). Commit. Return the tx links, ETH spent, remaining deployer ETH.`, { label: 'live:convert', phase: 'Live' })

phase('Show')
const show = await agent(COMMON + `
Live results: <r>${live}</r>
TASK:
1. Dashboard (packages/web): on epoch views, ring/mark dots whose refund was converted via Uniswap (read ConversionExecuted / ConversionFellBack events from the converter, address from packages/uniswap/state), side-panel line "refund taken as X ETH via Uniswap v4 (pool …), effective price vs Chainlink", buyer lookup /me shows conversions, mechanism page gets a short "Refund in your asset (Uniswap v4)" section. Read everything live from chain. Keep typecheck/tests/axe clean; Playwright check at 375 and 1440, light/dark.
2. README.md: a "Uniswap" section pointing to the exact contract files and line ranges (converter swap path, fallback, order hash) and the live txs; keep the rest intact.
3. FEEDBACK.md at repo root per the Uniswap prize (honest developer feedback: docs gaps found, e.g. ReservesLens has no code, UR version struct mismatch, initializePool try/catch swallowing failure, testnet pool state; what worked well). Leave a line for Wei Wei to add the feedback form link.
4. Rebuild the static site with NEXT_PUBLIC_BASE_PATH=/bellwether (full pnpm build), run the smoke checks. Commit (not out/).
Return what changed and check results.`, { label: 'show:web-docs', phase: 'Show' })
return { build, findings: findings.length, fix, live, show }
