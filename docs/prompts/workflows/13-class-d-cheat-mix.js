// Exported from the Claude Code session that built Bellwether (workflow run wf_43e2ddef-212).
// Workflow: class-d-cheat-mix. First run: 2026-12-04 04:35 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'class-d-cheat-mix',
  description: 'Add a wrong-answer cheat mode for class D (about half the cheats state something false about the cited section), with verified data, seller/watchdog/dashboard support, review, and a fork rehearsal',
  phases: [ { title: 'Build', detail: 'false-claim variants, seller mode, watchdog, tests' }, { title: 'Review', detail: 'every false claim checked against the verbatim excerpt' }, { title: 'Rehearse', detail: 'fork e2e with the mix' } ],
}
const COMMON = `Repo /home/user/bellwether. Read packages/showcase (question pool with verbatim EIP/ERC excerpts at pinned commits, format.ts, verify-data.ts), packages/seller (cheat.ts, composeResponse, CHEAT_RATE), packages/watchdog, packages/template/policy.md (what jurors are told: Rule 0x1 if the answer's claim is not supported by the pinned excerpt it cites), docs/spec/w2-rails-agents.md, packages/README-agents.md (fork e2e runbook), docs/planning/decisions-log.md (last entry: Wei Wei chose that class D mixes cheat types: about half misattributed citation (true claim, wrong section), about half a false claim citing the right section).
HARD RULES: no real-network transactions (fork only), never read/print /mnt/project-files/hackathon/secrets, keys never in your context. Don't change contracts or the policy text (template 205 stays). Night-1/class C data and stores must not be altered. Commit only your files ('git commit <paths> -m ...', retry on index.lock) ending with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
Do not push. Never commit planted labels for unruled epochs. Ports 3150-3199/8600-8699; stop what you start.`
phase('Build')
const build = await agent(COMMON + `
TASK: 
1. Data: for every question in the pool, add a "falseClaim" variant: a short answer that cites the CORRECT section (same verbatim excerpt) but states something the excerpt plainly contradicts (e.g. wrong number, inverted MUST/MAY, wrong return value). It must be unambiguously refuted by the excerpt itself, so a juror reading only the Case file can rule 0x1 without outside knowledge. Write them by hand from the excerpts (no LLM at runtime). Extend verify-data.ts to check each falseClaim references the right section and that the contradicted fact appears in the excerpt (store the "contradictedBy" substring and assert it occurs verbatim).
2. Seller: a cheat-mix setting, e.g. CHEAT_MODE=mix (default stays misattribution for backward compatibility) with CHEAT_FALSE_SHARE=0.5: each cheat is either misattribution (existing) or falseClaim. Record the cheat kind in the seller store (private, like the existing mode) so ground truth can show "cheat (wrong citation)" vs "cheat (false claim)" after rulings. Cache key includes the kind. Keep response format and receipt signing unchanged.
3. Watchdog: make sure its judge prompt and checks catch false claims too (it compares the answer against the verbatim text of the cited section from its own copy); add a test with a falseClaim answer and a prompt-injection answer.
4. Ground truth and dashboard: packages/web ground-truth generation and the side panel show the cheat kind only after rulings (same gate). Keeper status must not write labels or kinds for unruled epochs (check N2-M5 fix covers the new field).
5. Tests for all of this (vitest), typecheck all touched packages. Commit. Return files, counts, and 3 example falseClaim answers with their contradictedBy substrings.`, { label: 'build:cheat-mix', phase: 'Build' })
phase('Review')
const review = await agent(COMMON + `
Builder report: <r>${build}</r>
TASK: adversarially check EVERY falseClaim in the pool: read the verbatim excerpt and the false answer; is the answer clearly contradicted by the excerpt alone (a careful juror with no outside knowledge would rule "not as promised")? Is it actually false (not accidentally true or ambiguous)? Is the honest answer for the same question still correct? Flag any that are ambiguous, accidentally true, or depend on outside knowledge, and fix them in place (keeping verify-data passing). Also review the seller mix logic (share math, determinism, store fields) and the label gate for the new kind field. Commit fixes. Return a table: question id, verdict (ok/fixed), note.`, { label: 'review:false-claims', phase: 'Review' })
phase('Rehearse')
const rehearse = await agent(COMMON + `
Build: <r>${String(build).slice(0, 3000)}</r> Review: <r>${String(review).slice(0, 3000)}</r>
TASK: run the full fork end-to-end per packages/README-agents.md (anvil fork of Arbitrum Sepolia; E2E_SKIP_FFWD=1 is fine) with the seller in CHEAT_MODE=mix, CHEAT_RATE 0.4, CHEAT_FALSE_SHARE 0.5: stock x402 buyers pay, the watchdog buys and judges (it should flag false-claim and misattribution cheats), keeper files, simulated rulings, refunds. Report the cheat-kind counts, watchdog verdicts vs kinds, and that verify-epoch passes. Then write docs/class-d-runbook.md: exact commands, env, timings (Sat 13:00 UTC on vault A epoch 2 — check the vault's current epoch number and state on chain by reads), ETH/USDC needed (read balances), buyer index range (new, not reused), what to watch, how to publish results after rulings (ENS sync, showcase, ground truth), and an optional ENS-guarded buyer round placeholder (pending Wei Wei's go-ahead). Commit. Return the rehearsal summary.`, { label: 'rehearse:fork', phase: 'Rehearse' })
return { build, review, rehearse }
