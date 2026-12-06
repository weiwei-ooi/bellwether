// Exported from the Claude Code session that built Bellwether (workflow run wf_75cea39e-522).
// Workflow: night2-ffwd-docs-hardening. First run: 2026-12-04 00:12 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'night2-ffwd-docs-hardening',
  description: 'Run the fast-forward demo vault live and show it on the dashboard, write README/TESTING/submission docs, then a whole-repo bug and security sweep with adversarial verification and fixes',
  phases: [
    { title: 'Build', detail: 'ffwd live loop + dashboard; README, TESTING.md, submission draft' },
    { title: 'Find', detail: 'three finders over contracts, agents, ENS+web' },
    { title: 'Verify', detail: 'two skeptics per finding' },
    { title: 'Fix', detail: 'fix confirmed off-chain issues, report on-chain ones' },
  ],
}

const COMMON = `
Repo: /home/user/bellwether (pnpm workspace, Node 22, Foundry 1.5.1 at /tmp/claude-0/foundry-bin — add it to PATH; solc 0.8.30 offline). Project: Bellwether, ETHGlobal Agentic Markets hackathon (deadline Sun 6 Dec 17:00 UTC). A Kleros court rules on a random sample of an x402 seller's sales; the share ruled liable is the harm rate r̂; every buyer in the epoch is refunded r̂ × what they paid from a holdback. ENS (Sepolia ENSv2) remembers each seller's court-measured harm rate; a buyer guard reads it before paying.

State of play (all real, Arbitrum Sepolia): vaults smoke 0x9D3E…b7f9, A "Sage Research API" 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179, B "Atlas Data API" 0x505D…4734. Night 1: cases 226-234, all 9 juror votes matched planted labels. Class C (vault A epoch 1): 65 real x402 payments via the stock @x402/fetch client, watchdog agent opened the claim, keeper filed cases 235-239 unattended, ruled 4/5 liable, all 5 matched labels, everyone refunded 80%. sage.bellwether.eth = 0.60 [0.31-0.84] over 10 cases, 2.24 USDC refunded; atlas = 0.00. Dashboard: packages/web (Next static export, deployed to the gh-pages branch, will live at https://weiwei-ooi.github.io/bellwether/ once Pages is enabled). Read docs/showcase.md, docs/spec/*.md, docs/security/*.md, packages/README-agents.md, docs/planning/decisions-log.md, docs/CREDITS.md as needed.

HARD RULES:
- Secrets live in /mnt/project-files/hackathon/secrets/ (*.env). Never print, cat, copy, or commit them; never put a key in code, a log you print, or your own context. Scripts load them themselves.
- A keeper daemon runs detached (pgrep -af "class A,smoke,B"); do not kill it or any node process you did not start. Don't use ports 4021, 4022.
- Commit only the files you changed, with 'git commit <paths> -m ...' (another agent may be committing in parallel; if index.lock exists, wait a few seconds and retry). Message ends with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
  Do not 'git push'.
- Outbound HTTPS goes through a proxy: Node scripts need NODE_USE_ENV_PROXY=1 (see /root/.ccr/README.md). Playwright Chromium is preinstalled (require('playwright'); launch with proxy: {server: process.env.HTTPS_PROXY}).
- 4 CPUs: don't run two heavy builds at once; if a build fails with resource errors, wait and retry.
- Writing style for docs: plain, concrete, full sentences, no hype, no emoji, every claim backed by a link to the chain/case/tx.
`

