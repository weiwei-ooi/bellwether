# Partner prizes: what they ask and which three we target

Read from ethglobal.com/events/agenticmarkets/prizes on 2 Dec 2026 (via Wei Wei's Chrome). We may pick **up to 3 partner prizes**; each needs "how we used their tools", feedback and comments in the submission.

Finalist prize (top 10): solo hacker gets 250 USDC, plus a finalist pack (ETHGlobal Plus discount, hoodie, $10k AWS credits).

## Recommendation: ENS + Uniswap + Tachi

Update 2 Dec (after Manmeet Brar's feedback): the **ENS reputation layer is now a core part of Bellwether**, not a prize add-on. See architecture.md §6.

| Prize | Pot | What they require | How Bellwether fits | Extra build | Fit |
|---|---|---|---|---|---|
| **ENS: Best Integration of AI Agents with ENSv2** | $5,000 (2k/1.5k/1k/500) | ENS must clearly improve agent identity or discoverability (not cosmetic). Names registered on **Sepolia or mainnet** and resolving. **No hard-coded values. Live demo link required** (video alone doesn't qualify). Hints: agent fleets as subnames, Enhanced Access Control delegating record edits to agents, ENSIP-25 (link name to an agent registry), ENSIP-26 (agent text records), ENSIP-28 (owned accounts), ENSIP-31 (payment preferences). | Every seller agent is a subname (`sage.bellwether.eth`). Its records carry the **court-tested harm rate** and audit history (ENSIP-26), the vault as its x402 payee and the assets it accepts (ENSIP-31), and its ERC-8004 entry (ENSIP-25). The keeper agent holds delegated rights (Enhanced Access Control) to update *only* the harm-rate records after each ruling, so the seller can't scrub its own record. **Buyer agents resolve the name before paying and skip sellers with a high harm rate.** That's real discoverability and trust, not decoration. | ~4–6 h (Sat) | **Strong** |
| **Uniswap: Build with Uniswap** (From Scratch) | $3,000 (1.5k/1k/500) | Integrate any part of the Uniswap stack (API, v2/v3/v4, hooks…). Public repo, **FEEDBACK.md**, and the Uniswap developer feedback form submitted with its link. README must point to the exact contracts and lines. | **Refunds in the buyer's preferred asset.** A buyer's ENS payment preference (ENSIP-31) says e.g. "pay me in WETH". `distribute()` routes that buyer's USDC refund through a Uniswap v4 pool on Arbitrum Sepolia. Ties the ENS and Uniswap integrations into one story. | ~4–5 h (we seed our own test pool if liquidity is thin) | Good |
| **Tachi: Best Agentic App on Bitcoin** | $1,750 (1k/500/250) | Deploy a contract on **Tachi (Bitcoin Signet)** and show a working E2E flow. Ideas they list include **x402 on Tachi** and **ERC-8183-style escrow with a designated evaluator**. | Second deployment of the same vault on Tachi Signet with a test ERC-20 and an x402 seller. Kleros stays on Arbitrum: a relayer posts the court-8 rulings to the Tachi vault (disclosed as a trusted relay), or the self-deployed Ruler is used there. The constructor-parameter arbitrator design makes this cheap. | ~4 h (Sun morning, cuttable) | OK, low effort if Tachi's EVM tooling cooperates |
| Hedera: Most Profitable Agent | $7,000 (4k/2k/1k) | Agent with its own Hedera account that **earns from counterparties other than the builder** and pays its own inference/data. Revenue/cost ledger on HashScan. | Poor. Bellwether is a court-and-refund layer, not a profit-making agent; Kleros isn't on Hedera; "revenue from other people's wallets" is hard to get in 72 h. | Large, splits focus | Weak |
| Hedera: Smartest DeFi Agent | $7,000 | AI agent executing a DeFi action on Hedera. | None. | — | None |
| Hedera / Uniswap Continuity tracks | — | Continuity Track only. | Not eligible (we're From Scratch). | — | — |

### Why not Hedera, despite the biggest pot
Both open Hedera tracks reward a different product (a profitable agent, a DeFi trading agent). Chasing one would mean a second, unrelated build on a chain Kleros doesn't support, which weakens the main project the finalist judges score. ENS + Uniswap fit the story naturally and reinforce each other.

## Prize-driven deliverables (added to the plan)
- ENS: register `bellwether.eth` (or similar) on Sepolia; subnames per seller; ENSIP-25/26/31 records; keeper with delegated record rights; buyer agent's pre-payment ENS check; live dashboard link in the submission.
- Uniswap: v4 (or v3) pool on Arbitrum Sepolia, preferred-asset refund path in `distribute`, `FEEDBACK.md`, the feedback form link, README pointers to exact lines.
- Tachi: Signet deployment + one E2E flow + README section; dropped first if time is short.
