// Exported from the Claude Code session that built Bellwether (workflow run wf_159d61f7-e46).
// Workflow: friday-fixups. First run: 2026-12-04 03:10 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'friday-fixups',
  description: 'Fix leftovers from the polish pass: Chainlink prices baked at sync time, Uniswap fork tests robust to the existing pool, hero rule by watchdog note; rebuild and verify',
  phases: [ { title: 'Fix', detail: 'web price bake + hero rule; fork tests' }, { title: 'Verify', detail: 'tests, build, browser smoke' } ],
}
const COMMON = `Repo /home/user/bellwether. No transactions, no secrets (/mnt/project-files/hackathon/secrets is off-limits), reads only (NODE_USE_ENV_PROXY=1). Foundry at /tmp/claude-0/foundry-bin. Commit only your files ('git commit <paths> -m ...', retry on index.lock), messages ending with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
Do not push. Ports 3150-3199 only; stop what you start.`
phase('Fix')
const [web, fork] = await parallel([
  () => agent(COMMON + `
TASK (packages/web): (1) The epoch page and /me read Chainlink ETH/USD at each Uniswap conversion's past block; the primary Arbitrum Sepolia RPC has no archive state, so it falls back to other RPCs and logs console errors. Fix: in scripts/sync-data.ts, at build time, read the Chainlink price for each conversion (find the round whose updatedAt is the latest <= the conversion block timestamp via latestRoundData + getRoundData walking back, which uses current state; or use the price recorded in packages/uniswap/state/arbitrumSepolia.json if it is there) and bake it into the generated data keyed by tx hash. In the browser, use the baked price; for conversions newer than the build, use getRoundData-based lookup (current state, no archive) — never a historical-block eth_call. Keep the "price vs Chainlink" bps figures identical to docs/uniswap-demo.md. (2) Hero rule: treat an epoch as watchdog-claimed only if a published watchdog note exists for it (packages/watchdog data copied at sync), not just by claimant address. Add tests. Rebuild with NEXT_PUBLIC_BASE_PATH=/bellwether pnpm --filter @bellwether/web build; Playwright smoke home, A0, A1, ffwd epoch, seller watchdog, /me?address=<watchdog wallet>, /mechanism at 1440 light and 375 dark: 0 console errors (now none should come from historical reads), axe 0, no horizontal scroll. Commit.`, { label: 'fix:web-prices', phase: 'Fix' }),
  () => agent(COMMON + `
TASK (packages/contracts/test/uniswap/RefundConverter.fork.t.sol and any helper): the Uniswap fork tests assumed the pool (USDC/WETH9, fee 100, tick spacing 1, hookless; id 0xad77…7754) was uninitialized; it is now live and seeded on Arbitrum Sepolia, and the live converter has already converted 10 class C refunds (so those sales' refunds are no longer in the buyers' wallets). 8 of 39 fail at chain head. Make the fork tests robust: if the pool is already initialized, skip initialize and add test liquidity around the current tick (or deploy a fresh test-only pool key, e.g. a different fee/tickSpacing that is uninitialized, if that keeps the tests meaningful against the real PoolManager); pick class C sales whose refunds were not converted (check RefundConverted events / buyer balances) or deal USDC as needed; keep every assertion meaningful (effective price within bounds of the pool price, reentrancy, U-1 review tests). Run with FORK_RPC_URL=https://sepolia-rollup.arbitrum.io/rpc (and via an anvil fork) until 39/39 pass; also full 'forge test' unchanged elsewhere. Update TESTING.md's Uniswap section lines about the 8 failures. Commit.`, { label: 'fix:fork-tests', phase: 'Fix' }),
])
phase('Verify')
const verify = await agent(COMMON + `
Reports: <web>${web}</web> <fork>${fork}</fork>
TASK: independently verify: forge test (all) and the Uniswap fork tests with FORK_RPC_URL; pnpm vitest in packages/web, uniswap, ens; that packages/web/out is a fresh base-path build of HEAD's web source (rebuild if not); Playwright smoke as above with 0 console errors. Fix small issues and commit. Return pass/fail with numbers.`, { label: 'verify:fixups', phase: 'Verify' })
return { web, fork, verify }