phase('Build')
const [ffwd, docs] = await parallel([
  () => agent(COMMON + `
TASK: run the fast-forward demo vault live and show it on the dashboard.
1. Read packages/ffwd/README.md and packages/README-agents.md. Rehearse on a fork first ('pnpm --filter @bellwether/ffwd run:fork') and run 'estimate' (it needs its fork running; read how).
2. Check the deployer's Arbitrum Sepolia ETH (address 0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9; it had ~0.0151 ETH). Only go live if, after the estimated ffwd cost ×1.5, at least 0.009 ETH remains (reserved for the next real court class). Otherwise stop and report the numbers.
3. Live: 'BELLWETHER_LIVE=1 NODE_USE_ENV_PROXY=1 pnpm --filter @bellwether/ffwd run:live' (12-14 min; it has a 10-min COMMIT_GRACE; run it in the background with output to /tmp/claude-0/runlogs/ffwd-live.log and poll with 'timeout' loops, not sleep). It uses MockArbitrator and a Claude juror bot: it must be labelled "fast-forward (not Kleros)" everywhere.
4. Dashboard: make the ffwd vault viewable in packages/web, clearly labelled "Fast-forward (not Kleros)" with an explanation (mock arbitrator ruled by a Claude juror bot so the full loop can be watched in minutes; real cases are on Kleros court 8). It must not count toward the home page's Kleros counters or any ENS number. Its epoch view must not link "Kleros case" for mock disputes; show the Claude juror's reasoning if the ffwd juror publishes it (check how). Keep the dashboard's typecheck, tests, axe clean; verify with Playwright at 375 and 1440 widths. Don't touch README.md / TESTING.md / docs/submission* (another agent owns them).
5. Commit (ffwd deployment/state files, web changes). Return: tx links for each lifecycle step, the vault address, ETH spent, remaining deployer ETH, and what changed in the web.`, { label: 'ffwd:live', phase: 'Build' }),
  () => agent(COMMON + `
TASK: write the judge-facing docs. Read the code and docs to get every fact right; check live numbers on chain where you state them (write small viem scripts in /tmp/claude-0/docs-check/).
1. README.md (root), rewritten for judges: one-paragraph pitch; the problem (agent buyers can't each litigate 2-cent sales; reputation is gameable); how it works in 5 steps with the dot-grid idea; what is live, with links (vault addresses on Arbiscan, Kleros cases 226-239, ENS names on the ENS app for Sepolia, dashboard URL https://weiwei-ooi.github.io/bellwether/); results table (classes smoke, A, B, C: sales, sampled, liable, refund %, labels matched); architecture (packages and their roles, contract, keeper, facilitator, seller, buyers, watchdog, ENS writer/guard, web, ffwd) with a simple mermaid diagram; the economics (sampling, Wilson interval, holdback, deterrence q·price ≥ seller saving, bond = min(k,n)·cost); honest limits (small k, wash buying, testnet AI juror, centralized keeper/ENS writer); security reviews done (link docs/security); how to run it (fork e2e and tests; real network via packages/README-agents.md); partner integrations (Kleros, ENS, x402, Chainlink VRF; Uniswap only if code exists — check); credits per docs/CREDITS.md (Manmeet Brar's original idea and ENS tip, Diogo, Fortunato, Federico — read the file for exact wording); AI-use statement: built with Claude Code as the coding agent, product decisions by Wei Wei, see docs/planning/decisions-log.md. Keep it scannable.
2. TESTING.md: a walkthrough for Wei Wei (a person, not a dev expert in this codebase) to test it themself, in order: (a) open the dashboard and what to check on each page; (b) open a Kleros case and find the Case file evidence and juror justification; (c) read sage.bellwether.eth in the ENS app and with a one-line viem/cast command; (d) run the buyer guard rehearsal (packages/ens guard-rehearsal.ts) and see it refuse Sage and pay Atlas — check the exact command and flags in the code, and whether it is read-only; (e) run unit tests: forge test, pnpm tests per package; (f) run the full fork end-to-end (read the exact command in packages/README-agents.md); (g) optional: be a buyer on the real network (only if there's a safe script for it). Each step: command, expected output, time it takes, what it proves. Verify every read-only command actually works by running it (don't run anything that sends real transactions).
3. docs/submission.md: draft ETHGlobal submission text: project name, short description (≤100 chars), long description, how it's made (tech, partner tech, hacky bits), and a 3-minute video script outline that is filmable on the dashboard (scenes, what's on screen, what the narrator — Wei Wei's own voice — says). Mark it as a draft for Wei Wei to edit.
Don't touch packages/web or packages/ffwd (another agent). Commit. Return the list of files and any facts you could not verify.`, { label: 'docs:readme-testing', phase: 'Build' }),
])

