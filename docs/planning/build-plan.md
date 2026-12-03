# Bellwether: 72-hour build plan

**T+0 = Thu 3 Dec, 17:00 UTC = 22:30 IST** (Wei Wei is in India, UTC+5:30).
**Deadline = Sun 6 Dec, 17:00 UTC = 22:30 IST.** We aim to submit by **Sun 13:00 UTC / 18:30 IST** (4 h buffer).
**Live judging = Mon 7 Dec, 17:00 UTC = 22:30 IST.**

Claude starts automatically at T+0 (a scheduled task is set). Wei Wei is only needed at the moments marked **[WW]**, all placed in Indian daytime.

### Key timing fact (checked on-chain, 2 Dec)
Testnet court 8 now rules in about **1.2 h** (cases 221–224), not the ~38 h in the old repo config. That means we can file a real case, get it ruled and enforce it **several times during the event**. We still file the showcase class in the first 6 hours, so there's time to recover if the testnet AI juror is down or a template doesn't render.

### How the work is split (Ultra Code)
Each block below runs as a **Workflow** of up to ~10 agents (build → test → adversarial review), with this thread as the conductor. Planned workflows:
1. **W1 Core contracts**: vault, mock arbitrator, template, Foundry tests, deploy scripts.
2. **W2 Rails and agents**: facilitator, seller API, buyer swarm, watchdog, keeper, devnet juror bot.
3. **W3 Dashboard**: Next.js UI, wired to chain events.
4. **W4 Hardening**: code review, security review, fuzz tests, end-to-end rehearsal on all three arbitrators.
5. **W5 Polish**: README, diagrams, demo-video capture (Playwright screen recording), submission text.

---

## Day 1: Thu 17:00 UTC → Fri 17:00 UTC (Thu 22:30 → Fri 22:30 IST)

| UTC | IST | Hours | What happens | Done when |
|---|---|---|---|---|
| Thu 17:00 | 22:30 | T+0 | Create empty public repo `bellwether`, pnpm monorepo skeleton, copy the prep docs into `docs/spec/`. Re-check court 8 periods, arbitration cost, and that the AI juror ruled a case in the last 24 h. Fund check on the deployer. Create Chainlink VRF v2.5 subscription (funded in native ETH). | Repo exists, checks pass |
| 17:30 | 23:00 | T+0.5 | **Launch W1.** `BellwetherVault` + `MockArbitrator` + template/policy JSON + Foundry tests (sampling, harm rate, caps, refuse-to-arbitrate, freeze, distribute). In parallel, a script generates the seller's 150 signed answers (≈30% with fabricated citations) for the showcase class. | `forge test` green, ≥90% line coverage on the vault |
| 20:00 | 01:30 | T+3 | Deploy vault on Arbitrum Sepolia against **real court 8**; register template; verify on Arbiscan; pin policy and agreement on IPFS. **Smoke case**: one sampled sale → one real dispute. Open its page on `v2-testnet.kleros.builders` and check it renders (case 192 in kleros-x402 failed here). | Smoke case page renders all fields |
| 21:00 | 02:30 | T+4 | **Showcase class A (reactive):** 150 buyer wallets pay via EIP-3009 into the vault; watchdog opens a claim; VRF draws k=5; 5 disputes filed; evidence posted. **Showcase audit B (proactive):** a second epoch, audit lottery fires, k=3 disputes. See `day1-dispute-checklist.md`. | 8 disputes filed by **≤ 23:00 UTC (04:30 IST)** |
| 23:00 | 04:30 | T+6 | Watch drawing and votes on the smoke case. As rulings land (~1–2 h), run `distribute` for real. **First real end-to-end refund on testnet.** | Arbiscan tx refunding 150 wallets |
| Fri 00:00 | 05:30 | T+7 | **Launch W2** (overnight in UTC, morning in India): x402 facilitator (`/settle` via vault), Sage Research API seller (Express + `@x402/express`, `payTo = vault`, response signing), buyer swarm on stock `@x402/fetch`, watchdog agent, keeper, devnet deploy + our own devnet juror bot, self-deployed KlerosCoreRuler. | One buyer pays through **real x402** end to end |
| 08:00 | 13:30 | T+15 | **[WW] 20-min check-in**: Wei Wei looks at the first real refund tx and the court cases, answers open questions (prizes, ENS name). | |
| 08:00 | 13:30 | T+15 | Backup class: if any showcase case failed (refused, not drawn, template issue), fix and file a **second showcase class** now. | All showcase cases ruled or re-filed |
| 10:00 | 15:30 | T+17 | Re-run the showcase flow **through the real x402 rail** (not the direct EIP-3009 script), so the "every payment was a real x402 call" claim is true. Class C. | Class C filed |
| 12:00 | 17:30 | T+19 | **ENS reputation layer (core)**: register `bellwether.eth` on Sepolia ENSv2, `BellwetherRegistry` minting seller subnames with registry-only reputation records, keeper writes records after each ruled epoch (backfill classes A/B), buyer SDK pre-payment check, risk-based audit rate and holdback. | `sage.bellwether.eth` shows the real harm rate from class A; a buyer agent refuses to pay above threshold |
| 15:00 | 20:30 | T+22 | Devnet rehearsal of the whole loop (~25 min) and Ruler rehearsal (instant). Fix what breaks. | All three arbitrator modes pass the same e2e script |
| 17:00 | 22:30 | T+24 | **End of day 1.** Contracts final (v1). Real rulings on court 8 enforced. | |

