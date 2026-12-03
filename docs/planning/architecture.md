# Bellwether: architecture

> Statistical justice for the machine economy. Kleros rules on a random handful of an agent seller's sales; every buyer gets refunded the share the court found bad, including the buyers who never complained.

Prep document, written 2 Dec 2026 before the event. No project code exists yet (From Scratch track). This is the spec the build agents will work from on day 1.

---

## 1. The one-paragraph version

An AI agent sells an API over x402 for a few cents per call. Its x402 `payTo` is not its own wallet but a **BellwetherVault**, which records every sale (buyer, amount, request id) and holds the revenue back for a short **holdback** window before the seller can withdraw it. Sales are grouped into **epochs**. An epoch goes to court in one of two ways: a buyer opens a **claim** (reactive class action), or a random **audit** fires (proactive, nobody complained). Either way, the vault uses verifiable randomness to draw **k sales** from the epoch and opens **one Kleros dispute per sampled sale**. When the k rulings are in, the vault computes the **harm rate r̂ = liable / decided**, and refunds **every buyer in the epoch r̂ × what they paid**, out of the held-back revenue (plus an optional seller bond), in batched transactions. Five disputes, 150 wallets refunded.

## 2. Why this design (the decisions, briefly)

| Decision | Choice | Why |
|---|---|---|
| Chain | **Arbitrum Sepolia** | Kleros v2 testnet, court 8 (Agentic Commerce Court), Circle testnet USDC and Chainlink VRF all live there. |
| Payment rail | **Stock x402 `exact` scheme (EIP-3009 USDC)** with `payTo = BellwetherVault` and a small custom facilitator `settle` that routes through the vault | Any off-the-shelf x402 buyer works unchanged. That's the usability story: "sellers opt in by changing one address". The kleros-x402 auth-capture escrow is the alternative (funds never released until capture) but needs the patched x402 build; keep it as a slide, not a dependency. |
| Where the refund money comes from | **Holdback of unreleased revenue** (default 7 days in prod, 1 hour in the demo) + optional seller bond | Answers the judge attack "a scammer just won't post a bond": the money is the seller's own revenue, held before it leaves. An open claim or audit **freezes** the epoch's holdback (lis pendens). |
| Disputes | **k separate disputes, one per sampled sale**, binary question | Plurality voting with ties = 0 makes %-rulings unworkable (critic-engineer §0). Binary per-sale rulings are robust, and k disputes is the actual bellwether method (Hilao v. Marcos). |
| Randomness | **Chainlink VRF v2.5** on Arbitrum Sepolia, fallback **commit + future blockhash** | Kleros' own RNGs are consumer-locked. Sample is drawn **after** the epoch is closed, so the seller can't cheat only on unsampled sales. |
| Arbitrator | **Constructor parameter** (`IArbitratorV2`) | Same contracts run on court 8 testnet (real; on-chain periods now total ~2.25 h and recent cases ruled in ~1.2 h), devnet General Court (~25 min) or a self-deployed `KlerosCoreRuler` / `MockArbitrator` (instant, labelled "fast-forward"). Non-negotiable. |
| Evidence integrity | Seller server **signs every response** (`sig(paymentNonce, keccak(responseBody))`), buyer keeps it | Stops buyers fabricating bad responses; stops the seller denying what it served. Juror checks the signature against the seller key registered in the vault. |
| Who argues for the buyer in an audit | Policy: **non-disclosure = liable**; the sampled response + agreement are posted automatically by the keeper | Same rule as the kleros-8183 policy. |
| Refuse to arbitrate (ruling 0) | **Excluded from the denominator**; if all k refuse, r̂ = 0 and the holdback is released | Refusal shouldn't punish either side. |

## 3. Contracts (Foundry, Solidity 0.8.24+)

### 3.1 `BellwetherVault.sol` (IArbitrableV2)

State per seller:
- `seller` (payout address), `signer` (response-signing key), `agreementURI` (IPFS: what the seller promises, e.g. "answers cite real sources that support the claim"), `pricePerCall`, `bond`, optional `ensNode`.

State per epoch (`epochId = seller, index`):
- `sales[]`: `{buyer, amount, nonce, requestHash}`; `revenue`; `status` = Open → Closed → Sampling → InCourt → Ruled → Distributed / Released.
- `holdbackEnd`, `frozen`.
- `sampleIdx[k]`, `disputeIds[k]`, `rulings[k]`.