phase('Find')
const FINDINGS = {
  type: 'object',
  properties: { findings: { type: 'array', items: { type: 'object', properties: {
    title: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
    onchain: { type: 'boolean', description: 'true if the defect is in an already-deployed contract' },
    file: { type: 'string' }, scenario: { type: 'string', description: 'concrete inputs/state -> wrong outcome' }, fix: { type: 'string' },
  }, required: ['title', 'severity', 'onchain', 'file', 'scenario', 'fix'] } } },
  required: ['findings'],
}
const AREAS = [
  { key: 'contracts', prompt: 'packages/contracts (BellwetherVault.sol, BellwetherENSWriter.sol) against docs/spec/vault-v0.md and ens-layer.md. Prior reviews are in docs/security/; do not re-report what they list as fixed unless the fix is wrong. Focus on fund safety (can anyone take the holdback, block refunds, double-refund, grief distribute), ruling mapping (refused, replacement spares, appeals), VRF/sampling bias, timeouts/expire, reentrancy via USDC/ETH, settleX402 signature binding, claim bond accounting. Write foundry PoC tests in a scratch copy for anything you report (do not modify the repo).' },
  { key: 'agents', prompt: 'packages/facilitator, seller, buyers, watchdog, keeper, ops, ffwd: x402 settle path (unknown payTo refused, replay, nonce handling), receipt signing vs vault receiptDigest, keeper state machine crash/resume idempotency and double-spend of txs, secret handling (keys never logged, never in LLM prompts), prompt injection into the watchdog and the ffwd Claude juror (seller output treated as data), error handling that could stall a class.' },
  { key: 'ens-web', prompt: 'packages/ens (sync, guard, resolve, setup) and packages/web: guard fails closed, payTo pinning, record monotonicity, rounding; dashboard data correctness for every epoch state, untrusted string rendering, link sanitizing, ground-truth leak rules (labels only for ruled epochs), fast-forward vault never counted as Kleros.' },
]
const found = await parallel(AREAS.map(a => () => agent(COMMON + `
Context from this run: ffwd report: <r>${String(ffwd).slice(0, 3000)}</r>
TASK: adversarial bug and security hunt in ${a.prompt}
Report only real defects with a concrete failure scenario; no style nits. Do not edit the repo; scratch work goes in /tmp/claude-0/hunt/${a.key}/.`, { label: `find:${a.key}`, phase: 'Find', schema: FINDINGS })
  .then(r => (r ? r.findings : []).map(f => ({ ...f, area: a.key })))))
const all = found.filter(Boolean).flat()
log(`${all.length} findings to verify`)

phase('Verify')
const VERDICT = { type: 'object', properties: { real: { type: 'boolean' }, reason: { type: 'string' } }, required: ['real', 'reason'] }
const verified = await parallel(all.map((f, i) => () =>
  parallel([0, 1].map(j => () => agent(COMMON + `
Try to REFUTE this reported defect. Read the code, and reproduce it if feasible (scratch dir /tmp/claude-0/verify/${i}-${j}/, never edit the repo). Default to real=false if you cannot show the failure scenario is reachable.
${JSON.stringify(f, null, 1)}`, { label: `verify:${i}.${j}`, phase: 'Verify', schema: VERDICT })))
    .then(vs => ({ ...f, votes: vs.filter(Boolean), confirmed: vs.filter(Boolean).filter(v => v.real).length >= 2 }))))
const confirmed = verified.filter(Boolean).filter(f => f.confirmed)
log(`${confirmed.length} of ${all.length} confirmed`)

phase('Fix')
let fix = 'nothing confirmed'
if (confirmed.length) {
  fix = await agent(COMMON + `
Confirmed defects (each confirmed by two independent skeptics):
${JSON.stringify(confirmed, null, 1)}
TASK: fix every off-chain defect (onchain=false) with a test that fails before and passes after; run the affected package tests and typecheck. For on-chain defects (deployed contracts): fix them in the source with a foundry test (so a redeploy would carry the fix), but do NOT deploy; also write how the live demo is or isn't affected and any operational mitigation, into docs/security/night2-review.md. Write docs/security/night2-review.md listing all findings (confirmed and refuted, one line each with the reason). Commit.
Return a per-finding status and the test results.`, { label: 'fix:confirmed', phase: 'Fix' })
}
return { ffwd, docs, total: all.length, confirmed: confirmed.map(f => `${f.severity} ${f.area}: ${f.title}`), refuted: verified.filter(Boolean).filter(f => !f.confirmed).map(f => f.title), fix }
