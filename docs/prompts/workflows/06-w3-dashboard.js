// Exported from the Claude Code session that built Bellwether (workflow run wf_1b575ce1-97e).
// Workflow: w3-dashboard. First run: 2026-12-03 21:33 UTC. This is the script as it was run, unedited below this header.
// The prompts given to each Claude agent are the template strings inside it.

export const meta = {
  name: 'w3-dashboard',
  description: 'Build the Bellwether live dashboard (packages/web), QA it in a headless browser, review it from three angles, fix, and verify',
  phases: [
    { title: 'Build', detail: 'scaffold Next.js static export, chain data layer, all pages' },
    { title: 'QA', detail: 'Playwright screenshots phone/laptop light/dark, console errors, axe/Lighthouse a11y, fix' },
    { title: 'Review', detail: 'data accuracy vs chain, design critique, security + a11y' },
    { title: 'Fix', detail: 'apply confirmed review findings' },
    { title: 'Verify', detail: 'final build + screenshots + report' },
  ],
}

const COMMON = `
You are working in the Bellwether repo at /home/user/bellwether (pnpm workspace, Node 22, pnpm 9). Bellwether: a Kleros court rules on a random sample of an x402 seller's sales; the share ruled liable is the harm rate r̂ and every buyer in the epoch is refunded r̂ × what they paid from a holdback. Hackathon project (ETHGlobal Agentic Markets); the dashboard is what judges see first and what the demo video is filmed on.

READ FIRST: docs/spec/w3-dashboard.md (THE spec for this work), docs/spec/vault-v0.md (vault states, events, views), docs/spec/ens-layer.md, docs/showcase.md (night-1 classes, intended labels, rulings), packages/ops/deployments/arbitrumSepolia.json, packages/ens/state/sepolia.json, packages/ens/data/ens-status.json, packages/keeper/data/keeper-status.json, packages/contracts/src/BellwetherVault.sol (ABI source; compiled ABI in packages/contracts/out/BellwetherVault.sol/BellwetherVault.json if present), packages/ens/src/resolve.ts and record.ts (how ENS records are read).

Live facts:
- Arbitrum Sepolia (421614). Vaults: smoke 0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9 (epoch 0, k=1, case 226), A "Sage Research API" 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179 (epoch 0 = night-1 class, cases 227-231, ruled 2/5 liable, 150 buyers refunded 0.008 USDC each; epoch 1 = class C, 65 real x402 sales, claim opened by the watchdog, currently Closed and going to court tonight), B "Atlas Data API" 0x505Dd72a254C5bD2d3375c558284b77B609b4734 (epoch 0, audit route, cases 232-234, 0/3 liable). All night-1 juror votes matched the planted labels.
- KlerosCore 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479 (court 8), DisputeKitClassic 0x0c38f115D001d3b5bBec5e8D44f78C7B61A27D94 (VoteCast events carry the justification), EvidenceModule 0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397. Kleros case page URL: https://v2-testnet.kleros.builders/#/cases/<id>/overview . Arbiscan: https://sepolia.arbiscan.io .
- Circle USDC (6 decimals) 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d.
- Sepolia ENS (ENSv2): sage.bellwether.eth, atlas.bellwether.eth; text keys eth.bellwether.* ; address record coin type 2147905262 = vault on Arbitrum Sepolia. Read via viem getEnsText/getEnsAddress against Sepolia (Universal Resolver 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe — check packages/ens for the exact address and how it is called).
- Public RPCs: https://sepolia-rollup.arbitrum.io/rpc and https://ethereum-sepolia-rpc.publicnode.com (plus a fallback such as https://arbitrum-sepolia-rpc.publicnode.com / https://sepolia.drpc.org). Public RPCs cap getLogs block ranges: start from the vault deploy blocks (find them in the deployments/state files or via the deploy tx receipts) and chunk ranges.

HARD RULES:
- Never send a transaction, never read or print anything under /mnt/project-files/hackathon/secrets/ or any *.env with keys, never put keys in code. The dashboard is read-only.
- Do not edit packages/contracts, packages/keeper, packages/seller, packages/facilitator, packages/ens/src, packages/ops (read them freely). Your area is packages/web (plus docs if needed).
- Background processes are running on ports 4021 and 4022 (seller and facilitator for a live class). Do NOT kill node processes you did not start and do not use those ports. Use port 3100-3199 for any local server you start, and stop what you start when done.
- Ground truth (planted honest/cheat labels) may only be shown for epochs that are ruled. Vault A epoch 1 is in court right now: its labels must NOT appear anywhere in packages/web (not in public/, not in source, not in the build output). The ground-truth generator must check on-chain that an epoch is ruled before including its labels.
- Don't run 'git push'. Commit locally with clear messages ending with:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01FHyF837FFUmAAReWXsC5gC
  Only stage files under packages/web (and docs you changed); leave other modified/untracked files alone.
- Outbound HTTPS from this container goes through a proxy; read /root/.ccr/README.md for how to make node, pnpm and the Playwright Chromium reach the network (Node scripts need NODE_USE_ENV_PROXY=1). Chromium + Playwright are preinstalled: require('playwright') works, do not run 'playwright install'. For Chromium to reach public RPCs, launch with the proxy from the env (proxy: {server: process.env.HTTPS_PROXY}) and trust the CA as the README says.
- The machine has 4 CPUs; keep builds single and don't start parallel heavy processes.
`

