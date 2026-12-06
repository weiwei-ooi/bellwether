// Exported from the Claude Code session that built Bellwether (workflow run wf_6c6b39f4-d1c).
// Workflow: github-hackathon-readiness. First run: 2026-12-06 04:15 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'github-hackathon-readiness',
  description: 'Judge-eye and rules check of the public GitHub repo before submission; fix what is wrong',
  phases: [{ title: 'Review' }, { title: 'Verify' }, { title: 'Fix' }],
}
const CTX = `Repo /home/user/bellwether, public at https://github.com/weiwei-ooi/bellwether (main = local HEAD; read files locally with git, and use 'gh api repos/weiwei-ooi/bellwether/...' read-only for GitHub-side metadata such as description, topics, license detection, homepage). Live site https://weiwei-ooi.github.io/bellwether/ (served locally from packages/web/out at http://127.0.0.1:3150/bellwether/ if needed).
ETHGlobal Agentic Markets rules (From Scratch track, deadline Sun 6 Dec 2026 17:00 UTC): project code only after kickoff (3 Dec 17:00 UTC); AI must assist not create the whole project and team members need meaningful documented contributions; include all specs, prompts and planning artifacts in the repo; disclose pre-existing work; video 2-4 min, >=720p, real human voice, no speed-up. Judging criteria: technicality, originality, practicality, usability, WOW. Partner prizes entered: ENS and Uniswap (each needs how-we-used + feedback; Uniswap FEEDBACK.md).
Owner-approved text that must NOT be reworded: README 'How it was built' section and the conflict-of-interest sentence. NEVER edit anything under docs/planning/ (pre-kickoff files must stay byte-identical; decisions-log.md is the only exception). Never read or print /mnt/project-files/hackathon/secrets/. No transactions.`
phase('Review')
const F = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, severity: { type: 'string', enum: ['blocker', 'major', 'minor'] }, where: { type: 'string' }, evidence: { type: 'string' }, fix: { type: 'string' } }, required: ['title', 'severity', 'where', 'evidence', 'fix'] } }, summary: { type: 'string' } }, required: ['findings', 'summary'] }
const LENSES = [
  'RULES COMPLIANCE: check git history (first commit time vs kickoff 3 Dec 17:00 UTC, any code before kickoff), that planning/specs/prompts are in the repo and docs/planning is unchanged since kickoff except decisions-log.md, AI-use disclosure and who-did-what, pre-existing work and reused code disclosed with licenses (docs/CREDITS.md, vendored code), the video requirement reflected in docs/submission.md, partner prize sections (ENS, Uniswap FEEDBACK.md). Report anything that could disqualify or lose a prize.',
  'REPO HYGIENE AS A JUDGE SEES IT ON GITHUB: LICENSE file present and detected, GitHub repo description/homepage/topics (gh api read-only; report what to set, do not change), README first screen (what it is, live demo link, video link placeholder, one-paragraph pitch, how to try in 2 minutes), broken relative links and anchors in README/TESTING/docs (check against git ls-files), stray files that look unprofessional (temp files, huge generated blobs, logs, .DS_Store, node_modules, local absolute paths like /home/user or /tmp/claude-0 in committed docs), TODO/DRAFT/placeholder markers left in public docs, anything embarrassing (profanity, internal chatter, wrong names), secrets or private keys anywhere in tracked files or history.',
  'PITCH AND WOW: as a judge with 2 minutes on the README and 3 on the site, does the README sell the project (problem, idea, proof it is real with links to real Kleros cases and txs, partner integrations ENS and Uniswap, honest limits)? Is anything buried, overclaimed or contradictory between README, docs/submission.md and the live site (numbers: 19 cases 226-244, 343 sales, 2.56 USDC, 273 wallets, Sage 0.47 [0.24-0.70] over 15 cases; escrow run cases 245-247 r=0/3 separate)? Give concrete, small replacements. Do not propose big rewrites.',
]
const found = await parallel(LENSES.map((l, i) => () => agent(`${CTX}\n\nLENS: ${l}\nEdit no files. Report concrete, evidenced issues only; skip polish.`, { label: `review-${i}`, phase: 'Review', schema: F })))
const all = found.filter(Boolean).flatMap(r => r.findings)
log(`${all.length} raw findings`)
if (!all.length) return { summaries: found.filter(Boolean).map(r => r.summary), confirmed: [], fix: 'nothing' }
phase('Verify')
const VV = { type: 'object', properties: { real: { type: 'boolean' }, why: { type: 'string' } }, required: ['real', 'why'] }
const judged = await parallel(all.map((f, i) => () => agent(`${CTX}\n\nIndependently check this claimed issue. Default to real=false if you cannot reproduce it or it is polish.\n${JSON.stringify(f)}`, { label: `verify-${i}`, phase: 'Verify', schema: VV }).then(v => ({ ...f, v }))))
const confirmed = judged.filter(Boolean).filter(f => f.v && f.v.real)
log(`${confirmed.length} confirmed`)
let fix = 'nothing to fix'
if (confirmed.length) {
  phase('Fix')
  fix = await agent(`${CTX}\n\nFix these confirmed issues in the repo files (no commit, no push, no transactions; GitHub repo settings such as description/topics/homepage cannot be changed by you: list the exact values to set instead). If a web file changes, rebuild with: cd /home/user/bellwether/packages/web && NODE_USE_ENV_PROXY=1 FEATURED_EPOCH=A:1 NEXT_PUBLIC_BASE_PATH=/bellwether pnpm build, and run pnpm --filter @bellwether/web test.\n${JSON.stringify(confirmed, null, 1)}\n\nReturn what you changed, what you could not change and why, and the exact GitHub settings to set.`, { label: 'fix', phase: 'Fix' })
}
return { summaries: found.filter(Boolean).map(r => r.summary), confirmed: confirmed.map(c => ({ title: c.title, severity: c.severity, where: c.where })), rejected: judged.filter(Boolean).filter(f => !(f.v && f.v.real)).map(f => f.title), fix }