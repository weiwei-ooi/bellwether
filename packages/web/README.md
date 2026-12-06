# @bellwether/web: the dashboard

A static Next.js site (App Router, `output: "export"`) that shows Bellwether's real, live state: every number is read in the browser, at page load, from Arbitrum Sepolia (the vaults, KlerosCore, DisputeKitClassic, EvidenceModule) or Sepolia ENS. Nothing about outcomes is typed by hand. Read-only: no wallet, no transactions. Spec: [`docs/spec/w3-dashboard.md`](../../docs/spec/w3-dashboard.md).

## Run

```sh
pnpm install
pnpm --filter @bellwether/web dev          # http://localhost:3100
pnpm --filter @bellwether/web build        # static export in packages/web/out
pnpm --filter @bellwether/web serve        # serves out/ at http://127.0.0.1:3150
pnpm --filter @bellwether/web test         # vitest: wilson, harm-rate and refund math, slot/dispute mapping, guard, URL sanitizer, case-file parser,
                                           # epoch phases and wording, zero refunds, cache entry checks, justification Markdown, ground-truth gating
pnpm --filter @bellwether/web typecheck
```

`build` runs two scripts first (`prebuild`), both of which read the chain:

- `scripts/sync-data.ts` writes `src/generated/site.json`: the vault list from `packages/ops/deployments/arbitrumSepolia.json`, the seller ENS names from `packages/ens/data/ens-status.json`, each vault's epoch ids (`currentEpoch` read on chain), and the Uniswap refund converter's address, deploy block, pool id and pool txs from `packages/uniswap/state/arbitrumSepolia.json`. This is **routing data only**: it decides which static pages exist. If the chain cannot be read it keeps the epochs from the previous run.
- `scripts/ground-truth.ts` writes `public/ground-truth.json` (see below).

`sync-data.ts` also writes `src/generated/watchdog.json`: the watchdog's published notes for Arbitrum Sepolia (`packages/watchdog/data/notes`), each purchase joined by nonce to its saved receipt (`packages/watchdog/data/receipts`) for the question and the cited section, and the agent names (`watchdog.bellwether.eth`, once `packages/uniswap/state/ens-watchdog-sepolia.json` records it). The notes hold a verdict per purchase and one paragraph of reasons; there is no separate reason per purchase, so the epoch page quotes the paragraph.

On a fresh clone there is no `packages/watchdog/data` (it is kept out of git), so `sync-data.ts` keeps the committed `watchdog.json` and the committed hero epoch, and a local build shows the same site as the published one.

Behind an HTTP proxy, Node needs `NODE_USE_ENV_PROXY=1` for those scripts.

## Routes

