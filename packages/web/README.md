# @bellwether/web: the dashboard

A static Next.js site (App Router, `output: "export"`) that shows Bellwether's real, live state: every number is read in the browser, at page load, from Arbitrum Sepolia (the vaults, KlerosCore, DisputeKitClassic, EvidenceModule) or Sepolia ENS. Nothing about outcomes is typed by hand. Read-only: no wallet, no transactions. Spec: [`docs/spec/w3-dashboard.md`](../../docs/spec/w3-dashboard.md).

## Run

```sh
pnpm install
pnpm --filter @bellwether/web dev          # http://localhost:3100
pnpm --filter @bellwether/web build        # static export in packages/web/out
pnpm --filter @bellwether/web serve        # serves out/ at http://127.0.0.1:3150
pnpm --filter @bellwether/web test         # vitest: wilson, harm-rate and refund math, slot/dispute mapping, guard, URL sanitizer, case-file parser
pnpm --filter @bellwether/web typecheck
```

`build` runs two scripts first (`prebuild`), both of which read the chain:

- `scripts/sync-data.ts` writes `src/generated/site.json`: the vault list from `packages/ops/deployments/arbitrumSepolia.json`, the seller ENS names from `packages/ens/data/ens-status.json`, and each vault's epoch ids (`currentEpoch` read on chain). This is **routing data only**: it decides which static pages exist. If the chain cannot be read it keeps the epochs from the previous run.
- `scripts/ground-truth.ts` writes `public/ground-truth.json` (see below).

Behind the agent proxy in this repo's dev container, Node needs `NODE_USE_ENV_PROXY=1` for those scripts.

## Routes

| route | what |
|---|---|
| `/` | one-line pitch, live counters (sales covered by a ruling, cases ruled, wallets refunded, USDC refunded), the three steps, a card per epoch |
| `/vault/<address>/epoch/<n>/` | the epoch view: dot grid (one dot per sale), sample and Kleros cases, harm rate with Wilson 95% interval, refund wave, claim or audit origin, timeline with tx links, side panel per sampled sale (question, answer, cited excerpt, juror justification) |
| `/epoch/?vault=0x…&n=N` | the same view for any epoch, including ones opened after the build |
| `/seller/<ens-name>/` | live ENS record, epochs of the vault it pays, "what a buyer agent sees" at a chosen max harm rate |
| `/seller/?name=<ens-name>` | the same for any `*.bellwether.eth` name |
| `/me/` | buyer lookup: paste an address, sums its Refund events across vaults (`/me/?address=0x…` works too) |
| `/mechanism/` | economics, honest limits, credits |

Static pages are generated for every vault in the deployments file and every epoch that existed at build time, and for the seller names in `ens-status.json`. The pages themselves render nothing from build-time data except routing; they fetch everything client-side.

## Deploy to GitHub Pages

The site is served under `/<repo>` on Pages, so build with a base path:

```sh
NEXT_PUBLIC_BASE_PATH=/bellwether pnpm --filter @bellwether/web build
# upload packages/web/out (e.g. actions/upload-pages-artifact with path: packages/web/out)
```

`next/link` and every fetch of a `public/` file (`ground-truth.json`, `theme-init.js`) respect the base path. `trailingSlash: true` makes every route a directory with `index.html`, which Pages serves directly. A `postbuild` step copies the RSC payload of routes whose last segment contains a dot (`sage.bellwether.eth`) to the file name Next's client router asks for. To check a base-path build locally: `NEXT_PUBLIC_BASE_PATH=/bellwether node scripts/serve.mjs 3150`, then open `http://127.0.0.1:3150/bellwether/`. Any static host works (Vercel, Netlify, S3) the same way, without a base path at the root.

## Data sources

All in `src/lib/`:

