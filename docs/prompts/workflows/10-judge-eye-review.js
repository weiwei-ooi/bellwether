// Exported from the Claude Code session that built Bellwether (workflow run wf_2cc9390c-2ab).
// Workflow: judge-eye-review. First run: 2026-12-04 02:26 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'judge-eye-review',
  description: 'Fresh-eyes review of Bellwether as hackathon judges would see it (finalist judges, ENS, Uniswap, Kleros), then a merged, ranked punch list for the remaining 2.5 days',
  phases: [ { title: 'Judge', detail: 'four judge personas' }, { title: 'Merge', detail: 'ranked punch list' } ],
}
const COMMON = `Repo /home/user/bellwether (public at https://github.com/weiwei-ooi/bellwether). Project Bellwether for ETHGlobal Agentic Markets (From Scratch track, deadline Sun 6 Dec 17:00 UTC; now Fri 4 Dec ~02:40 UTC; live judging Mon). Read README.md, TESTING.md, docs/submission.md, FEEDBACK.md, docs/showcase.md, docs/uniswap-demo.md, docs/planning/prizes.md, docs/planning/demo-script.md, docs/security/*.md, and skim the code. The dashboard build is in packages/web/out (serve it with 'NEXT_PUBLIC_BASE_PATH=/bellwether node packages/web/scripts/serve.mjs 31xx' and open http://127.0.0.1:31xx/bellwether/ with Playwright: require('playwright'), chromium.launch({proxy:{server:process.env.HTTPS_PROXY,bypass:'127.0.0.1,localhost'}}); read screenshots with the Read tool). Read-only: do not edit the repo, send transactions, or read /mnt/project-files/hackathon/secrets. Stop any server you start.`
const PERSONAS = [
  { key: 'finalist', port: 3171, p: 'an ETHGlobal finalist judge: originality, technical depth, does it work end-to-end live, is the 3-minute story obvious, usability, polish. Be blunt about what would make you skip it.' },
  { key: 'ens', port: 3172, p: 'the ENS prize judge ("Best Integration of AI Agents with ENSv2": ENS must clearly improve agent identity or discoverability, not cosmetic; names on Sepolia resolving; no hard-coded values; live demo link required; hints: subnames for agent fleets, Enhanced Access Control, ENSIP-25/26/28/31). Check on chain via viem (NODE_USE_ENV_PROXY=1) that records resolve and nothing is hard-coded.' },
  { key: 'uniswap', port: 3173, p: 'the Uniswap prize judge ("Build with Uniswap": any part of the stack, public repo, FEEDBACK.md, README must point to exact contracts and lines). Is the integration meaningful or bolted on? Are the line references correct?' },
  { key: 'kleros', port: 3174, p: 'a Kleros core developer: is the court used correctly (dispute template, evidence, arbitration cost, rulings, appeals, refused), honest about the single testnet AI juror, credible as a real product on mainnet; what would embarrass Kleros if shown publicly.' },
]
const ITEMS = { type: 'object', properties: { verdict: { type: 'string' }, items: { type: 'array', items: { type: 'object', properties: {
  issue: { type: 'string' }, impact: { type: 'string', enum: ['blocker', 'high', 'medium', 'low'] }, where: { type: 'string' }, fix: { type: 'string' }, hours: { type: 'number' } },
  required: ['issue', 'impact', 'where', 'fix', 'hours'] } } }, required: ['verdict', 'items'] }
phase('Judge')
const reviews = await parallel(PERSONAS.map(x => () => agent(COMMON + `\nYou are ${x.p}\nUse port ${x.port}. Return your verdict (would it place, why) and concrete improvements ranked by impact with effort in hours.`, { label: `judge:${x.key}`, phase: 'Judge', schema: ITEMS }).then(r => r && ({ key: x.key, ...r }))))
phase('Merge')
const plan = await agent(COMMON + `\nFour judge reviews:\n${JSON.stringify(reviews.filter(Boolean), null, 1)}\nTASK: merge into one ranked punch list for the remaining time (dedupe, verify any factual claim you doubt against the repo or chain, drop wrong ones and say so). Mark which items need Wei Wei (product decisions, their voice, form submissions) vs what Claude can do. Write it to /mnt/project-files/hackathon/build/judge-punch-list.md (network mount: write, then re-read after ~10s to confirm). Return the top 12 items in short form.`, { label: 'merge:punchlist', phase: 'Merge' })
return { verdicts: reviews.filter(Boolean).map(r => `${r.key}: ${r.verdict}`), plan }
