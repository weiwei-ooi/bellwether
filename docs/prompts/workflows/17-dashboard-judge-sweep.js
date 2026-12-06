// Exported from the Claude Code session that built Bellwether (workflow run wf_40dc5d62-8bf).
// Workflow: dashboard-judge-sweep. First run: 2026-12-04 13:53 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'dashboard-judge-sweep',
  description: 'Click-through bug sweep and first-time-visitor clarity review of the Bellwether dashboard and README, with reproduction of every finding',
  phases: [
    { title: 'Sweep', detail: 'one agent per page group / lens' },
    { title: 'Reproduce', detail: 'independent reproduction of each finding' },
  ],
}

const COMMON = `
You are reviewing the Bellwether hackathon dashboard (ETHGlobal Agentic Markets) before the owner, a non-developer, walks through it and before judges see it. Bellwether: x402 buyers pay a seller's vault per call; a random sample of sales (Chainlink VRF) goes to a Kleros court (testnet, AI juror); the liable share r̂ is refunded to every buyer in the epoch from a holdback. ENS names carry each seller's court-measured harm rate. Optional Uniswap v4 conversion of refunds to ETH.

Setup (already running, do not restart): static export served at http://127.0.0.1:3150/bellwether/ (same build as the live GitHub Pages site https://weiwei-ooi.github.io/bellwether/, which you cannot reach from here). Source: /home/user/bellwether/packages/web (Next.js static export; components in src/components, logic in src/lib, baked data in src/generated). Repo docs in /home/user/bellwether.

Routes that exist: / , /mechanism/ , /epoch/ , /me/ , /seller/ , /seller/sage.bellwether.eth/ , /seller/atlas.bellwether.eth/ , /seller/watchdog.bellwether.eth/ , /vault/<addr>/epoch/<n>/ for vaults 0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9 (smoke, epochs 0,1), 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179 (vault A "Sage", epochs 0,1,2), 0x505Dd72a254C5bD2d3375c558284b77B609b4734 (vault B "Atlas", 0,1), 0xe7E47d5B726e790918D22D41C877D7E31cAc810d (fast-forward demo vault with a mock arbitrator, clearly labelled not Kleros, 0,1). Always use the /bellwether base path and trailing slash.

Browser: use Playwright from Node: write .cjs scripts in your own dir /tmp/claude-0/sweep/<your-label>/ and run them with NODE_PATH=$(npm root -g) node script.cjs. Launch with chromium.launch({ proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' }, args:['--ignore-certificate-errors'] }) so live RPC reads work. Wait for networkidle plus ~4s because pages read chain data live. Use deviceScaleFactor 1. Do not run "playwright install".

KNOWN, NOT FINDINGS: (1) console "ERR_TUNNEL_CONNECTION_FAILED" for arbitrum-sepolia.drpc.org or other RPC hosts blocked by this sandbox's proxy (but DO report it if a failed RPC leaves the page visibly broken, stuck loading, or showing wrong numbers with no fallback); (2) external links to arbiscan, klerosboard/kleros court, ipfs gateways, app.ens.domains, github cannot be opened from here: check their URL shape/targets are correct instead of loading them; (3) class D and the escrow live run happen Saturday, so their data is absent by design; (4) the fast-forward vault uses a mock arbitrator on purpose.

Rules: READ-ONLY. Do not edit any repo file, do not commit, do not run anything with BELLWETHER_LIVE or ESCROW_LIVE, never read /mnt/project-files/hackathon/secrets/ or any .env. Report only concrete, reproducible problems with evidence (URL, exact visible text, selector, viewport, screenshot path, and the source file+line you believe causes it). No style nitpicks that a judge would not notice. Severity: blocker (broken page/feature, wrong number, crash, dead primary link), major (clearly confusing or misleading to a first-time visitor, broken secondary link, layout breakage), minor (small but real), polish (wording that would noticeably help). Keep findings deduplicated within your own report. If you find nothing in your scope, return an empty list.`

