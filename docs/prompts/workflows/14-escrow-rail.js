// Exported from the Claude Code session that built Bellwether (workflow run wf_8a0f0355-b84).
// Workflow: escrow-rail. First run: 2026-12-04 07:08 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'escrow-rail',
  description: "Second payment rail on Diogo's kleros-x402 auth-capture escrow: research the live contracts, judge three designs, build with tests, adversarial review, fork rehearsal (no live txs)",
  phases: [
    { title: 'Research', detail: 'kleros-x402 contracts on chain, commerce-payments AuthCaptureEscrow, x402 auth-capture scheme' },
    { title: 'Design', detail: 'three designs, judged' },
    { title: 'Build', detail: 'contracts, facilitator/buyer/keeper path, tests' },
    { title: 'Review', detail: 'two adversarial lenses, then fixes' },
    { title: 'Rehearse', detail: 'fork end-to-end with real escrow contracts' },
  ],
}
const COMMON = `Repo /home/user/bellwether (Bellwether: a Kleros court rules on a random sample of an x402 seller's sales; the liable share r̂ is refunded to every buyer of the epoch). Deadline Sun 6 Dec 17:00 UTC; now Fri 4 Dec ~07:15 UTC. Class D (live Kleros class on vault A, stock x402 exact rail) runs Sat 13:00 UTC and must not be put at risk.
Wei Wei's decision (docs/planning/decisions-log.md, 2 Dec): HYBRID rail — stock x402 exact first (done, live), then Diogo's kleros-x402 auth-capture escrow as a second rail so "refunds come from money that never left the buyer's escrow". Fortunato (Kleros) says demand today is for direct payment, but escrow is a strong backup story. Credit Diogo (kleros-x402).
READ: docs/planning/PLAN-UPDATES.md "Payment rails" section, docs/planning/kleros-reuse.md, docs/planning/research/x402-rail.md (§9 kleros-x402 reuse, escrow addresses, patch note), docs/spec/vault-v0.md, packages/contracts/src/BellwetherVault.sol, packages/facilitator, packages/seller, packages/buyers, packages/keeper, docs/security/*.md.
Known addresses (Arbitrum Sepolia, from kleros-reuse.md — verify on chain): AuthCaptureEscrow 0x3e1e17725899ce96AF5C95b9f95a9c74588cf622, ERC3009PaymentCollector 0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3, KlerosCaptureAuthorizer 0x6B4E7055e0aDdB5F31A39b5f2719da843b1Bc4c9. USDC 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d. KlerosCore 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479 court 8.
Source access: github.com may be blocked by the proxy; try WebFetch/raw.githubusercontent.com, codeload tarballs, npm packages (@x402/*, commerce-payments if published), and verified source on Arbiscan/Sourcify; at minimum read ABIs/bytecode behaviour on an anvil fork (Foundry at /tmp/claude-0/foundry-bin; anvil --fork-url https://sepolia-rollup.arbitrum.io/rpc on ports 8700-8799). A local clone may exist at /tmp/claude-0/repos/kleros-x402.
HARD RULES: NO real-network transactions in this workflow (fork only). Never read/print /mnt/project-files/hackathon/secrets; scripts load keys themselves. Do NOT change the deployed BellwetherVault semantics or the exact-rail path (facilitator settle via vault.settleX402, seller, keeper) in any way that could affect class D; new code goes beside it (new contracts, new packages or clearly separated modules), and all existing tests must keep passing. Commit only your files ('git commit <paths> -m ...', retry on index.lock; another workflow is auditing in parallel), messages ending with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
Do not push. 4 CPUs shared with another workflow: no parallel heavy builds.`
phase('Research')
const research = await agent(COMMON + `
TASK: verified fact sheet: (1) code and verified source of the three kleros-x402 contracts on Arbitrum Sepolia; AuthCaptureEscrow interface and semantics (PaymentInfo struct fields, operator role, authorize/capture/void/reclaim/refund, preApprovalExpiry/authorizationExpiry/refundExpiry, fees, partial capture then void, who may call what, tokenCollector, salt); ERC3009PaymentCollector (receiveWithAuthorization nonce derivation); KlerosCaptureAuthorizer (what it does, how Diogo uses the operator role, his dispute template/data mapping). (2) the x402 auth-capture/escrow scheme as Diogo used it (patch to x402 2.32.0; is there an official @x402 'escrow' or 'authcapture' scheme in 2.33.0?), client and facilitator. (3) whether the escrow lets a third party (our operator) capture a fraction and void the rest per payment, and what gas that costs (simulate on a fork). (4) constraints: expiries vs our epoch + court timing (class C took 1h25m from close to refunds; COURT_TIMEOUT 30 days). Cite sources. Return the fact sheet.`, { label: 'research:escrow', phase: 'Research' })

