// Exported from the Claude Code session that built Bellwether (workflow run wf_0a2ea305-d32).
// Workflow: bellwether-ens-layer. First run: 2026-12-03 20:08 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'bellwether-ens-layer',
  description: 'ENS reputation layer: Sepolia ENSv2 names, per-seller resolvers, BellwetherENSWriter, vault->ENS sync, buyer guard; Sepolia-fork rehearsal; review + fix',
  phases: [
    { title: 'Build', detail: 'names+writer+roles; sync+guard' },
    { title: 'Rehearse', detail: 'full Sepolia-fork rehearsal' },
    { title: 'Review', detail: 'security review, verify, fix' },
  ],
}

const COMMON = `
You are on the Bellwether hackathon team (ETHGlobal Agentic Markets, From Scratch; deadline Sun 6 Dec 17:00 UTC). BellwetherVault v0.1 is LIVE on Arbitrum Sepolia (packages/ops/deployments/arbitrumSepolia.json); real Kleros cases 226-234 are in court. Another team (W2) is building packages/facilitator, seller, buyers, watchdog, keeper, ffwd right now — do not edit those.
READ FIRST: docs/spec/ens-layer.md (your spec), docs/planning/research/ens-v2.md (verified ENSv2 facts and gotchas: names are DNS-encoded bytes; grantRoles reverts, use grantSetterRoles; trust ensjs 5.4.0 + chain, not a git clone of contracts-v2), docs/spec/vault-v0.md (vault views: epochView, harmRate, disputeInfo, events).
Rules:
- Repo /home/user/bellwether. DO NOT git commit/push/reset. Your code goes in packages/ens (TypeScript ESM, viem, @ensdomains/ensjs@5.4.0 pinned) and packages/contracts/src/ens/BellwetherENSWriter.sol (+ tests in packages/contracts/test/ens/). Do NOT edit packages/contracts/src/BellwetherVault.sol. When running pnpm install and it fails due to a concurrent install, wait 20 s and retry (max 5). Foundry: export PATH=/tmp/claude-0/foundry-bin:$PATH (offline, via_ir; forge build may take ~30 s).
- RPCs: Sepolia https://ethereum-sepolia-rpc.publicnode.com ; Arbitrum Sepolia https://sepolia-rollup.arbitrum.io/rpc . Node network calls need NODE_USE_ENV_PROXY=1. Anvil forks on YOUR port only (given below).
- Keys only via packages/ops/lib/keys.ts (extend it to create ENS_KEEPER_PK in /mnt/project-files/hackathon/secrets/bellwether-keys.env if missing — append, never rewrite existing keys; print addresses only). Never print or commit key values; never put them in LLM context.
- NEVER send a transaction to a real network. Fork only (anvil --fork-url Sepolia). The conductor runs the real registration.
- ~60-75 min per agent. Report only what you ran.`

const REPORT = {
  type: 'object',
  properties: {
    done: { type: 'boolean' }, summary: { type: 'string' }, howToRun: { type: 'string' },
    filesChanged: { type: 'array', items: { type: 'string' } }, testsPassing: { type: 'string' },
    openIssues: { type: 'array', items: { type: 'string' } },
  },
  required: ['done', 'summary', 'howToRun', 'filesChanged', 'testsPassing', 'openIssues'],
}

phase('Build')
const [names, sync] = await parallel([
  () => agent(`${COMMON}
YOUR TASK (Sepolia anvil fork on port 8570): spec §1-§2. (1) BellwetherENSWriter.sol with Foundry unit tests (keeper-only, monotonic counters, writes all keys in one call through a resolver interface; mock resolver in tests). Read the live PermissionedResolver ABI/selectors from the chain (cast) and ensjs 5.4.0 to get setText/setAddress/setData/grantSetterRoles signatures exactly right. (2) packages/ens/scripts/setup.ts: idempotent, resumable (state in packages/ens/state/<network>.json): mint/approve MockUSDC, commit (wait 60 s; on the fork advance time), register bellwether.eth with a UserRegistry subregistry, deploy one PermissionedResolver proxy per seller (VerifiableFactory), deploy the writer, grant the writer key-scoped ROLE_SET_TEXT on every eth.bellwether.* key + ROLE_SET_ADDRESS, grant the seller key-scoped text roles on its own keys, register sage.bellwether.eth (owner SELLER_A address) and atlas.bellwether.eth (owner SELLER_B address) with roleBitmaps excluding SET_RESOLVER and UNREGISTER, set the address record (coin type 2148905262 = vault) and ENSIP-31 payment-preference data, and seller-writable ENSIP-26 agent-endpoint[x402] and agent-context (written with the seller key). (3) Prove on the fork: names resolve through the Universal Resolver (viem getEnsText / getEnsAddress with coinType), the writer can write an eth.bellwether.* key, the SELLER key cannot write it (expect EACUnauthorizedAccountRoles) and cannot change the resolver, and the writer cannot touch agent-context. Report the exact Sepolia ETH and MockUSDC the real run needs (deployer has ~0.052 Sepolia ETH). Return REPORT.`, { label: 'ens-names+writer', phase: 'Build', schema: REPORT }),
  () => agent(`${COMMON}
YOUR TASK (anvil port 8571 if you need a fork): spec §3-§5. (1) packages/ens/src/record.ts: compute each seller's record from its vault(s) on Arbitrum Sepolia using read calls/events only (lifetime Σliable/Σdecided over Ruled/Settled court epochs, Wilson 95% interval, cases ruled, epochs ruled, sales covered, refunded USDC from Refund/Distributed events, last case link, source tx = the latest finalize/distribute tx). Unit-test the Wilson math (e.g. 2/5 -> 0.12-0.77 roughly; verify exact numbers) and the aggregation against a recorded fixture of real vault reads (read the live vaults A and B now — they are InCourt, so also build a synthetic fixture for ruled epochs). (2) packages/ens/scripts/sync.ts: --network sepolia|fork --once|--loop; reads records live via the Universal Resolver, writes through the writer contract only when changed (ABI from packages/contracts/out once the other agent's BellwetherENSWriter compiles — coordinate by reading packages/contracts/src/ens/ when it exists; until then code against the spec's writeRecord(resolver, dnsName, Record) and adapt), writes data/ens-status.json. (3) packages/ens/src/guard.ts: resolveSeller(name) and guardedFetch(name, url, {maxHarmRate, minCases}) wrapping the stock @x402/fetch 2.33.0 client: refuse before paying if harm rate too high, if PaymentRequirements.payTo != the ENS address record, or the asset isn't in payment-preference; tests with a mocked resolver and a mocked 402 response (no real network). (4) a tiny CLI packages/ens/scripts/lookup.ts <name> printing the live record. Return REPORT.`, { label: 'ens-sync+guard', phase: 'Build', schema: REPORT }),
])

