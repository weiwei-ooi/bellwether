# Decisions log (dated record behind the README section "How it was built")

A note on reading the pre-kickoff plan in this folder: build-plan.md assumed Claude would mostly run on its own, with Wei Wei needed only at the moments marked [WW]. In practice Wei Wei stayed involved through the whole event, as the dated entries below show. Paths such as /tmp/claude-0 and /mnt/project-files in docs/planning and docs/prompts are folders on the team's cloud build machine.

## Before the event (all decided by Wei Wei)

- **Before 1 Dec (Wei Wei; entry added 5 Dec):** rejected the first idea shortlist as too neutral, asked for about 100 ideas scored on usability, scalability, marketing visibility, usefulness and security, and asked for something not already done (Kleros already ships x402 escrow, Verified Agents/ERC-8004, agentkit). Bellwether came out of round 3.
- 2026-12-01: chose Bellwether (sampled justice) from the round-3 shortlist.
- 2026-12-02: track = From Scratch; enter "Finalist and Partner Prizes"; target ENS + Uniswap (Hedera skipped).
- 2026-12-02: made the ENS reputation layer core (with Manmeet Brar's input); adopted the objective-vs-subjective positioning.
- 2026-12-02 11:28 UTC: approved the seller's cheat as misattributed real citations with pinned excerpts (so the AI juror can judge without browsing), and a disclosed demo audit probability p = 1 for showcase audit B.
- 2026-12-02: arranged testnet funds and coordinated with Fortunato (AI juror operator).
- 2026-12-02 11:44 UTC: chose the hybrid payment rail (stock x402 exact first; Diogo's kleros-x402 auth-capture escrow as a second rail on day 2).

## During the event (each entry says who decided: Wei Wei, or Claude for build-time calls Wei Wei could override)

- **3 Dec 2026, 17:55 UTC (Wei Wei):** created the public repository weiwei-ooi/bellwether and later enabled GitHub Pages for the dashboard.
- **3 Dec 2026, 19:10 UTC (Claude):** after W1 review, made every case self-contained in one "Case file" evidence item, because the AI juror may not resolve template data mappings (case 192). Confirmed working: the juror on case 226 quoted the Case file and ruled correctly.
- **3 Dec 2026, 19:20 UTC (Claude):** smoke, A and B filed back to back once case 226 was drawn and voted (A/B gated on reading 226's justification, per PLAN-UPDATES filing order).
- **3 Dec 2026, 20:06 UTC (Claude):** started W2 (x402 rail and agents) and the ENS layer early, since night-1 finished ~3 h ahead of plan. Fast-forward demo uses a MockArbitrator vault ruled by a Claude bot, labelled "not Kleros".
- **4 Dec 2026, 02:42 UTC (Wei Wei):** Uniswap prize pitched as "refund taken in ETH after payout": a separate BellwetherRefundConverter swaps a buyer's USDC refund through a Uniswap v4 pool once it lands; the court vaults and Saturday's class stay unchanged (chosen over swapping inside distribute() or dropping the prize). Spec: docs/spec/uniswap-refunds.md.
- **4 Dec 2026, 04:35 UTC (Wei Wei):** class D (Sat) mixes cheat types: about half keep the misattributed citation (true claim, wrong section), about half state something false about the cited section, so judges see the court catch both. Raised by the judges'-eye review (case 235 read as a technicality).
- **4 Dec 2026, 07:07 UTC (Wei Wei):** build the escrow rail (Diogo's kleros-x402 auth-capture) as the planned second rail and strong backup, even though Fortunato notes current demand is for direct payment; and quadruple-check/test everything for security and stability.
- **4 Dec 2026, 08:47 UTC (Wei Wei):** escrow rail is a small extra; direct x402 payment stays the headline. Finish escrow with one small live run and a 'also works with Kleros escrow (Diogo's kleros-x402)' line.
- **4 Dec 2026, ~18:15 UTC (Wei Wei):** first guided walkthrough of the live dashboard as a first-time visitor; got lost at the epoch case panel and asked for overnight multi-round scrutiny "from every single direction". This started the newcomer-clarity review rounds.
- **5 Dec 2026, 04:15 UTC (Wei Wei, decision card):** go ahead with both live test-network runs today: class D (harden at ~12:50 UTC, then 65 sales and 5 Kleros cases on vault A) and the one escrow run at 15:15 UTC.
- **5 Dec 2026, 04:19 UTC (Wei Wei):** approved rewriting the sellers' ENS agent-context (it said "liable sales are refunded"). Sent with each seller's key by packages/ens/scripts/update-context.ts; transaction hashes: sage 0x344cf585be2256578408c87659ef6ced5e4522f5c485e83159ede2288197b2c6, atlas 0x8ff1a55c51810dc53dfe1d387f543d1bba3d97a2befa53814800d106231aff18 (Sepolia). Also confirmed the ENS app shows the eth.bellwether.* records, and gave the conflict-of-interest sentence (Event Manager at Kleros).
- **5 Dec 2026, ~04:30 UTC (Wei Wei):** got more Sepolia ETH from the Google faucet and approved bridging it to Arbitrum Sepolia (0.04 ETH, L1 tx 0x5c4f4c6cd089859d9dffdc3608676a6fc5d8c7e1f022daca953475a4a7e8546b). Asked for the README credits to show their involvement in full, truthfully.
- **5 Dec 2026, 04:52 UTC (Wei Wei):** approved the README "How it was built" section (DRAFT markers removed) and submitted the Uniswap developer feedback form.
- **5 Dec 2026 (Claude, review round 7):** review round 6 (commit 49c8391) mistakenly edited one Q&A line in the pre-kickoff demo-script.md to add Wei Wei's Kleros disclosure. That line has been restored to its kickoff text. The disclosure is in the README's conflict-of-interest note and in the demo video.
- **6 Dec 2026, before recording (Wei Wei):** ran through the whole dashboard flow again on their own.
- **6 Dec 2026 (Wei Wei):** recorded the 3:58 demo video in their own voice after rehearsing it, asked for the script to be simplified for viewers with no crypto background and for the lemonade-stand analogy; had the submission text rewritten in their own voice, checked its numbers, answered the future-plans questions and submitted the project (~12:36 UTC).
- **6 Dec 2026, ~12:40 UTC (Wei Wei):** asked for the repo to be checked so that anyone who clones it can use it: a fresh-clone check of the install, the tests and the build, and every bug fixed before the deadline.
- **6 Dec 2026, ~12:56 UTC (Wei Wei):** asked for the video script and the live-judging prep notes to be taken out of the public repo, and approved correcting the submission's AI-tools answer to say the workflow prompts are in docs/prompts and their own chat messages are not published.
- **6 Dec 2026, ~14:20 UTC (Wei Wei, decision card):** keep the pre-kickoff planning files (demo-script.md and the rest of docs/planning) as the record of the plan. Their Monday items (a fresh class filed on Monday, a warm-up with a live script and Q&A sheet) were that plan; Wei Wei decided not to prepare for live judging before knowing whether the project is picked, so they are not planned.