const FINDINGS = {
  type: 'object',
  properties: {
    coverage: { type: 'string', description: 'what you actually checked: pages, viewports, number of links/buttons exercised' },
    findings: { type: 'array', items: { type: 'object', properties: {
      title: { type: 'string' },
      page: { type: 'string' },
      severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'polish'] },
      kind: { type: 'string', enum: ['bug', 'clarity', 'data', 'link', 'layout', 'a11y'] },
      evidence: { type: 'string', description: 'repro steps, exact text, viewport, screenshot path' },
      cause: { type: 'string', description: 'source file:line and why, if known' },
      suggested_fix: { type: 'string' },
    }, required: ['title', 'page', 'severity', 'kind', 'evidence', 'suggested_fix'] } },
  },
  required: ['coverage', 'findings'],
}

const GROUPS = [
  { key: 'home', prompt: `Scope: the home page / at 1280x900. Click EVERY link, button, toggle (theme toggle, nav items, "How" links, hero controls, cards) and confirm each internal link lands on an existing page with content, and each external href is well-formed and points at the right thing (right chain explorer for the chain: Arbitrum Sepolia = sepolia.arbiscan.io, Ethereum Sepolia = sepolia.etherscan.io; right address/tx). Check every number shown is internally consistent (e.g. totals vs breakdowns) and matches the baked data in src/generated. Check theme toggle in both modes for unreadable text.` },
  { key: 'mechanism-epoch', prompt: `Scope: /mechanism/ and /epoch/ at 1280x900. Exercise every interactive element (inputs, sliders, buttons, links). Try edge inputs on any form (empty, garbage, an address with wrong checksum, a huge number, negative). Verify formulas and worked examples on /mechanism/ are mathematically right (recompute them) and consistent with contracts in /home/user/bellwether/packages/contracts (e.g. refund = price * liable/decided with floor rounding, k+2 spares, holdback).` },
  { key: 'sellers', prompt: `Scope: /seller/ and the three /seller/<name>/ pages at 1280x900. Click every link and button. Check harm-rate numbers, intervals, case counts and refund totals agree between the seller list, each seller page, the vault epoch pages, and src/generated data. Check the ENS-related displays (records, coin type, links to app.ens.domains on Sepolia) are correct. Check the watchdog (non-vault agent profile) page makes sense to a first-time visitor.` },
  { key: 'vault-epochs', prompt: `Scope: all 10 /vault/<addr>/epoch/<n>/ pages at 1280x900. On each, click every sale/case row, expanders, tabs, links (Kleros case links, tx links, IPFS evidence links: check URL shape and that CIDs look valid). Check per-epoch numbers: sampled k, liable/decided, r̂, refund per buyer, holdback, totals, status labels (open/closed/ruled/finalized/distributed) are consistent with each other and with src/generated data. Pay special attention to vault A epoch 2 (open and stale) and smoke epoch 1, and to how empty or unfinished epochs are presented. Also try a non-existent epoch number and a non-existent vault address URL and report what a visitor sees.` },
  { key: 'me-404', prompt: `Scope: /me/ (buyer lookup) and the 404 page. Exercise the lookup with: empty input, garbage, a valid but unrelated address (0x000000000000000000000000000000000000dEaD), a lowercase address, an ENS name if supported, and a real buyer address from the vault data (find one in src/generated or packages/showcase/data). Check results, loading states, error messages, and that refund amounts shown for a real buyer match the data. Then load a few bad URLs (/bellwether/nope/, /bellwether/seller/nobody.eth/) and check the 404 page links back properly with the base path.` },
  { key: 'mobile-a11y', prompt: `Scope: every route listed above at a 390x844 phone viewport (use Playwright devices['iPhone 13'] or set viewport + isMobile) in BOTH light and dark mode (use the site theme toggle or emulate colorScheme). Report horizontal page scroll (document.scrollingElement.scrollWidth > innerWidth), overlapping or clipped text, tables that overflow without a scroll container, tap targets that are unusable, low-contrast text, and the nav being unusable on mobile. Also a quick keyboard pass on the home page (Tab order reaches nav and primary links, visible focus). Take screenshots and give their paths.` },
  { key: 'data-truth', prompt: `Scope: data correctness. For each headline number on the home page and each vault epoch page (cases ruled, sales covered, USDC refunded, refund tx count, harm rates and intervals, Uniswap conversion amounts), trace it to its source (src/generated JSON, scripts/sync-data.ts, docs/showcase.md, docs/uniswap-demo.md) and, where cheap, verify against chain with a small viem script (cd /home/user/bellwether/packages/web; run with NODE_USE_ENV_PROXY=1 npx tsx script.ts; RPC https://sepolia-rollup.arbitrum.io/rpc). Report any number that is wrong, stale relative to chain, double-counted, or that disagrees between pages or docs. Also check the statistical interval method stated on the site matches the code in src/lib/stats.ts.` },
  { key: 'judge-clarity', prompt: `Scope: first-time-visitor clarity. Pretend you are an ETHGlobal judge (technical but with 60 seconds) and, separately, the project owner who is NOT a developer. Read the whole site in the order a visitor would (home, then whatever the home page leads to). Report: places where the core idea is not clear within the first screen; jargon used before it is explained (r̂, epoch, holdback, k, VRF, ENSIP numbers, x402) ; labels that could be misread; anything that sounds like an overclaim (e.g. implying mainnet, real money, or many independent jurors when it is one testnet AI juror); inconsistent naming of the same thing across pages; dead ends with no next step. For each, give the exact current text and a concrete short replacement. Be selective: only changes that would materially help understanding or honesty; at most ~15 findings, ranked.` },
  { key: 'readme-docs', prompt: `Scope: /home/user/bellwether/README.md, TESTING.md, FEEDBACK.md, docs/CREDITS.md, docs/showcase.md, docs/uniswap-demo.md, docs/live-demo.md as a judge would read them on GitHub. Check every relative link resolves to a file that exists in the repo (git ls-files), every anchor exists, every absolute link is well-formed (explorer URLs for the right chain, the dashboard URL https://weiwei-ooi.github.io/bellwether/), contract addresses quoted match packages/*/deployments or the dashboard config (src/lib/config.ts), numbers quoted agree with the dashboard data, commands in TESTING.md actually exist in package.json scripts, and nothing overclaims. Note any leftover TODO / placeholder / DRAFT text a judge would see (list them; some are intentionally waiting on the owner: "How it was built" DRAFT, conflict-of-interest placeholder, Uniswap form link; still list them, marked as known).` },
]

