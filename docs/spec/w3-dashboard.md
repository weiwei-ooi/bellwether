# W3: dashboard (spec)

Written 3 Dec 2026, by 21:31 UTC. The dashboard is what judges see first and what the 3-minute video is filmed on. It must show **real, live state**: every number comes from Arbitrum Sepolia (vaults, Kleros) or Sepolia ENS at page load. Rulings, refunds and ENS records come from those live reads. (Later additions, written by hand from our runs: the How it works walkthrough, the notes on how each demo seller was set to cheat, and our answer key's cheat totals for ruled epochs and its check of the watchdog's verdicts. Baked in at build time: past Chainlink prices, planted labels of ruled cases, the fast-forward juror's reasoning and the watchdog's verdicts. The site footer lists these.)

## Stack
- `packages/web`: Next.js (App Router) with **static export** (`output: "export"`) so it can be hosted on GitHub Pages or Vercel with no server. React, TypeScript, Tailwind, viem in the browser. Charts and the dot grid are plain SVG/CSS (no heavy chart libs). Motion only where it explains something (the refund wave), and it respects `prefers-reduced-motion`.
- Data: a small `lib/chain.ts` that reads with viem `getLogs`/`readContract` from public RPCs (`https://sepolia-rollup.arbitrum.io/rpc`, `https://ethereum-sepolia-rpc.publicnode.com`) with a fallback RPC, client-side caching (memory + `localStorage` with a short TTL, wrapped in try/catch), and graceful loading/error states. Vault addresses come from `packages/ops/deployments/arbitrumSepolia.json` at build time; **seller names are resolved via ENS** (`sage.bellwether.eth` → vault via the address record for coin type 2147905262), not hard-coded.
- Kleros case status (period, current ruling, juror vote justification) read from KlerosCore and DisputeKitClassic `VoteCast` events directly.
- Ground truth: after an epoch is ruled, the planted honest/cheat label of each sampled sale may be shown next to the court's ruling ("court agreed with the planted label 9/9"). Labels come from a static `public/ground-truth.json` that the operator publishes **only for ruled epochs**; the page never shows a label for a case still in court.

## Pages
1. **Home `/`**: one line ("Kleros rules on a random handful of an agent's sales; every buyer gets refunded the share the court found bad, including the ones who never complained."), live counters (sales covered, cases ruled, wallets refunded, USDC refunded), the three steps (pay → sample → refund), the latest classes as cards linking to their epoch view.
2. **Epoch view `/vault/[address]/epoch/[n]`** (the hero screen): a grid of dots, one per sale. Sampled dots are marked and link to the **real Kleros case page**; ruling badges (Not as promised / As promised / refused→spare); the harm-rate gauge with its Wilson 95% interval; "every buyer refunded X% of what they paid" with the refund wave (dots turning to refunded, each linked to its Arbiscan tx); claim or audit origin; timeline (sales → close → claim/audit → VRF → sample → disclosure → filed → ruled → distributed → released) with tx links. A side panel opens a sampled sale: question, answer, cited excerpt (from the Case file evidence on-chain), the juror's justification.
3. **Seller `/seller/[ens-name]`**: the live ENS record (harm rate, CI, cases, refunded, last case, source tx, payee, endpoint), epochs list, and "what a buyer agent sees": the guard's decision at a chosen max harm rate.
4. **Buyer lookup `/me`**: paste an address (no wallet connection needed) → "You were refunded $0.008 from 1 class. You never complained."
5. **How it works `/mechanism`**: the economics on one screen: sampling, why k disputes, not every sale, the interval, holdback, deterrence (q·price ≥ the seller's saving), honest limits (small k, wash buying), credits.
6. **Fast-forward** clearly labelled "fast-forward (not Kleros)" if shown at all.

## Design direction
Calm, editorial, trustworthy: a court and a ledger, not a casino. Neutral background, one accent for "refunded", one for "liable", generous whitespace, tabular numbers, readable at phone width (16 px gutters, no horizontal scroll), light and dark themes via CSS variables, real focus states, AA contrast. Every number links to its on-chain source. No stock illustrations, no emoji, no gradients for their own sake.

## Done when
Builds as a static export, all pages render real data from the live chain in a headless browser (Playwright screenshots at phone and laptop widths, light and dark), Lighthouse accessibility ≥ 95, no console errors, and the night-1 epochs (smoke 0, A 0, B 0) and class C (A 1) are viewable.