## Day 2: Fri 17:00 UTC → Sat 17:00 UTC (Fri 22:30 → Sat 22:30 IST)

| UTC | IST | Hours | What happens | Done when |
|---|---|---|---|---|
| Fri 17:00 | 22:30 | T+24 | **Launch W3 Dashboard**: landing, seller page, epoch "dot grid" hero view with links to real Kleros case pages, harm-rate gauge with 95% interval, refund wave animation, buyer lookup, mechanism page. Read from contract events with viem. | Dashboard shows classes A/B/C from chain |
| Sat 01:00 | 06:30 | T+32 | Reputation pages in the dashboard (seller name → record → linked Kleros cases). Uniswap v4 pool on Arbitrum Sepolia and refunds in the buyer's preferred asset; `FEEDBACK.md`. | Reputation page live; one refund paid in WETH via Uniswap |
| 03:00 | 08:30 | T+34 | **Launch W4 Hardening** (multi-agent, loop until dry): `/code-review` at max level and `/security-review` on every package; Slither + Aderyn static analysis; Foundry invariant/fuzz tests (refunds ≤ holdback + bond, no double claim or double distribute, only the arbitrator can rule, sample drawn only after epoch close, registry-only ENS records); adversarial attacker agents (wash-buying, front-running settle, griefing claims, reentrancy on distribute, key leakage in agents/facilitator); secrets scan of git history. Each finding verified by independent skeptics before fixing. | No open high or medium findings; report in `docs/security.md` |
| 08:00 | 13:30 | T+39 | **[WW] 45-min review**: Wei Wei clicks through the live dashboard (guided), gives feedback on look and wording. | Feedback list |
| 09:00 | 14:30 | T+40 | Apply feedback. Deploy dashboard (GitHub Pages or Vercel). Live x402 demo endpoint running from the cloud machine during recording windows. | Public URL works on phone and laptop |
| 13:00 | 18:30 | T+44 | **Final showcase class D** on court 8 through the finished UI and rail, filed so its rulings land during Wei Wei's evening; this is the class the video shows. | Class D ruled and distributed |
| 17:00 | 22:30 | T+48 | **End of day 2.** Feature freeze. | |

## Day 3: Sat 17:00 UTC → Sun 17:00 UTC (Sat 22:30 → Sun 22:30 IST)

| UTC | IST | Hours | What happens | Done when |
|---|---|---|---|---|
| Sat 17:00 | 22:30 | T+48 | **Launch W5 Polish**: README (problem, mechanism, architecture diagram, addresses, case links, how to run, limits, credits), docs site page, economics one-pager. Scripted Playwright screen capture of the demo flow at 2× resolution. | README complete |
| Sun 00:00 | 05:30 | T+55 | Tachi Signet deployment + one E2E flow (cuttable). Write the **testing guide** for Wei Wei (`TESTING.md`): step by step, with wallet setup, faucet links, and what to click. | Guide done |
| Sat 23:00 | 04:30 | T+54 | Second hardening pass on the final diff (`/code-review`, `/security-review`) after polish changes. | Clean |
| Sun 04:00 | 09:30 | T+59 | **[WW] 1 h**: Wei Wei runs the testing guide themself (Claude on standby in thread). | Wei Wei has done a full loop |
| 05:30 | 11:00 | T+60.5 | **[WW] 1 h**: record voice-over for the 3-min video over the captured footage (script in `demo-script.md`). Claude edits/assembles with ffmpeg. | Video file ≤ 4 min |
| 08:00 | 13:30 | T+63 | Submission text drafted in `submission.md`; Claude fills what it can. | |
| 10:00 | 15:30 | T+65 | **[WW] 30 min**: Wei Wei submits on the ETHGlobal dashboard (Claude can't sign in for them), selects partner prizes. | **Submitted by 13:00 UTC / 18:30 IST** |
| 13:00 | 18:30 | T+68 | Buffer. Make repo public if not already; final link checks. | |
| 17:00 | 22:30 | T+72 | **Deadline.** | |

## Mon 7 Dec: live judging (17:00 UTC / 22:30 IST)
- 15:00 UTC (20:30 IST): Claude files a **fresh class on court 8** so a real ruling lands during or right after judging. Ruler mode is ready as "fast-forward" if the judges want to see it happen in a minute.
- 16:30 UTC (22:00 IST): **[WW]** 15-min warm-up using the 4-minute live script and the Q&A cheat sheet in `demo-script.md`.
- 17:00 UTC (22:30 IST): **[WW]** live finalist judging if selected: 7 min (4-min demo + 3-min Q&A). Selection shows on the Hacker Dashboard after the async round (top ~20%).

---

## What Wei Wei needs to do, in total
About **5 hours** across the event, all in daytime IST: Fri 13:30 check-in (20 min), Sat 13:30 review (45 min), Sun morning test + voice-over + submit (~2.5 h), Mon 22:00 judging (~1 h). Plus the pre-event setup in `README.md` (about 1 h, today or tomorrow).

## Cut list (if we're behind, cut from the bottom)
1. ERC-8004 feedback write (stretch already)
2. Tachi deployment, then the Uniswap preferred-asset refunds
3. Risk-based holdback (keep risk-based audit rate)
4. Buyer lookup page
5. Devnet juror bot (keep Ruler + real court 8 only)
6. Audit lottery as its own epoch type (keep it as a keeper-triggered `audit()` call)

Never cut: real court-8 cases, the x402 rail with stock clients, the ENS reputation layer, the dot-grid hero view, the one-tx refund.