- `chain.ts`: viem public client for Arbitrum Sepolia with a `fallback` transport (`sepolia-rollup.arbitrum.io/rpc`, then publicnode, then drpc) and multicall batching. `getLogs` tries the whole range from the vault's deploy block and falls back to 50k-block chunks (publicnode's cap). Loaders: `listVaults`, `vaultInfo`, `epochState` (`epochView`, `salesCount`, `courts`, `slotsOf`), `loadEpoch` (Sale events with tx hashes, Refund events, the sample mapped slot → dispute → ruling incl. refused → spare, KlerosCore `disputes`/`currentRuling`, timeline from the vault's events and block times), `justifications` (DisputeKitClassic `VoteCast`), `caseFiles` (EvidenceModule `Evidence`: the case file whose `fileURI` is the slot's disclosed response; look-alikes from other parties are ignored), `buyerReport`, `totals`.
- `ens.ts`: Sepolia ENSv2 reads through the Universal Resolver `0xeEeE…EeEe` with `resolve(dnsName, calldata)`, as `packages/ens/src/resolve.ts` does: the `eth.bellwether.*` text records, the address record for coin type 2147905262 (the vault on Arbitrum Sepolia), and a check that the resolver that answered is the one `bellwether.eth` registers for the label. Vault → seller name comes from these address records, not from a hard-coded map.
- `cache.ts`: memory + `localStorage` cache (20-30 s TTL for state and logs, longer for block times), every storage access in try/catch; in-flight requests shared. The Retry buttons clear it.
- `stats.ts`: Wilson interval and the record's rounding (rate and upper bound rounded up, lower bound down, to hundredths), the vault's refund formula (multiply first, floor).
- `guard.ts`: a pure mirror of the pre-payment checks of `packages/ens/src/guard.ts` (untrusted name, bad record, harm rate above max with at least `minCases` or any fail-safe epoch, no payee).
- `safe.ts`: on-chain, IPFS and ENS strings are rendered as React text only (no `dangerouslySetInnerHTML` anywhere). Links are built only from `http(s)` URLs, and "source" links only to `sepolia.arbiscan.io`, `sepolia.etherscan.io`, `v2-testnet.kleros.builders`, `cdn.kleros.link`, `ipfs.io` and the Sepolia ENS app; a seller's citation link only to `github.com`. IPFS links only for CIDs matching the vault's charset.

Contract addresses: vaults from the deployments file; KlerosCore `0xE844…3479`, DisputeKitClassic `0x0c38…7D94`, EvidenceModule `0xA88A…1397`, USDC `0x75fa…AA4d` in `src/lib/config.ts`. The vault ABI subset in `src/lib/abi.ts` is extracted from the Foundry build of `packages/contracts/src/BellwetherVault.sol`.

## QA sweep

`scripts/qa-sweep.cjs` loads every page (home, the night-1 epochs and class C, both sellers, `/me`, `/mechanism`) at 375×812 and 1440×900 in light and dark, saves full-page screenshots, and reports console errors, failed requests, horizontal scroll and axe-core violations (WCAG 2.1 AA + best practices). Playwright and axe-core are not dependencies of this package; point at them:

```sh
pnpm --filter @bellwether/web serve 3150 &
PLAYWRIGHT_MODULE=/path/to/playwright AXE_JS=/path/to/axe-core/axe.min.js QA_OUT=/tmp/qa \
  node packages/web/scripts/qa-sweep.cjs http://127.0.0.1:3150 [filterRegex]
```

Last run (3 Dec 2026, both the root build and the `/bellwether` base-path build): 0 console errors, 0 failed requests, no horizontal scroll, 0 axe violations on all 36 page/viewport/theme combinations; Lighthouse accessibility 100 and best practices 100 on every page, mobile and desktop.

## Ground truth

`public/ground-truth.json` holds the planted honest/cheat label of each sampled sale, shown next to the rulings as "court agreed with the planted label N/N". A label must never be visible while its case is in court, so:

1. `scripts/ground-truth.ts` reads the labels from `packages/ops/state/arbitrumSepolia-<class>.json` (cross-checked with `docs/showcase.md`) and includes an epoch only if, read on chain at build time, its status is Ruled or Settled, every labelled dispute is the one the vault filed for that slot and sale, and that dispute is ruled. If the chain cannot be read, it includes nothing.
2. The page shows a label only if the epoch is Ruled or Settled **now** (live read) and the label's dispute, slot and sale match the live sample.

Today the file covers smoke epoch 0, A epoch 0 and B epoch 0. A epoch 1 (class C) is in court and is not included; it will be after it is ruled and the site is rebuilt.

## Design notes

Neutral paper background, one accent for refunded (teal), one for liable (vermilion), both validated for colour-blind separation and 3:1 against the surface in light and dark; text uses darker variants that meet AA. Tabular numbers, 16 px gutters, no horizontal scroll at 375 px, light and dark via CSS variables (`prefers-color-scheme` plus a toggle that cycles system / light / dark), visible focus rings. The refund wave is a CSS transition with a per-dot delay and is switched off under `prefers-reduced-motion`. Sampled sales are squares with a ring, so identity never rests on colour alone; refused cases are hatched.