phase('Build')
const build = await agent(COMMON + `
TASK: Build packages/web exactly per docs/spec/w3-dashboard.md.

Key design points:
- Next.js App Router, output: "export", TypeScript, Tailwind, viem in the browser. Package name @bellwether/web. Scripts: dev, build (static export to out/), typecheck. Configurable basePath via env NEXT_PUBLIC_BASE_PATH (GitHub Pages will serve under /bellwether) — all internal links and fetches of public/ files must respect it.
- Static export + dynamic data: generate static params at build time for every known vault and epoch (read deployments json at build; epochs via on-chain epoch count read at build, falling back to the known ones), AND make the page fully client-rendered from the chain, so a fresh epoch is also reachable via a query-string route (e.g. /epoch/?vault=0x..&n=1). The /seller/[ens-name] route: generate params for sage.bellwether.eth and atlas.bellwether.eth. Everything shown must be fetched live in the browser at page load; the build-time data is only for routing.
- lib/chain.ts: viem public clients with fallback transports, chunked getLogs, memory + localStorage cache with short TTL in try/catch, typed loaders: listVaults, epochView(vault, n), sales of an epoch (Sale events: buyer, amount, slot index, tx hash), sample + disputes (slot -> dispute id -> ruling, refused/replacement), refunds (Refund/Distributed events with tx hashes), timeline events with tx links, Kleros dispute period/ruling from KlerosCore, juror justifications from DisputeKitClassic VoteCast, Case file evidence (EvidenceModule Evidence events → JSON/IPFS; IPFS gateway https://cdn.kleros.link/ipfs/ ... check packages/showcase/src/ipfs.ts and format.ts for the formats), ENS records (lib/ens.ts) resolving seller name → vault via addr coin 2147905262 and the eth.bellwether.* text records.
- Wilson 95% interval computed in a small tested pure function (match packages/ens/src/record.ts rounding).
- Pages: home, epoch hero view (dot grid one dot per sale; sampled dots marked and linking to the real Kleros case; ruling badges; harm-rate gauge with Wilson CI; "every buyer refunded X% of what they paid" with a refund wave animation that respects prefers-reduced-motion, each refunded dot linking to its Arbiscan tx; claim vs audit origin; timeline with tx links; a side panel for a sampled sale with question, answer, cited excerpt from the Case file, juror justification), seller page (live ENS record, epochs, "what a buyer agent sees" guard decision at a slider max harm rate, mirroring packages/ens/src/guard.ts logic: refuse when harmRate > max with at least minCases), buyer lookup /me (paste address, no wallet: sum Refund events to that address across all vaults), /mechanism (economics explainer, honest limits, credits per docs/CREDITS.md).
- Design: calm, editorial, a court and a ledger. Neutral background, one accent for refunded, one for liable, tabular numbers, 16px gutters, no horizontal scroll at 375px, light+dark via CSS variables (prefers-color-scheme plus a toggle), visible focus states, AA contrast, no emoji, no stock illustrations, no gradients for show. Every number links to its on-chain source. Loading skeletons and clear error states with retry.
- Treat every on-chain/IPFS/ENS string as untrusted: render as text only (never dangerouslySetInnerHTML), only allow http(s) links, and only to expected hosts for "source" links (arbiscan, kleros.builders, ipfs gateways).
- public/ground-truth.json: generated by packages/web/scripts/ground-truth.ts from docs/showcase.md / packages/ops/state files for night-1 epochs ONLY IF on-chain the epoch is ruled (it is, for smoke 0, A 0, B 0). Never include A epoch 1 now. Shown next to rulings as "court agreed with the planted label N/N".
- Add vitest unit tests for the pure functions (wilson, harm-rate math, slot/dispute mapping, guard decision, URL sanitizer).
- Make 'pnpm --filter @bellwether/web build' produce a working static export in packages/web/out. Serve it locally (e.g. npx serve or a tiny node static server on port 3150) and check with Playwright that the home page and the A epoch 0 page render real data (e.g. "150" sales, 5 sampled, 2 liable) with no console errors. Fix until true.
- Add packages/web/README.md (how to run, deploy to GitHub Pages with basePath, data sources).
Commit when done.

Return a concise report: what was built, routes, how data loads, test results, any spec items not done and why, and paths of a couple of screenshots you took (save screenshots under /tmp/claude-0/w3-shots/).`, { label: 'build:web', phase: 'Build' })

