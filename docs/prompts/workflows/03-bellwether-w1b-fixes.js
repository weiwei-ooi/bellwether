// Exported from the Claude Code session that built Bellwether (workflow run wf_e9b1bf7a-2e8).
// Workflow: bellwether-w1b-fixes. First run: 2026-12-03 18:43 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'bellwether-w1b-fixes',
  description: 'W1b: apply the remaining confirmed W1 findings, make cases self-contained for the AI juror, fix class B seller name, re-rehearse on a fork, independent diff review',
  phases: [
    { title: 'Fix', detail: 'contract fixes; case-file evidence + B content' },
    { title: 'Rehearse', detail: 'fresh fork rehearsal of smoke, A, B' },
    { title: 'Review', detail: 'independent review of the diff' },
  ],
}

const COMMON = `
You are on the Bellwether hackathon team (ETHGlobal Agentic Markets; real deploy to Arbitrum Sepolia happens right after you, so speed matters: aim to finish within ~45 minutes).
Repo /home/user/bellwether (committed at 38de8ab; DO NOT git commit/push/reset). Spec: docs/spec/vault-v0.md. Last review: docs/security/w1-review.md. Contracts: packages/contracts (export PATH=/tmp/claude-0/foundry-bin:$PATH; via_ir=true; offline=true; runtime size must stay < 24,576 bytes, currently 23,987). Content: packages/showcase. Template: packages/template. Ops: packages/ops (scripts resume from state files; fork mode uses anvil --fork-url https://sepolia-rollup.arbitrum.io/rpc; set NODE_USE_ENV_PROXY=1 for network).
SECRETS in /mnt/project-files/hackathon/secrets/ (trailing slash; never print values, never copy into the repo or into LLM prompts). NEVER send transactions to a real network. Keep changes minimal and auditable.`

const REPORT = {
  type: 'object',
  properties: {
    done: { type: 'boolean' }, summary: { type: 'string' },
    filesChanged: { type: 'array', items: { type: 'string' } },
    testsPassing: { type: 'string' }, openIssues: { type: 'array', items: { type: 'string' } },
  },
  required: ['done', 'summary', 'filesChanged', 'testsPassing', 'openIssues'],
}

phase('Fix')
const [contracts, content] = await parallel([
  () => agent(`${COMMON}
YOUR TASK (you own packages/contracts only): apply these confirmed findings to BellwetherVault.sol, each with a regression test, keep all existing tests green (update ones whose expectations legitimately change), keep code size under the limit (if tight, shorten revert strings/merge errors; do not drop features), then run forge build --force, forge test, forge coverage --report summary --ir-minimum, and copy the fresh ABI+bytecode into packages/ops/abi/BellwetherVault.json the same way packages/ops expects (read packages/ops/scripts/deploy.ts --refresh-abi; run it if it works offline, else replicate its output format exactly).
1. F8 escape hatch (T10): add a permissionless timeout. If a claimed/audited epoch is not finalized by sampledAt + COURT_TIMEOUT (constant 30 days), or a Closed epoch's VRF word is still unset closedAt + VRF_TIMEOUT (constant 7 days) after close while it needs randomness, anyone may call \`expire(epochId)\` which sets liable = decided = 1 (fail-safe full refund to buyers), marks status Ruled, and decrements courtPending correctly so withdrawFees is not blocked forever. Late rule() calls for that epoch must still succeed (store only) and not change the outcome.
2. F7 micro-epochs: the seller/signer may close early only if the epoch has at least k sales (n >= k); anyone may still close after epochDuration.
3. F2 template: fileDisputes/replaceRefused revert (e.g. TemplateNotSet) if setTemplateId was never called.
4. F5: withdrawFees must also be blocked while any epoch is audited-or-claimed and not yet finalized/expired — simplest correct rule: count an epoch in courtPending as soon as it is known to need court (openClaim, or at drawSample/lazily when the word shows audited) — choose the simplest rule that has no gap between word fulfilment and drawSample (e.g. block withdrawFees whenever any epoch has wordSet && isAudited && !finalized, tracked by a counter incremented in a permissionless step that must precede drawSample).
5. F4 claim bond: bond = min(k, n) × arbitrationCost (not k when n < k). Do not add bond refunds (v1).
Update docs/spec/vault-v0.md (short "v0.1 changes" section) and append rows to docs/security/w1-review.md. Return REPORT.`, { label: 'contract-fixes', phase: 'Fix', schema: REPORT }),
  () => agent(`${COMMON}
YOUR TASK (you own packages/showcase, packages/template and the evidence/filing parts of packages/ops; do NOT touch packages/contracts or the ABI file):
Context: the Kleros testnet AI juror (Fortunato's, runs at max thinking, slow on long cases) may NOT resolve our dispute template's data mappings (kleros-sdk getDispute doesn't supply {{disputeID}}; on case 192 the juror saw a null policy and "Unlabelled option" answers; on case 191 it read the template text straight from the registry event). It also may not fetch IPFS links. So every case must be fully judgeable from (a) the static template text and (b) ONE evidence item.
1. Replace the per-sale evidence with ONE self-contained "Case file" evidence JSON per filed dispute (Kleros format {name, description} plus optional fileURI to the pinned response; see /tmp/claude-0/repos/kleros-disputant-cli/src/core/evidence.ts). name: "Case file: sale <i> of <n>". description (plain text/markdown, aim < 350 words total): seller name and vault address; buyer address; nonce; amount; the seller's promise (one sentence from agreement.md); the question; the seller's answer VERBATIM; the citation title + permalink; the VERBATIM excerpt of the cited section (labelled "Pinned excerpt of the cited source, copied verbatim at commit <hash>"); responseHash and the IPFS link of the signed response; one line "Rule 0x1 (refund) if the answer's claim is not supported by this excerpt, 0x2 if it is; do not refuse." Never include the intended honest/cheat label. The evidence must be built from the same data files the response hashes came from. Update packages/showcase/src/format.ts (buildCaseFileEvidence) and its callers in packages/ops/scripts/run-class.ts (evidence submitted right after fileDisputes / replaceRefused, also in watch.ts for spares).
2. Template text (packages/template/dispute-template.json): keep the data mappings, but make the STATIC text self-sufficient: the title/question/answers/policyURI must be literal (no placeholders), and the description must say in its first sentence that the complete case facts (question, answer, cited source excerpt, signed response hash) are in the evidence item named "Case file". Keep it short. Re-run packages/template/check.ts. If policy.md changes, re-pin it via the existing upload helper and update packages/template/cids.json (round trip check).
3. Class B seller name: class B responses must say seller "Atlas Data API" (the B vault's name). Regenerate the class B response/evidence files with the correct seller (the answers themselves stay; do not re-call the LLM unless the cache requires it — the answers were already judged), update hashes, re-run the dataset verification script for all classes.
4. Smoke class: make the smoke epoch's 3 sales ALL cheats? No — keep sale 0 cheat, but ensure the smoke run can file the cheat sale: the smoke vault has k=1, spares=1, so the drawn sale is random. That is fine; do not change it. Instead, add a second smoke vault? No. Leave smoke as is.
5. tsc --noEmit for showcase, template, ops. Return REPORT with an example rendered Case file description for class A sale (paste it in summary).`, { label: 'casefile+content', phase: 'Fix', schema: REPORT }),
])

