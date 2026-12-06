// Exported from the Claude Code session that built Bellwether (workflow run wf_cfdb328d-482).
// Workflow: audit-round-2. First run: 2026-12-04 11:32 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'audit-round-2',
  description: 'Second audit pass: regression review of the final-audit fixes, and a loop-until-dry adversarial audit of the escrow rail with 3-vote verification, then fixes',
  phases: [ { title: 'Hunt', detail: 'diff regression review + escrow lenses' }, { title: 'Verify', detail: 'three skeptics each' }, { title: 'Fix', detail: 'fixes, tests, report' } ],
}
const COMMON = `Repo /home/user/bellwether. Read docs/security/final-audit.md, docs/security/escrow-review.md, docs/spec/escrow-rail.md, docs/escrow-runbook.md, docs/class-d-runbook.md. Class D (vault A, exact rail) runs Sat 5 Dec 13:00 UTC; the escrow live run Sat 15:30 UTC.
HARD RULES: no real-network transactions (reads and anvil forks only; Foundry /tmp/claude-0/foundry-bin; anvil ports 8900-8999; servers 3150-3199). Never read/print /mnt/project-files/hackathon/secrets. Commit only your files ('git commit <paths> -m ...', retry on index.lock) ending with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
Do not push. 4 CPUs: no parallel heavy builds.`
const LENSES = [
  { key: 'regress', p: 'REGRESSIONS in commit 95ae3b3 (git show 95ae3b3, and the scripts it added: packages/ops/scripts/harden.ts, lookalike.ts): did any fix break class D behaviour the runbook relies on, introduce a new bug, or make harden.ts unsafe (can --send leave vaults without VRF access permanently, withdraw to the wrong address, close a non-empty epoch, fail half-way without --restore working)? Simulate harden.ts --send and --restore on an anvil fork and check every on-chain effect.' },
  { key: 'escrow-funds', p: 'escrow rail fund safety: BellwetherEscrowVault (v0.2E) and BellwetherEscrowOperator in packages/contracts/src/escrow/, against the real AuthCaptureEscrow v1.1 semantics; can any party capture more than price*(1-r̂), void someone else\'s payment, block settlement, make the buyer lose the reclaim backstop, record phantom/duplicate sales, attribute payments to the wrong epoch, or grief via the VRF subscription or fee pool (the deep audit found such issues on the exact-rail vault: check the escrow copy inherits or fixes them).' },
  { key: 'escrow-offchain', p: 'escrow off-chain: packages/escrow (vendored @x402/evm patch integrity, facilitator, seller route, buyer client, keeper, live scripts and liveGuard), secret handling, replay, nonce/salt handling, crash/restart idempotency, and that nothing touches the shared @x402 copy or class D processes/ports/keys.' },
]
const FIND = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: {
  title: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] }, file: { type: 'string' }, scenario: { type: 'string' }, evidence: { type: 'string' }, fix: { type: 'string' } },
  required: ['title', 'severity', 'file', 'scenario', 'evidence', 'fix'] } } }, required: ['findings'] }
const VERDICT = { type: 'object', properties: { real: { type: 'boolean' }, reason: { type: 'string' } }, required: ['real', 'reason'] }
const seen = new Set(), confirmed = [], rejected = []
const k = f => (f.file + '|' + f.title).toLowerCase().replace(/[^a-z0-9|]/g, '').slice(0, 120)
let dry = 0, round = 0
while (dry < 2 && round < 3) {
  round++
  phase('Hunt')
  const known = [...confirmed, ...rejected].map(f => `- ${f.title}`).join('\n') || '(none)'
  const found = (await parallel(LENSES.map(l => () => agent(COMMON + `\nRound ${round}. Already reported:\n${known}\nTASK: adversarial hunt. Lens: ${l.p}\nOnly real defects with a concrete scenario and evidence (PoC in /tmp/claude-0/audit2/${l.key}-${round}/). Never edit the repo.`, { label: `hunt:${l.key}:r${round}`, phase: 'Hunt', schema: FIND })))).filter(Boolean).flatMap(r => r.findings)
  const fresh = found.filter(f => !seen.has(k(f))); fresh.forEach(f => seen.add(k(f)))
  log(`round ${round}: ${fresh.length} new`)
  if (!fresh.length) { dry++; continue }
  dry = 0
  phase('Verify')
  const judged = await parallel(fresh.map((f, i) => () => parallel([0, 1, 2].map(j => () => agent(COMMON + `\nTry to REFUTE (reproduce if feasible in /tmp/claude-0/audit2-verify/r${round}-${i}-${j}/; never edit the repo; default real=false unless shown reachable):\n${JSON.stringify(f, null, 1)}`, { label: `verify:r${round}.${i}.${j}`, phase: 'Verify', schema: VERDICT }))).then(vs => ({ f, vs: vs.filter(Boolean) }))))
  for (const j of judged.filter(Boolean)) (j.vs.filter(v => v.real).length >= 2 ? confirmed : rejected).push({ ...j.f, reasons: j.vs.map(v => v.reason.slice(0, 300)) })
}
phase('Fix')
const fix = confirmed.length ? await agent(COMMON + `\nConfirmed:\n${JSON.stringify(confirmed, null, 1)}\nRejected: ${JSON.stringify(rejected.map(r => r.title))}\nTASK: fix each confirmed defect with a regression test (contracts not yet deployed for escrow may be changed; the deployed exact-rail vault source must not change), re-run forge test and affected vitest/typecheck, re-run the escrow fork e2e (packages/escrow/scripts/e2e-fork.sh) and harden.ts --send/--restore on a fork if touched. Append a "Round 2" section to docs/security/final-audit.md (escrow findings also to docs/security/escrow-review.md). Commit. Return per-finding status and test results.`, { label: 'fix:round2', phase: 'Fix' }) : 'nothing confirmed'
return { rounds: round, confirmed: confirmed.map(f => `${f.severity}: ${f.title}`), rejected: rejected.length, fix }