phase('QA')
const qa = await agent(COMMON + `
The dashboard was just built in packages/web. Builder report:
<report>${build}</report>

TASK: Rigorous visual and functional QA, fixing what you find.
1. Build the static export (with NEXT_PUBLIC_BASE_PATH=/bellwether to mimic GitHub Pages too, serving out/ under /bellwether/; also test without basePath).
2. With Playwright (Chromium, proxy configured), for EVERY page (home, epoch view for smoke/0, A/0, B/0, A/1, seller sage + atlas, /me with a real night-1 buyer address taken from chain or the ops state files, /mechanism) at 375x812 and 1440x900, light and dark: take full-page screenshots into /tmp/claude-0/w3-shots/qa/, collect console errors and failed requests, check for horizontal scroll (document.scrollingElement.scrollWidth > innerWidth), and LOOK at each screenshot (use the Read tool on the png) like a demanding designer.
3. Run accessibility checks: axe-core via a script (install @axe-core/playwright as a devDependency of packages/web if needed) and Lighthouse accessibility if installable (npx lighthouse with chrome path /opt/pw-browsers/chromium... find the real binary path; --headless --no-sandbox). Target ≥ 95 and zero serious axe violations.
4. Verify real data: A epoch 0 shows 150 sales, 5 sampled, liable 2/5 = 40%, Wilson CI ~0.12-0.77 (check rounding vs packages/ens), every buyer refunded 40% of 0.02 = 0.008 USDC; B epoch 0 0/3; smoke 1/1 refunded; A epoch 1 shows 65 sales, claim origin, and NO ground-truth labels. ENS seller page shows sage harm-rate 0.40.
5. Fix every defect (layout, overflow, contrast, focus, loading/error states, broken links, wrong numbers, flaky RPC handling, console errors). Re-run only the failing checks after each fix.
Commit fixes. Return a report: defects found and fixed, remaining issues, a11y scores, and list of screenshot paths.`, { label: 'qa:browser', phase: 'QA' })

