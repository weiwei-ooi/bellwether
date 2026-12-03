# Bellwether prep pack

ETHGlobal **Agentic Markets** (async, From Scratch track). Prepared 2 Dec 2026. No project code yet; it starts at kickoff.

| | UTC | India (IST) |
|---|---|---|
| Hacking starts | Thu 3 Dec 17:00 | Thu 3 Dec 22:30 |
| **Submission deadline** | **Sun 6 Dec 17:00** | **Sun 6 Dec 22:30** |
| Our target submit | Sun 6 Dec 13:00 | Sun 6 Dec 18:30 |
| Live judging | Mon 7 Dec 17:00 | Mon 7 Dec 22:30 |
| Closing ceremony | Thu 10 Dec 17:00 | Thu 10 Dec 22:30 |

Prizes (from the ETHGlobal email): $50k across Hedera ($15k), Uniswap Foundation ($5k), ENS ($5k), Tachi ($1.75k).

## Files
0. **[PLAN-UPDATES.md](PLAN-UPDATES.md): read first. Overrides the older docs where they disagree (research pass, 2 Dec).**
1. [architecture.md](architecture.md): contracts, agents, x402 rail, UI, design decisions, known limits.
2. [build-plan.md](build-plan.md): hour by hour, UTC and IST, with the Ultra Code workflow split and a cut list.
3. [kleros-reuse.md](kleros-reuse.md): repos to reuse and every testnet address, with live on-chain checks.
4. [day1-dispute-checklist.md](day1-dispute-checklist.md): getting real court-8 cases filed, ruled and enforced on night 1.
5. [demo-script.md](demo-script.md): 3-min video script, 2-min live-judging version, Q&A cheat sheet.
6. [submission-checklist.md](submission-checklist.md): rules, form fields, repo contents, final checks.
7. [prizes.md](prizes.md): partner prize requirements and our three picks (ENS, Uniswap, Tachi).

## Important finding from today
The Kleros testnet's Agentic Commerce Court (court 8) now rules in about **1.2 hours** (cases 221–224 this week; appeal period is 45 min on-chain), not the ~38 hours the old repo config implied. So real Kleros rulings can happen several times during the event, and even shortly before live judging. That makes the demo much stronger: every case on screen can be real.

## How long and how much usage
- **Time:** the event's 72 hours are enough for a polished build. Claude works through all of it (about 35–45 hours of active agent work, including overnight in India). Wei Wei needs about **5 hours**, all in Indian daytime, plus ~1 hour of setup before kickoff.
- **Claude usage:** heavy, as agreed. About 5 Ultra Code workflows of up to ~10 agents each (contracts, rails and agents, dashboard, hardening, polish) plus repeated test and review loops. A rough guess is tens of millions of tokens over the 3 days, mostly cached reads. If a plan limit is hit, work pauses until it resets; the plan has slack for that.
- **Real money outside Claude:** only the Anthropic API key the demo's own agents use (seller answers, watchdog, devnet juror): roughly **$5–20**. Everything on-chain is testnet. Pinata, GitHub Pages and Vercel free tiers are enough.

## Before tomorrow: what only Wei Wei can do
1. **Testnet ETH for the deployer** `0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9` (Arbitrum Sepolia), about **0.1 ETH**. Fastest: ask a Kleros colleague to send some. Self-serve: Google Cloud Web3 faucet (Ethereum Sepolia, Google sign-in) then bridge.arbitrum.io to Arbitrum Sepolia, or the Alchemy / QuickNode Arbitrum Sepolia faucets (may need a small mainnet balance). ✅ 20 USDC already sent.
2. ~~LINK~~ **Not needed.** Chainlink VRF v2.5 subscriptions can be paid in native ETH.
3. ~~Testnet PNK from Fortunato~~ **Not needed.** The testnet PNK faucet gives 10,000 PNK per address; Claude claims it from two wallets if a backup juror is ever needed. The testnet AI juror (`0x2453…d8C6`) runs on its own: it took all seats in cases 221–225 this week. A friendly heads-up to Fortunato that we'll file ~30 cases Thu–Mon is still nice.
4. ~~Pinata~~ **Not needed.** We use Kleros' own unauthenticated IPFS pinning endpoint (the one kleros-disputant-cli uses).
5. ✅ **Anthropic API key** created by Claude ("bellwether-hackathon", expires 1 Jan 2027), tested, stored in the project's private secrets folder.

## Open questions only Wei Wei can answer
1. **Partner prizes:** recommended ENS + Uniswap + Tachi, skipping Hedera (see prizes.md).
2. **Solo or team?** Anyone to add on the dashboard?
3. **ENS name:** OK to register something like `bellwether.eth` on Sepolia ENS (free, testnet)?
4. **Video voice:** will you record the voice-over yourself (recommended, and ETHGlobal may require a real voice)?
5. **Repo visibility:** public from the first commit (recommended; it proves the build happened during the event)?
6. **Kleros optics:** fine to credit Fortunato and Federico for the class-action idea and Diogo for kleros-x402 in the README?

## What Claude does at kickoff without waiting
At Thu 17:01 UTC (22:31 IST) a scheduled task wakes this thread and the build starts per `build-plan.md`: repo, contracts, deploy, then real court-8 cases filed by Fri 04:30 IST. The first real refund on testnet should be on-chain before Wei Wei wakes up on Friday. At the end, `TESTING.md` walks Wei Wei through testing everything themself.