const VERDICT = {
  type: 'object',
  properties: {
    real: { type: 'boolean' },
    reproduced: { type: 'boolean' },
    notes: { type: 'string', description: 'what you ran and saw' },
    severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'polish'] },
    fix: { type: 'string', description: 'the precise fix: file, current text/code, replacement' },
  },
  required: ['real', 'reproduced', 'notes', 'severity', 'fix'],
}

const results = await pipeline(
  GROUPS,
  g => agent(`${COMMON}\n\n${g.prompt}`, { label: `sweep:${g.key}`, phase: 'Sweep', schema: FINDINGS }),
  (r, g) => r ? parallel(r.findings.map((f, i) => () =>
    agent(`${COMMON}\n\nIndependently reproduce or refute this reported finding from a dashboard/README review. Be skeptical: re-run it yourself; mark real=false if it does not reproduce, is one of the KNOWN non-findings, is a sandbox artifact, is a matter of taste a judge would not notice, or the suggested change would make things worse or less honest. For clarity findings, real=true only if a first-time visitor would plausibly be confused or misled AND your fix is clearly better. Re-rate severity. Give a precise fix (file, exact current text/code, replacement).\n\nFINDING (from ${g.key}):\n${JSON.stringify(f, null, 2)}`,
      { label: `repro:${g.key}#${i}`, phase: 'Reproduce', schema: VERDICT })
      .then(v => ({ group: g.key, ...f, verdict: v })))).then(a => ({ group: g.key, coverage: r.coverage, items: a.filter(Boolean) })) : null,
)
const all = results.filter(Boolean)
return {
  coverage: all.map(x => ({ group: x.group, coverage: x.coverage })),
  confirmed: all.flatMap(x => x.items).filter(x => x.verdict && x.verdict.real),
  rejected: all.flatMap(x => x.items).filter(x => !x.verdict || !x.verdict.real).map(x => ({ group: x.group, title: x.title, why: x.verdict ? x.verdict.notes : 'no verdict' })),
}