phase('Design')
const ANGLES = [
  'Operator-only: a BellwetherEscrowOperator is the escrow operator; it keeps its own sale ledger, response-root commit, VRF sampling, dispute filing and ruling-following (reusing BellwetherVault code by inheritance or a slimmed copy), and at settlement calls capture(1-r̂) and void per payment. Judge whether size limits and duplicated court logic are manageable.',
  'Bridge to the existing vault machinery: reuse a deployed or newly deployed BellwetherVault (same bytecode) for sampling and court, while escrowed payments are mirrored as sales (e.g. operator records a sale with amount and the escrow payment hash, holding no USDC; refunds executed via capture/void instead of vault USDC). Explore what minimal vault change (a new vault version for the escrow rail only) makes this clean, and whether it fits EIP-170.',
  'Minimal demo-scale: smallest safe contract that shows the property "refunds come from money that never left the buyer escrow" end to end with a real Kleros or fast-forward arbitrator, accepting limits (e.g. one epoch, small n), clearly labelled; prioritise safety and a working demo by Saturday night.',
]
const DESIGN = { type: 'object', properties: {
  title: { type: 'string' }, summary: { type: 'string' }, contracts: { type: 'string' }, offchain: { type: 'string' },
  security: { type: 'string' }, demo: { type: 'string' }, effortHours: { type: 'number' }, risks: { type: 'string' } },
  required: ['title', 'summary', 'contracts', 'offchain', 'security', 'demo', 'effortHours', 'risks'] }
const designs = await parallel(ANGLES.map((a, i) => () => agent(COMMON + `\nFacts:\n<facts>${research}</facts>\nTASK: design the escrow rail from this angle: ${a}\nBe concrete (signatures, who calls what, expiries, failure modes: court timeout, refused rulings, operator key loss, buyer reclaim after expiry, seller griefing, partial capture rounding). Return the design.`, { label: `design:${i}`, phase: 'Design', schema: DESIGN })))
const spec = await agent(COMMON + `\nFacts:\n<facts>${research}</facts>\nDesigns:\n${JSON.stringify(designs.filter(Boolean), null, 1)}\nTASK: judge (safety: no buyer or seller funds can be lost or stuck; does it really show escrowed refunds; reuse of Kleros/Diogo pieces; effort ≤ ~10 h; zero risk to class D; demo clarity), pick and synthesize, and write docs/spec/escrow-rail.md (goal, design, contracts with signatures, off-chain changes, dashboard, security, tests incl. fork tests against the real escrow, demo plan — a small live escrow class on Kleros court 8 or fast-forward, with a cost estimate, effort, what is cut). Commit it. Return the chosen design in 10 lines.`, { label: 'design:judge', phase: 'Design' })

phase('Build')
const build = await agent(COMMON + `\nSpec: docs/spec/escrow-rail.md (read it). Facts:\n<facts>${research}</facts>\nTASK: implement the spec: contracts + Foundry unit tests + fork tests against the real AuthCaptureEscrow/collector on Arbitrum Sepolia; off-chain (a separate facilitator/seller/buyer path for the escrow scheme, or extensions behind a flag that default off, plus keeper support for capture/void settlement, in a separate module or package); scripts for deploy and a demo class with --fork and live modes (state in a new state file). Full forge test and all package tests must pass. Commit. Return files, test counts, gas numbers, deviations.`, { label: 'build:escrow', phase: 'Build' })

phase('Review')
const FIND = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: {
  title: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] }, file: { type: 'string' }, scenario: { type: 'string' }, poc: { type: 'string' }, fix: { type: 'string' } },
  required: ['title', 'severity', 'file', 'scenario', 'poc', 'fix'] } } }, required: ['findings'] }
const LENSES = [
  'funds: can any party take, freeze or misroute escrowed funds; capture/void math and rounding; expiry races (authorization/refund expiry vs court timing), buyer reclaim, operator compromise, seller griefing the sample, replay, reentrancy, sale-ledger integrity (phantom or duplicate sales, attribution of payments to epochs).',
  'integration: correct use of AuthCaptureEscrow and the collector (PaymentInfo hashing, salts, nonces, fees), court flow parity with the vault (refused, spares, ruling 0, expire), facilitator/buyer scheme correctness, idempotent keeper settlement, and that nothing touches the exact rail or class D.',
]
const reviews = await parallel(LENSES.map((l, i) => () => agent(COMMON + `\nBuild report: <r>${build}</r>\nTASK: adversarial review of the escrow rail. Lens: ${l}\nReproduce each finding with a PoC in /tmp/claude-0/escrow-review/${i}/ (never edit the repo). Only real defects.`, { label: `review:${i}`, phase: 'Review', schema: FIND })))
const findings = reviews.filter(Boolean).flatMap(r => r.findings)
const fix = findings.length ? await agent(COMMON + `\nFindings: ${JSON.stringify(findings, null, 1)}\nTASK: verify each, fix real ones with regression tests, re-run all tests, write docs/security/escrow-review.md (per finding status). Commit. Return per-finding status.`, { label: 'fix:escrow', phase: 'Review' }) : 'no findings'

phase('Rehearse')
const rehearse = await agent(COMMON + `\nBuild: <r>${String(build).slice(0, 3000)}</r> Fix: <r>${String(fix).slice(0, 3000)}</r>\nTASK: full fork end-to-end of an escrow class (stock-or-patched x402 auth-capture buyers -> escrow -> sale ledger -> close -> VRF (play coordinator on fork) -> sample -> disclose -> file on real KlerosCore on the fork -> simulated rulings incl. one refused -> capture(1-r̂)/void per payment -> balances: buyers got r̂ back from escrow, seller got the rest, nothing stuck). Then write docs/escrow-runbook.md for a live run (commands, costs from balances read now, timing so it does not overlap class D Sat 13:00-15:00 UTC, what to publish after). Commit. Return the rehearsal summary and the live cost estimate.`, { label: 'rehearse:escrow', phase: 'Rehearse' })
return { research, spec, build, findings: findings.length, fix, rehearse }