Functions (names indicative):
- `registerSeller(signer, agreementURI, price, ensNode)` payable (bond).
- `settleX402(from, value, validAfter, validBefore, nonce, sig, requestHash)`: calls `USDC.transferWithAuthorization(from, address(this), …)`, records the sale. Called by our facilitator. If a third party front-runs the authorization, `recordOrphan(…)` accepts it after checking `USDC.authorizationState(from, nonce)` and the signature.
- `closeEpoch(seller)`: rolls to a new epoch (by size or time).
- `openClaim(epochId, evidenceURI)` payable (claim bond = k × arbitrationCost, refunded if r̂ > 0): reactive path; freezes the holdback.
- `audit(epochId)`: proactive path; callable by the keeper when VRF says the epoch is audited (probability p per epoch), funded from an **audit levy** skimmed from each sale (p × k × arbitrationCost / expected sales).
- `requestSample(epochId)` → VRF → `fulfillRandomWords` → draw k distinct indices (partial Fisher–Yates).
- `fileDisputes(epochId)`: for each sampled sale, `arbitrator.createDispute{value: cost}(2, extraData)`, emits `DisputeRequest` with the template id, maps disputeId → (epochId, i).
- `rule(disputeId, ruling)` (onlyArbitrator): store; when all k are in, compute r̂.
- `getCaseData(disputeId)` view: one struct for the dispute template's data mapping (pattern copied from kleros-x402): seller, buyer, amount, requestHash, response URI, agreement URI, signer, epoch size, sample position.
- `distribute(epochId, from, to)`: pushes `r̂ × amount` to buyers in a range (batches of ~150 per tx); remainder released to the seller. Pull-based `claim(epochId)` too.
- `withdraw(seller)`: releases holdback for epochs past `holdbackEnd` and not frozen.

Payout caps (anti-sybil, critic-engineer K2): refund ≤ amount paid; refunds paid only for sales recorded before the claim/audit.

Optional statistics in a view: Wilson 95% interval for r̂, shown in UI (honest about k=5 being small; production k scales with epoch revenue).

### 3.2 `BellwetherTemplate` (JSON, not a contract)
- `dispute-template.json`, `data-mappings.json` (abi/call `getCaseData`), `policy.md` pinned on IPFS. Copy the format from `kleros-x402/template/`. Registered in `DisputeTemplateRegistry` in the vault constructor.
- Question: "Did this sampled response meet the seller's published agreement?" Answers: `0x1 Not as promised (refund)`, `0x2 As promised (seller keeps)`.

### 3.3 `MockArbitrator.sol` / self-deployed `KlerosCoreRuler`
- For tests and the stage "fast-forward". `KlerosCoreRuler` is only deployed on Arbitrum One by Kleros, so deploy our own on Arbitrum Sepolia, or a 60-line mock implementing `IArbitratorV2` with `giveRuling(id, ruling)`.

## 4. Off-chain components (TypeScript, pnpm monorepo)

| Package | What it does | Built on |
|---|---|---|
| `facilitator/` | x402 facilitator whose `/verify` is stock and whose `/settle` calls `BellwetherVault.settleX402` | `@x402/core`, `@x402/evm`, viem |
| `seller/` "Sage Research API" | Express x402 merchant, `payTo = vault`, $0.02 per answer. Promises: "answers from a frontier model, citing real sources that support every claim". Cheats ~30% of calls by serving a cheap model that fabricates citations. Signs every response. | `@x402/express`, Anthropic SDK (premium = a large Claude model; cheap = small model told to invent citations) |
| `buyers/` | Swarm of ~150 buyer wallets using the **stock** x402 fetch client; each stores its signed receipts. A few are LLM agents asking real questions. | `@x402/fetch`, viem |
| `watchdog/` | LLM agent that reads its own receipts, notices fabricated citations, opens the claim and writes the evidence. | Anthropic SDK |
| `keeper/` | Closes epochs, runs audit lottery, requests VRF, files disputes, posts evidence, calls `distribute` after rulings. | viem, kleros-disputant-cli patterns for evidence |
| `juror-bot/` (devnet only) | Our own staked juror on devnet: reads case, asks Claude, commit/reveal via viem. `@kleros/juror-cli` is Arbitrum One only, so we reimplement the two calls. | viem, Anthropic SDK |
| `web/` | Next.js dashboard (see §5) | Next.js, wagmi/viem, Tailwind, Framer Motion |

## 5. UI (Next.js, deployed on Vercel)

