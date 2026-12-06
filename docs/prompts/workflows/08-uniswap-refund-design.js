// Exported from the Claude Code session that built Bellwether (workflow run wf_9b7f0bd6-7e5).
// Workflow: uniswap-refund-design. First run: 2026-12-04 00:37 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'uniswap-refund-design',
  description: 'Design refunds in the buyer preferred asset via Uniswap on Arbitrum Sepolia: research live Uniswap deployments, three independent designs, judge panel, synthesized spec',
  phases: [
    { title: 'Research', detail: 'live Uniswap v4/v3 contracts and tooling on Arbitrum Sepolia' },
    { title: 'Design', detail: 'three independent designs' },
    { title: 'Judge', detail: 'score and synthesize a spec' },
  ],
}
const COMMON = `
Repo /home/user/bellwether (Bellwether, ETHGlobal Agentic Markets, deadline Sun 6 Dec 17:00 UTC; it is now Fri 4 Dec ~01:00 UTC). Read README.md, docs/spec/vault-v0.md, docs/spec/ens-layer.md, docs/planning/prizes.md (Uniswap row: "Build with Uniswap", From Scratch, needs any part of the Uniswap stack, public repo, FEEDBACK.md, README pointing to exact contracts and lines), docs/planning/architecture.md, packages/contracts/src/BellwetherVault.sol, docs/security/night2-review.md.
Constraints: the live vaults on Arbitrum Sepolia are already deployed and hold the real court history (cases 226-239); BellwetherVault runtime is ~24,500 bytes, under 100 bytes from the EIP-170 limit, so adding swap logic inside the vault is not possible without removing features. A redeploy of a new vault for new classes is possible (class D is planned for Sat 13:00 UTC on Kleros court 8) but the old vaults stay. USDC is Circle's 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d (6 decimals). The deployer has ~0.0146 ETH on Arbitrum Sepolia (more requested) and ~34 USDC. ENSIP-31 payment preference records are on the seller names; buyers are x402 agents with plain EOAs (stock @x402/fetch client). Never read/print secrets (/mnt/project-files/hackathon/secrets). Don't send transactions. Network: NODE_USE_ENV_PROXY=1 for node; Foundry at /tmp/claude-0/foundry-bin (anvil/cast work with --fork-url https://sepolia-rollup.arbitrum.io/rpc).
`
phase('Research')
const research = await agent(COMMON + `
TASK: establish verified facts, with sources, about using Uniswap on Arbitrum Sepolia (chain 421614) right now:
- Official v4 PoolManager, PositionManager, Universal Router, Quoter, StateView, Permit2 addresses on Arbitrum Sepolia (docs.uniswap.org deployments page, the v4-periphery / sdks repos); confirm each has code on chain with cast code / eth_getCode.
- v3 factory/router/quoter addresses on Arbitrum Sepolia, likewise verified.
- Whether any pool with Circle USDC (0x75fa…) and WETH (find canonical WETH on Arbitrum Sepolia: 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73?) exists with liquidity on v3 or v4; if not, what it takes to create and seed one (min liquidity, ticks, gas estimate on an anvil fork).
- Whether the Uniswap Trading API supports Arbitrum Sepolia (likely not); the v4 SDK / Universal Router command encoding for a single exact-input swap; a v4 hook example relevant to us (e.g. a hook that... only note if relevant).
Use web search/fetch and on-chain checks via cast on a fork. Return a concise fact sheet with addresses, verified-on-chain yes/no, and links.`, { label: 'research:uniswap', phase: 'Research' })

phase('Design')
const ANGLES = [
  'Minimal and safe: no change to the deployed vaults. Something that sits beside them (e.g. a RefundConverter the buyer opts into, a keeper step, or a router) and still makes the Uniswap integration real, on-chain and demo-able on the existing class refunds or class D.',
  'Best story: tie ENS and Uniswap into one flow — the buyer agent publishes (or the system reads) a preferred refund asset (ENSIP-31-style record) and its Bellwether refund arrives in that asset through a Uniswap v4 pool, possibly via a v4 hook that is itself meaningful to Bellwether. Allowed to require a new vault version for class D if it fits the size limit (state what is removed or moved out).',
  'Agent-side: the buyer agent kit (packages/buyers) or a new refund agent watches Refund events and converts refunds via Universal Router / v4 per the buyer\'s own preference, or the seller side converts holdback; judge whether this is credible as "integrating Uniswap" and the effort vs payoff.',
]
const DESIGN = { type: 'object', properties: {
  title: { type: 'string' }, summary: { type: 'string' }, flow: { type: 'string' },
  contracts: { type: 'string', description: 'new/changed contracts with key functions and lines of code estimate' },
  offchain: { type: 'string' }, security: { type: 'string', description: 'risks: slippage, MEV, griefing distribute, approvals, failure fallback to USDC' },
  demo: { type: 'string', description: 'what the judge sees, links' }, effortHours: { type: 'number' }, risks: { type: 'string' },
}, required: ['title', 'summary', 'flow', 'contracts', 'offchain', 'security', 'demo', 'effortHours', 'risks'] }
const designs = await parallel(ANGLES.map((a, i) => () => agent(COMMON + `
Verified Uniswap facts:
<facts>${research}</facts>
TASK: design how Bellwether uses Uniswap for this prize from this angle: ${a}
Be concrete (function signatures, which pool, who pays gas, fallback when a swap fails so a refund is never lost or blocked, how it shows on the dashboard). Check feasibility against the code (read the vault's distribute/Refund/claimOwed paths). Return the design.`, { label: `design:${i}`, phase: 'Design', schema: DESIGN })))

phase('Judge')
const spec = await agent(COMMON + `
Verified Uniswap facts:
<facts>${research}</facts>
Three candidate designs:
${JSON.stringify(designs.filter(Boolean), null, 1)}
TASK: act as a judge panel (score each on: prize fit — would Uniswap judges see a real, non-cosmetic integration; story fit with Bellwether and ENS; safety — a refund can never be lost or blocked; effort vs ~10 h available; demo clarity). Then write the final spec, picking the winner and grafting the best parts of the others, to docs/spec/uniswap-refunds.md (sections: goal, design, contracts with signatures, off-chain changes, dashboard changes, security and fallbacks, test plan incl. anvil fork test against the real Uniswap contracts, demo beat, FEEDBACK.md outline, effort, what's cut). Write in plain full sentences. Don't commit. Return the scores, the chosen design in 10 lines, and the open product questions for Wei Wei (at most 2).`, { label: 'judge:spec', phase: 'Judge' })
return { research, spec }
