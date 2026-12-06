// Exported from the Claude Code session that built Bellwether (workflow run wf_751f3280-aee).
// Workflow: deep-audit. First run: 2026-12-04 07:09 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'deep-audit',
  description: 'Quadruple-check: full test runs, deeper fuzz/invariants, then loop-until-dry adversarial audit of every package with 3-vote verification, fixes with regression tests, and a final report',
  phases: [
    { title: 'Baseline', detail: 'all suites, fork e2e, deeper fuzz' },
    { title: 'Hunt', detail: 'five lenses per round until two dry rounds' },
    { title: 'Verify', detail: 'three skeptics per finding' },
    { title: 'Fix', detail: 'fix confirmed, regression tests, report' },
  ],
}
const COMMON = `Repo /home/user/bellwether (Bellwether; ETHGlobal Agentic Markets; deadline Sun 6 Dec 17:00 UTC). Live on Arbitrum Sepolia: vaults smoke/A/B (Kleros court 8), ffwd vault, Uniswap BellwetherRefundConverter, ENS writer/resolvers on Sepolia; dashboard packages/web. Read README.md, docs/spec/*.md, docs/security/*.md (prior reviews: do not re-report fixed items unless the fix is wrong), packages/README-agents.md, docs/class-d-runbook.md. A separate workflow is building an escrow rail (new files: escrow-related contracts/packages, docs/spec/escrow-rail.md) — exclude escrow code from this audit.
HARD RULES: no real-network transactions (reads and anvil forks only; Foundry /tmp/claude-0/foundry-bin; anvil ports 8800-8899; servers 3150-3199). Never read/print /mnt/project-files/hackathon/secrets. Class D runs Sat 13:00 UTC on vault A with the keeper/seller/facilitator/buyers/watchdog code: any fix there must be minimal, tested, and must not change behaviour the runbook relies on unless it fixes a real defect. Commit only your files ('git commit <paths> -m ...', retry on index.lock) ending with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
Do not push. 4 CPUs shared: no parallel heavy builds.`
phase('Baseline')
const baseline = await agent(COMMON + `
TASK: run and record every test suite: forge test (contracts, all), the Uniswap fork tests (FORK_RPC_URL=https://sepolia-rollup.arbitrum.io/rpc), forge fuzz/invariant tests with much higher runs (e.g. FOUNDRY_FUZZ_RUNS=20000, FOUNDRY_INVARIANT_RUNS=2000, depth 50; report time), vitest + typecheck in every package, packages/showcase verify-data, packages/template check, packages/ens prove:acl (read-only), packages/keeper check:labels, and the fork end-to-end (packages/keeper/scripts/e2e-agents-fork.sh with the anvil-stability settings from docs/class-d-runbook.md). Fix nothing unless trivial; list every failure or flake with the command and output. Return a pass/fail table.`, { label: 'baseline:tests', phase: 'Baseline' })

const LENSES = [
  { key: 'funds', p: 'contracts fund safety: BellwetherVault (holdback, settleX402, claims/bonds, distribute/claimOwed/release, expire, VRF callback, ruling mapping, refused/spares), BellwetherRefundConverter, BellwetherENSWriter. Think like an attacker with each role: buyer, seller, keeper, facilitator, random caller, compromised owner.' },
  { key: 'liveness', p: 'liveness and stuck states: can any epoch or conversion get permanently stuck, any refund be blocked, any keeper/ffwd/uniswap script loop forever or crash-loop; timeouts, gas limits, batch sizes, RPC failures, container restarts mid-flow (state files), nonce handling.' },
  { key: 'offchain', p: 'off-chain security: facilitator, seller, buyers, watchdog (prompt injection, tool misuse, bond caps), keeper, ops scripts, uniswap signer/relayer, ENS sync/guard: secret handling (keys never logged/committed/in LLM context; check git history for leaked secrets too: git log -p | grep for 64-hex private keys that are not tx hashes), input validation, SSRF via endpoints, replay, signature domains, dependency pinning.' },
  { key: 'web', p: 'dashboard packages/web: correctness of every number vs chain for every epoch state, untrusted-string rendering, link sanitizing, cache poisoning, ground-truth gate, ffwd/Uniswap/watchdog displays, behaviour when RPCs fail; plus GitHub Pages build integrity (basePath).' },
  { key: 'honesty', p: 'claims vs reality: every factual claim in README.md, docs/submission.md, docs/live-demo.md, TESTING.md, FEEDBACK.md, the mechanism page, against the chain (reads) and the code; overclaims about court accuracy, decentralization, security, or what is live; broken links; stale numbers.' },
]
const FIND = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: {
  title: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] }, area: { type: 'string' }, file: { type: 'string' },
  scenario: { type: 'string' }, evidence: { type: 'string' }, fix: { type: 'string' } },
  required: ['title', 'severity', 'area', 'file', 'scenario', 'evidence', 'fix'] } } }, required: ['findings'] }