phase('Rehearse')
const reh = await agent(`${COMMON}
YOUR TASK (two anvil forks: Sepolia on port 8572, Arbitrum Sepolia on 8573): full rehearsal of the ENS layer end to end and glue fixes in packages/ens only (and the writer if a test proves a bug). Run setup.ts on the Sepolia fork; on the Arbitrum fork, finish one live vault's epoch by impersonating KlerosCore to rule (e.g. vault A epoch 0: rule 227-231 with rulings 2,2,2,1,1 → finalize → distribute) so it has ruled state; run sync.ts --network fork (pointed at both forks) and show sage.bellwether.eth resolves to harm-rate 0.40 with the CI and refunded amount and the source tx; run the guard: maxHarmRate 0.2 refuses Sage before any payment; a mocked Atlas at 0.00 passes the guard. Then print the exact real-network runbook (commands, ETH/MockUSDC per step). Reports: names=${JSON.stringify(names || {}).slice(0, 3000)} sync=${JSON.stringify(sync || {}).slice(0, 3000)}. Return REPORT.`, { label: 'ens-rehearsal', phase: 'Rehearse', schema: REPORT })

phase('Review')
const FINDINGS = { type: 'object', properties: { summary: { type: 'string' }, findings: { type: 'array', items: { type: 'object', properties: {
  id: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] }, title: { type: 'string' }, file: { type: 'string' }, description: { type: 'string' }, suggestedFix: { type: 'string' },
}, required: ['id', 'severity', 'title', 'file', 'description', 'suggestedFix'] } } }, required: ['summary', 'findings'] }
const rev = await agent(`${COMMON}
YOUR TASK: adversarial review (read-only; PoCs under /tmp/claude-0/ens-poc/) of packages/ens and packages/contracts/src/ens. Can the seller scrub or alter its eth.bellwether.* record, repoint its resolver, unregister, or transfer the name in a way that drops the record? Can the keeper key, if stolen, do more than write plausible-but-monotonic records? Are the role grants exactly scoped (no ROOT_RESOURCE grants to the writer or the seller)? Does the guard fail closed (refuse on resolution errors, missing records, mismatched payTo/asset, network mismatch)? Is the record computation correct and free of hand-typed values? Any key material in the repo tree? Rehearsal report: ${JSON.stringify(reh || {}).slice(0, 3000)}. Return FINDINGS.`, { label: 'ens-review', phase: 'Review', schema: FINDINGS, effort: 'high' })
const VERDICT = { type: 'object', properties: { real: { type: 'boolean' }, reason: { type: 'string' }, bestFix: { type: 'string' } }, required: ['real', 'reason', 'bestFix'] }
const verified = await parallel((rev ? rev.findings : []).map(f => () => agent(`${COMMON}
Adversarially verify ONE finding (read-only; throwaway tests under /tmp/claude-0/ens-verify-${f.id}/). Try to refute; if unsure after a real attempt, real=true. Finding: ${JSON.stringify(f)}`, { label: `verify:${f.id}`, phase: 'Review', schema: VERDICT }).then(v => ({ ...f, verdict: v }))))
const confirmed = verified.filter(Boolean).filter(f => f.verdict && f.verdict.real)
const fix = confirmed.length ? await agent(`${COMMON}
YOUR TASK (forks on ports 8574/8575): fix every confirmed finding (smallest correct fix + test), re-run packages/ens tests, forge tests for the writer, and re-run the fork rehearsal (setup + sync + guard). Write docs/security/ens-review.md (all findings with verdicts and fixes). Confirmed: ${JSON.stringify(confirmed.map(f => ({ id: f.id, severity: f.severity, title: f.title, file: f.file, description: f.description, fix: f.verdict.bestFix }))).slice(0, 15000)} Rejected: ${JSON.stringify(verified.filter(Boolean).filter(f => !(f.verdict && f.verdict.real)).map(f => ({ id: f.id, title: f.title, reason: f.verdict ? f.verdict.reason : 'n/a' }))).slice(0, 4000)}`, { label: 'ens-fix', phase: 'Review', schema: REPORT }) : null
return { names, sync, reh, confirmed: confirmed.map(f => `${f.severity} ${f.id} ${f.title}`), fix }