1. **Landing**: the one-liner, a live counter ("Disputes filed: 5. Wallets refunded: 150."), "How it works" in 3 steps.
2. **Seller page** (`/seller/sage.bellwether.eth`): price, agreement, revenue, holdback, epochs list with status badges, harm-rate history.
3. **Epoch / class view** (the hero screen): a grid of 150 dots (one per sale). Sampled dots pulse and link to the **real Kleros case page** on `v2-testnet.kleros.builders`. Ruling badges fill in. A gauge shows r̂ with its 95% interval. "Distribute" plays the refund wave: every dot turns green with the amount, linked to the Arbiscan tx.
4. **Buyer lookup** (`/me`): connect wallet or paste address: "You were refunded $0.006 from 1 class. You never complained."
5. **Mechanism page**: the economics in one screen (cost per sale, audit levy, why sampling is fair, Hilao v. Marcos, Tyson Foods).

Data comes straight from contract events with viem `getLogs` (no subgraph needed at this scale).

## 6. The ENS reputation layer (core, not a side feature)

Bellwether has two halves: **the court measures** (sampled Kleros rulings give a harm rate) and **ENS remembers** (the harm rate becomes a public, portable, court-backed reputation on the seller agent's name). Without the second half, a seller found 40% liable simply redeploys under a new address; with it, the record follows the name buyers already trust.

**Names.** `bellwether.eth` (Sepolia, ENSv2) is the registry's namespace. Every seller agent that opts in gets a subname, e.g. `sage.bellwether.eth`, minted by the `BellwetherRegistry` when it registers with the vault. The seller keeps ownership of its own records (endpoint, description), but **the reputation records are writable only by the Bellwether registry contract** via ENSv2 Enhanced Access Control. A seller can't scrub its record; leaving Bellwether leaves a tombstone, not a blank.

**Records written after every ruled epoch** (ENSIP-26 agent text records, keys under a `bellwether.` prefix):
- `bellwether.harmRate` (last epoch r̂), `bellwether.harmRate.lifetime` (sales-weighted), `bellwether.ci95` (interval)
- `bellwether.casesRuled`, `bellwether.epochsAudited`, `bellwether.refundedUSDC`
- `bellwether.lastCase` (link to the Kleros case page), `bellwether.vault` (where it holds back revenue)
- ENSIP-31 payment preferences: payee = the vault, accepted assets. ENSIP-25: link to its ERC-8004 identity.

**Reputation feeds back into the mechanism** (this is what makes it more than a display):
- **Audit rate is risk-based:** p rises with the lifetime harm rate and falls with clean audited epochs. Good sellers get audited less, bad ones more.
- **Holdback is risk-based:** a clean record shortens the holdback window (faster cash for honest sellers); a bad one lengthens it.
- **Buyer agents check before paying:** the buyer SDK resolves the seller's name, reads `bellwether.harmRate` and `casesRuled`, and refuses or caps spend above a threshold the buyer sets. The demo shows a buyer agent declining Sage after its record updates.

**Why this is different from existing reputation work:** Kleros' reputation-oracle syncs a Curate list (verified or removed) to ERC-8004: a yes/no badge. ETHOnline 2026's *perjury* uses bonded claims and peer verification to cost "ENS standing". Bellwether's record is a **quantity measured by a court on a random sample of real sales, with the money already refunded**, and it changes how the seller is audited and paid.

**ENS prize fit:** names on Sepolia that resolve, agents found and verified by name before payment, delegated record rights, ENSIP-25/26/31, no hard-coded values, live demo link. All required, all core.

## 6b. Other partner prizes (details in prizes.md)
- **Uniswap:** `distribute()` pays each buyer in its ENSIP-31 preferred asset via a Uniswap v4 pool on Arbitrum Sepolia. Ships with `FEEDBACK.md` and the feedback form.
- **Tachi (stretch):** second vault deployment on Tachi Bitcoin Signet with a test ERC-20 x402 seller; rulings relayed by a disclosed relayer or the self-deployed Ruler.
- **Hedera:** not targeted.

## 7. Known limits (say them before a judge does)

- Small k gives a wide interval. k=5 is a demo; production k grows with the money at stake, and the conservative mode refunds at the interval's lower bound.
- Sybil dilution: a seller can wash-buy from its own wallets to recapture refunds. Mitigations: refunds capped at amount paid; audit levy makes wash volume costly; weighting by verified buyers (ERC-8004 / Curate) is roadmap.
- Arbitrum `blockhash` randomness is sequencer-chosen; VRF is the default for that reason.
- Holdback delays seller cash flow; that's the price of being "Bellwether-insured", shown as a trust badge.