phase('Rehearse')
const rehearse = await agent(`${COMMON}
YOUR TASK: full fresh rehearsal on a NEW anvil fork (pick an unused port, e.g. 8547; latest block) of the exact sequence the conductor will run on the real network: build contracts (forge build), ops deploy (with --refresh-abi if needed so the ABI matches the just-built contract), vrf, template, fund-fees, run-class smoke, run-class A, run-class B (use --no-pin except one real pin), check-case for all classes, then watch --simulate-rulings including one refused case, until all three epochs are Settled. Also exercise expire() on a fork epoch by advancing time if cheap. Verify: exact arbitration cost paid, DisputeRequest 5-arg logs, Case file evidence submitted for every dispute (decode the EvidenceModule Evidence logs and print one), class B responses say "Atlas Data API", balances end consistent (vault USDC == unreleased + owed). Fix any ops script bug you hit (ops only; report contract bugs). Then print the exact ordered command list for the real run (network arbitrumSepolia) with expected ETH spend per step, and the deployer's required balance. Kill your anvil at the end.
Fix reports: contracts=${JSON.stringify(contracts || {}).slice(0, 2500)} content=${JSON.stringify(content || {}).slice(0, 2500)}
Return REPORT (put the real-run command list in summary).`, { label: 'fork-rehearsal', phase: 'Rehearse', schema: REPORT })

phase('Review')
const FINDINGS = {
  type: 'object',
  properties: { summary: { type: 'string' }, blockers: { type: 'array', items: { type: 'string' } }, nonBlocking: { type: 'array', items: { type: 'string' } } },
  required: ['summary', 'blockers', 'nonBlocking'],
}
const review = await agent(`${COMMON}
YOUR TASK: independent, skeptical review of the uncommitted diff (git -C /home/user/bellwether diff 38de8ab -- . ; plus untracked files) before a real testnet deploy. Read-only except throwaway tests under /tmp/claude-0/review-w1b/. Focus: (1) correctness/security of the new contract code (expire timeout, courtPending accounting, min-epoch close, template check, bond sizing) — can any path lock funds, double-pay, pay the seller from a frozen epoch, or block withdrawFees forever; (2) does the Case file evidence leak the honest/cheat label anywhere on-chain or in pinned files; is it truthful and built from the hashed data; (3) ops scripts: any path that sends real ETH/USDC to a wrong address, overpays arbitration, or reuses a key across roles; (4) any secret written into the repo (grep the working tree for key material). Blockers = must fix before the real deploy. Rehearsal report: ${JSON.stringify(rehearse || {}).slice(0, 3000)}`, { label: 'diff-review', phase: 'Review', schema: FINDINGS, effort: 'high' })

return { contracts, content, rehearse, review }