const VERDICT = { type: 'object', properties: { real: { type: 'boolean' }, reason: { type: 'string' } }, required: ['real', 'reason'] }
const seen = new Set(), confirmed = [], rejected = []
const key = f => (f.file + '|' + f.title).toLowerCase().replace(/[^a-z0-9|]/g, '').slice(0, 120)
let dry = 0, round = 0
while (dry < 2 && round < 4) {
  round++
  phase('Hunt')
  const known = [...confirmed, ...rejected].map(f => `- ${f.title} (${f.file})`).join('\n') || '(none yet)'
  const found = (await parallel(LENSES.map(l => () => agent(COMMON + `
Baseline test report: <b>${String(baseline).slice(0, 4000)}</b>
Round ${round}. Already reported this run (do not repeat):\n${known}
TASK: adversarial hunt. Lens: ${l.p}
Report only real defects with a concrete failure scenario and evidence (code lines, a PoC test in /tmp/claude-0/audit/${l.key}-${round}/, or a chain read). Never edit the repo.`, { label: `hunt:${l.key}:r${round}`, phase: 'Hunt', schema: FIND })))).filter(Boolean).flatMap(r => r.findings)
  const fresh = found.filter(f => !seen.has(key(f)))
  fresh.forEach(f => seen.add(key(f)))
  log(`round ${round}: ${found.length} found, ${fresh.length} new`)
  if (!fresh.length) { dry++; continue }
  dry = 0
  phase('Verify')
  const judged = await parallel(fresh.map((f, i) => () => parallel([0, 1, 2].map(j => () => agent(COMMON + `
Try to REFUTE this reported defect. Reproduce if feasible (scratch /tmp/claude-0/audit-verify/r${round}-${i}-${j}/, never edit the repo). Default real=false unless you can show the scenario is reachable and the impact is as stated.
${JSON.stringify(f, null, 1)}`, { label: `verify:r${round}.${i}.${j}`, phase: 'Verify', schema: VERDICT })))
    .then(vs => ({ f, vs: vs.filter(Boolean) }))))
  for (const j of judged.filter(Boolean)) {
    const yes = j.vs.filter(v => v.real).length
    if (yes >= 2) confirmed.push({ ...j.f, reasons: j.vs.map(v => v.reason.slice(0, 400)) })
    else rejected.push({ ...j.f, reasons: j.vs.map(v => v.reason.slice(0, 300)) })
  }
  log(`confirmed so far: ${confirmed.length}, rejected: ${rejected.length}`)
}
phase('Fix')
const fix = await agent(COMMON + `
Confirmed defects (each by ≥2 of 3 skeptics):\n${JSON.stringify(confirmed, null, 1)}
Rejected (for the report): ${JSON.stringify(rejected.map(r => ({ title: r.title, file: r.file, why: r.reasons[0] })), null, 1)}
Baseline: <b>${String(baseline).slice(0, 3000)}</b>
TASK: fix every confirmed defect (off-chain and docs fully; deployed-contract defects in source with a test, plus operational mitigation for the live deployment), each with a regression test that fails before and passes after where testable. Re-run affected suites, then the whole forge test and every package's vitest/typecheck. If the dashboard changed, rebuild with NEXT_PUBLIC_BASE_PATH=/bellwether and run a Playwright smoke. Write docs/security/final-audit.md: scope, method (rounds, lenses, 3-vote verification), baseline results, each confirmed finding with status, rejected ones with one-line reasons, residual risks for the live demo and class D. Commit. Return a summary with counts and anything that needs Wei Wei.`, { label: 'fix:audit', phase: 'Fix' })
return { rounds: round, confirmed: confirmed.map(f => `${f.severity} ${f.area}: ${f.title}`), rejected: rejected.length, fix }