phase('Review')
const REVIEWS = [
  { key: 'data', prompt: `REVIEW LENS: data correctness. Independently read the chain (write a small viem script in /tmp/claude-0/w3-review/, NODE_USE_ENV_PROXY=1) and compare with what the dashboard computes for every epoch: sales count, buyer set, sampled slots, dispute ids, rulings, refused handling, harm rate, CI, refund amount per buyer, total refunded, refund tx links, timeline tx links, ENS records, /me sums. Also check: do links point to the right Kleros case and Arbiscan tx? Does the dashboard misbehave for an epoch that is Open, Closed, Sampling, InCourt (A epoch 1 right now), or for a vault with no epochs? Is any ground truth for A epoch 1 leaked anywhere (grep packages/web including out/ and .next/)? Report only real defects with file:line and evidence.` },
  { key: 'design', prompt: `REVIEW LENS: design and storytelling for judges. Build, serve, screenshot (phone + laptop, light + dark) and look at every page. Judge it against the spec's design direction and against the goal: in 10 seconds a judge must get "court rules on a sample; everyone gets refunded the court-measured share, even those who never complained", and the epoch view must be filmable for a 3-minute video. List concrete, specific improvements (hierarchy, copy, spacing, typography, color use, motion, empty/loading states, phone layout), each with the file to change and the exact change. Do not edit code; return the list ranked by impact.` },
  { key: 'security', prompt: `REVIEW LENS: security and accessibility. Untrusted strings (ENS text records written by sellers like agent-context/agent-endpoint, IPFS evidence JSON, juror justifications, Case file content) must never become HTML or script, links must be scheme- and host-checked (no javascript:, data:), external links rel="noopener noreferrer", no secrets or private keys or .env content in packages/web or its build output, no RPC keys, localStorage use wrapped in try/catch and robust to poisoned cache values (JSON.parse of tampered data must not crash or inject), CSP-friendly. Accessibility: keyboard navigation through the dot grid and side panel (focus trap, Escape closes, focus returns), aria labels on dots, reduced motion, contrast in both themes, headings order, form labels on /me. Report only real defects with file:line and evidence.` },
]
const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          file: { type: 'string' },
          evidence: { type: 'string' },
          fix: { type: 'string' },
        },
        required: ['title', 'severity', 'file', 'evidence', 'fix'],
      },
    },
  },
  required: ['findings'],
}
const reviews = await parallel(REVIEWS.map(r => () =>
  agent(COMMON + `
The dashboard in packages/web has been built and QA'd. QA report:
<report>${qa}</report>

${r.prompt}
Do NOT edit files in the repo (scratch files in /tmp/claude-0/w3-review/${r.key}/ only). If you build, use a separate copy: 'cp -r packages/web /tmp/claude-0/w3-review/${r.key}/web' is not enough because of the workspace; instead it is fine to run 'pnpm --filter @bellwether/web build' in place as long as you don't modify source files, but coordinate: use NEXT_DIST_DIR or just accept the build output being overwritten. Serve on port 31${r.key === 'data' ? '60' : r.key === 'design' ? '70' : '80'}.`,
    { label: `review:${r.key}`, phase: 'Review', schema: FINDINGS })
    .then(res => ({ key: r.key, findings: res ? res.findings : [] }))))

const all = reviews.filter(Boolean).flatMap(r => r.findings.map(f => ({ ...f, lens: r.key })))
log(`${all.length} review findings (${all.filter(f => f.severity === 'high').length} high)`)

phase('Fix')
const fix = await agent(COMMON + `
Reviewers produced these findings on packages/web (JSON):
${JSON.stringify(all, null, 1)}

TASK: For each finding, first verify it is real (reproduce or read the code). Apply every real high and medium finding and the low ones that are cheap and clearly improve it. Design suggestions: apply those that serve the spec and the judge story; skip ones that would add noise, and say why. Keep tests passing (add tests for logic fixes). Rebuild, re-run the Playwright checks for affected pages, commit.
Return: for each finding, fixed / skipped (reason) / not reproducible.`, { label: 'fix:findings', phase: 'Fix' })

phase('Verify')
const verify = await agent(COMMON + `
Final verification of packages/web after review fixes. Fix log:
<report>${fix}</report>

TASK: From a clean state (rm -rf packages/web/.next packages/web/out), run typecheck, unit tests, and the static build with NEXT_PUBLIC_BASE_PATH=/bellwether. Serve out/ under /bellwether/ on port 3190. With Playwright check every page at 375 and 1440 wide, light and dark: real data visible, no console errors, no horizontal scroll, axe zero serious/critical violations; Lighthouse accessibility score if available. Grep the build output and public/ for any A epoch 1 ground-truth labels and for anything that looks like a private key (0x followed by 64 hex chars that is not a tx hash / bytes32 in data you can justify). Fix small issues you find and commit.
Save final screenshots (deviceScaleFactor 2) of: home laptop light, A epoch 0 laptop light and dark, A epoch 0 phone, seller sage laptop, /me phone, to /mnt/project-files/hackathon/build/w3-screens/ (create the folder; network mount: write then re-check the files exist).
Return: pass/fail per check with numbers, the screenshot paths, the final commit hash, and anything still not meeting the spec's "Done when".`, { label: 'verify:final', phase: 'Verify' })

return { build, qa, findings: all.length, fix, verify }