| route | what |
|---|---|
| `/` | one-line pitch, a hero epoch (a pinned `FEATURED_EPOCH=<vault key>:<n>` at build time, else the latest refunded epoch whose claim the watchdog agent opened, i.e. one with a published watchdog note signed by its claimant, not merely claimed from the watchdog's address, else the one with most sales), live counters (sales covered by a ruling, cases ruled, wallets refunded, USDC refunded), one line on refunds taken in ETH via Uniswap v4, the four steps, a card per epoch |
| `/vault/<address>/epoch/<n>/` | the epoch view: dot grid (one dot per sale), sample and Kleros cases, harm rate with Wilson 95% interval, refund wave, claim or audit origin, "Why the watchdog complained" (its verdict on each of its purchases next to the live sample and rulings, when the watchdog opened the epoch's claim), timeline with tx links (including a "Converted (Uniswap v4)" step), side panel per sampled sale (question, answer, cited excerpt, juror justification) |
| `/epoch/?vault=0x…&n=N` | the same view for any epoch, including ones opened after the build |
| `/seller/<ens-name>/` | live ENS record (including the ENSIP-31 payment-preference), epochs of the vault it pays, "what a buyer agent sees" at a chosen max harm rate. A name whose address is not a vault and that has no `eth.bellwether.*` record (`watchdog.bellwether.eth`) gets an agent profile instead: role, description, preference, and its purchases, claims, refunds and Uniswap conversions read live |
| `/seller/?name=<ens-name>` | the same for any `*.bellwether.eth` name |
| `/me/` | buyer lookup: paste an address, sums its Refund events across vaults (`/me/?address=0x…` works too), shows which refunds it later took in ETH via Uniswap v4, and its ENS name when it is a known agent name whose address record points back at it |
| `/mechanism/` | economics with a break-even card (court fee read live from KlerosCore for court 8 with 3 jurors, ETH price from Chainlink; every input editable), path to mainnet (v1 proposals, not built), refunds in your asset (Uniswap v4, with the pool's live price and liquidity), honest limits including Kleros known limits, credits |

Static pages are generated for every vault in the deployments file and every epoch that existed at build time, and for the seller names in `ens-status.json`. The pages themselves render nothing from build-time data except routing; they fetch everything client-side.

## Deploy to GitHub Pages

The site is served under `/<repo>` on Pages, so build with a base path:

```sh
NEXT_PUBLIC_BASE_PATH=/bellwether pnpm --filter @bellwether/web build
```

There is no CI. The live site is the repo's `gh-pages` branch, whose root is exactly the contents of `packages/web/out` (including `out/.nojekyll`, without which Pages drops `_next/`). It is updated by a hand commit of that build output.

`next/link` and every fetch of a `public/` file (`ground-truth.json`, `theme-init.js`) respect the base path. `trailingSlash: true` makes every route a directory with `index.html`, which Pages serves directly. A `postbuild` step copies the RSC payload of routes whose last segment contains a dot (`sage.bellwether.eth`) to the file name Next's client router asks for. To check a base-path build locally: `NEXT_PUBLIC_BASE_PATH=/bellwether node scripts/serve.mjs 3150`, then open `http://127.0.0.1:3150/bellwether/`. Any static host works (Vercel, Netlify, S3) the same way, without a base path at the root.

## The fast-forward demo vault (not Kleros)

`packages/ffwd` runs a separate vault, "Sage Research API ffwd" ([`0xe7E4…810d`](https://sepolia.arbiscan.io/address/0xe7E47d5B726e790918D22D41C877D7E31cAc810d)), whose arbitrator is a `MockArbitrator` ([`0xb305…DC4F`](https://sepolia.arbiscan.io/address/0xb3058eC876E29484F493eA6Da0DCDA87Ea63DC4F)) ruled by a Claude juror bot, so the whole loop can be watched in minutes. The dashboard keeps it apart from the Kleros vaults:

- `scripts/sync-data.ts` writes it to `src/generated/ffwd.json` (from `packages/ffwd/deployments/arbitrumSepolia.json`), never to `site.json`. `SITE.vaults`, and so the home counters, the class cards, the hero, `/me` and the seller pages, hold only the Kleros vaults. The home page shows it in its own section, labelled "Fast-forward (not Kleros)".
- Its epoch view carries the same label and an explanation, reads its case files from its own `FfwdEvidenceModule`, never asks KlerosCore or DisputeKitClassic about its dispute ids (MockArbitrator numbers them 0, 1, 2, which are unrelated real Kleros cases), and shows "Mock case #N" with no Kleros link.
- The Claude juror's reasoning is published in `packages/ffwd/data/ffwd-rulings.json`, not on chain. `sync-data.ts` copies it into `ffwd.json`, and the sale panel shows a record only when its ruling equals the vault's on-chain ruling for that dispute (`src/lib/ffwd.ts`, tested in `test/ffwd.test.ts`). The planted honest/cheat labels come from `packages/ffwd/data/ffwd-sales.json`, matched by response hash, and appear only once the epoch is ruled.

## Data sources

All in `src/lib/`:

- `chain.ts`: viem public client for Arbitrum Sepolia with a `fallback` transport (`sepolia-rollup.arbitrum.io/rpc`, then publicnode, then drpc) and multicall batching. `getLogs` tries the whole range from the vault's deploy block and falls back to 50k-block chunks (publicnode's cap). Loaders: `listVaults`, `vaultInfo`, `epochState` (`epochView`, `salesCount`, `courts`, `slotsOf`), `loadEpoch` (Sale events with tx hashes, Refund events, the sample mapped slot → dispute → ruling incl. refused → spare, KlerosCore `disputes`/`currentRuling`, timeline from the vault's events and block times), `justifications` (DisputeKitClassic `VoteCast`), `caseFiles` (EvidenceModule `Evidence`: the case file whose `fileURI` is the slot's disclosed response; look-alikes from other parties are ignored), `buyerReport`, `totals`.
- `uniswap.ts`: the refund converter's `RefundConverted` and `ConversionFellBack` events (from its deploy block), joined to the vaults' paid `Refund` events. A conversion is shown only if its vault is a known vault, a paid Refund with the same epoch, sale index and buyer exists, and the USDC it moved equals that refund (tested in `test/uniswap.test.ts`). Each conversion is priced against Chainlink ETH/USD at its own block without any historical `eth_call` (the primary RPC keeps no archive state): `scripts/sync-data.ts` bakes the price into `site.json` (`uniswap.prices`, by tx hash), taking the price the relayer recorded in `packages/uniswap/state` when it is there, else the Chainlink round in force at the block's time (`latestRoundData`, then `getRoundData` walking back; `src/lib/chainlinkRounds.ts`). A conversion newer than the build is priced the same way in the browser, from current state; tested in `test/chainlink.test.ts`; "bps worse" is 1 − Chainlink / effective price, as in `docs/uniswap-demo.md`. The pool card reads StateView `getSlot0` / `getLiquidity`. On the epoch view, a refund later taken in ETH carries a small ink diamond (hollow: the buyer asked for ETH, the swap failed and it kept USDC), the hover line and the dot's label say so, the side column lists each conversion, and the sale panel of a sampled sale shows its refund and conversion.
- `ens.ts`: Sepolia ENSv2 reads through the Universal Resolver `0xeEeE…EeEe` with `resolve(dnsName, calldata)`, as `packages/ens/src/resolve.ts` does: the `eth.bellwether.*` text records, the address record for coin type 2147905262 (the vault on Arbitrum Sepolia), and a check that the resolver that answered is the one `bellwether.eth` registers for the label. Vault → seller name comes from these address records, not from a hard-coded map.
- `cache.ts`: memory + `localStorage` cache (20-30 s TTL for state and logs, longer for block times), every storage access in try/catch; in-flight requests shared. A stored entry is used only if its timestamp is a number not in the future and its value passes the call site's shape check; otherwise it is dropped and refetched. The Retry buttons clear it, and `app/error.tsx` clears it and offers a retry if a page ever fails to render.
- `epochText.ts`: one pure mapping from an epoch's status and origin to its phase (open, holdback, claimed, audited, no court, in court, ruled and paying out, refunded, clean, released without court), used by the epoch headline, the refund box and the home cards. Zero-amount Refund events (distribute() emits one per sale even at 0 liable) are not refunds anywhere.
- `stats.ts`: Wilson interval and the record's rounding (rate and upper bound rounded up, lower bound down, to hundredths), the vault's refund formula (multiply first, floor).
- `guard.ts`: a pure mirror of the pre-payment checks of `packages/ens/src/guard.ts` (untrusted name, bad record, harm rate above max with at least `minCases` or any fail-safe epoch, no payee).
- `safe.ts`: on-chain, IPFS and ENS strings are rendered as React text only (no `dangerouslySetInnerHTML` anywhere). Links are built only from `http(s)` URLs, and "source" links only to `sepolia.arbiscan.io`, `sepolia.etherscan.io`, `v2-testnet.kleros.builders`, `cdn.kleros.link`, `ipfs.io` and the Sepolia ENS app; a seller's citation link only to `github.com`. IPFS links only for CIDs matching the vault's charset.

Contract addresses: vaults from the deployments file; KlerosCore `0xE844…3479`, DisputeKitClassic `0x0c38…7D94`, EvidenceModule `0xA88A…1397`, USDC `0x75fa…AA4d` in `src/lib/config.ts`. The vault ABI subset in `src/lib/abi.ts` is extracted from the Foundry build of `packages/contracts/src/BellwetherVault.sol`.

## QA sweep

`scripts/qa-sweep.cjs` loads every page (home, the night-1 epochs, class C, the fast-forward epoch, both sellers, `/me`, `/mechanism`) at 375×812 and 1440×900 in light and dark, saves full-page screenshots, and reports console errors, failed requests, horizontal scroll and axe-core violations (WCAG 2.1 AA + best practices). Playwright and axe-core are not dependencies of this package; point at them:

```sh
pnpm --filter @bellwether/web serve 3150 &
PLAYWRIGHT_MODULE=/path/to/playwright AXE_JS=/path/to/axe-core/axe.min.js QA_OUT=/tmp/qa \
  node packages/web/scripts/qa-sweep.cjs http://127.0.0.1:3150 [filterRegex]
```

Last full run (3 Dec 2026, both the root build and the `/bellwether` base-path build): 0 console errors, 0 failed requests, no horizontal scroll, 0 axe violations on all 36 page/viewport/theme combinations; Lighthouse accessibility 100 and best practices 100 on every page, mobile and desktop. After the review fixes (same day) the sweep was re-run on the changed pages (see the commit message).

## Ground truth

`public/ground-truth.json` holds the planted honest/cheat label of each sampled sale, shown next to the rulings as "the testnet AI juror agreed with the planted label N/N" (one AI juror account held all 3 seats; the agreement shows the pipeline ran end to end, not court accuracy). A label must never be visible while its case is in court, so:

1. `scripts/ground-truth.ts` reads the labels from two sources: `packages/ops/state/arbitrumSepolia-<class>.json` for the night-1 classes (cross-checked with `docs/showcase.md`) and `packages/keeper/data/keeper-status.json` (`disputes[].mode`) for the classes the keeper runs, such as class C (vault A epoch 1). A dispute two sources disagree on is dropped. It includes an epoch only if, read on chain at one block at build time, its status is Ruled or Settled, every labelled dispute is the one the vault filed for that slot and sale, and that dispute is ruled. If the chain cannot be read, it includes nothing. The gating logic is in `scripts/ground-truth-lib.ts` and tested (an epoch in court yields no labels).
2. The page shows a label only if the epoch is Ruled or Settled **now** (live read) and the label's dispute, slot and sale match the live sample.
3. Class D cheats also carry their kind (`disputes[].cheatKind` in keeper-status.json, from the seller store): the page shows "cheat (wrong citation)" (a true statement citing a section that does not say it) or "cheat (false statement)" (the right section cited for a statement it contradicts). The kind is published only together with its cheat label, through the same gates in 1 and 2; keeper-status.json itself carries neither before the ruling (`plantedLabel` in packages/keeper/src/status.ts, N2-M5). Night-1 and class C cheats were all wrong citations and show plain "cheat".

The committed file covers smoke epoch 0, A epoch 0, B epoch 0, A epoch 1 (class C) and A epoch 3 (class D). `pnpm build` (whose prebuild runs the generator) regenerates it.

## Design notes

Neutral paper background, one accent for refunded (teal), one for liable (vermilion), both validated for colour-blind separation and 3:1 against the surface in light and dark; text uses darker variants that meet AA. Newsreader (serif) and Inter (sans) are self-hosted with `next/font`, so headlines wrap the same on every machine. Tabular numbers, 16 px gutters, no horizontal scroll at 375 px, light and dark via CSS variables (`prefers-color-scheme` plus a toggle that cycles system / light / dark), visible focus rings.

In the dot grid, fill is money and the mark is the ruling: a ring is a sale paid, a filled dot a sale refunded (so paid vs refunded never rests on colour alone), and a sampled sale is a square whose ring and inner mark show the court's ruling (liable square, or an ink "window" for as promised; dashed while in court, in the liable colour once the jurors voted that way). The refund story starts when the grid is on screen: the squares reveal their rulings one by one, then the refund radiates from them to every dot while a counter adds up wallets and USDC. Under `prefers-reduced-motion` it jumps to the end. Only the squares and the case chips are Tab stops.
