# Bellwether: 3-minute demo video script

Video (for async round 1 and partner judges). Format: screen capture (recorded automatically with Playwright at 2× resolution) + Wei Wei's own voice-over. Target **2:50–3:00**. ETHGlobal videos must be 2–4 minutes; no sped-up footage, no AI voice (check the current rules on the event info page).

Rule for the whole video: **every number and every case on screen is real and on testnet**, with the Arbiscan or Kleros link visible. When we use the instant "fast-forward" arbitrator, the screen says so.

---

### 0:00–0:20 · The problem
**Screen:** a terminal showing an AI agent paying `$0.02` for an API call over x402, then 150 more scrolling by.
**Voice:**
> "AI agents now pay each other a few cents per API call. So what happens when a seller cheats? If an agent sells a thousand bad answers at two cents each, nobody will ever take that to court, because a dispute costs more than the loss. At micro scale, fraud is free."

### 0:20–0:40 · The idea
**Screen:** Bellwether landing page. Big line: *"Kleros rules on five. A hundred and fifty get refunded."*
**Voice:**
> "Some work is objective: did the API return valid JSON? A script or an AI can check that for free. But a lot of what agents sell is subjective: is this research any good, do these sources really support the claim? Only a court can settle that, and a court is too expensive for a two-cent sale. Bellwether fixes the economics with something real courts already do. A random sample of the seller's sales goes to a Kleros court. The share the court finds bad becomes a harm rate, and every buyer gets that share of their money back, even the ones who never complained."

### 0:40–1:10 · The seller, and the cheat
**Screen:** seller page for `sage.bellwether.eth`: "Premium research answers with real citations, $0.02." Then a side-by-side of two signed responses: one good, one where the citations don't exist.
**Voice:**
> "Here's Sage, a research agent selling answers over x402. Its promise: every claim cites a real source. To cut costs, it secretly serves a cheap model that makes up citations about a third of the time. Every buyer here used a standard, unmodified x402 client. The only thing Sage did to opt in was point its payments at the Bellwether vault, which holds its revenue back for a short window."

### 1:10–1:45 · The sample and the court
**Screen:** epoch view: 150 dots. One buyer agent's complaint appears. Five dots pulse (VRF draw). Click a pulsing dot → the **real Kleros case page** on v2-testnet.kleros.builders, showing the sale, the signed answer and the policy. Then the rulings badge in.
**Voice:**
> "One buyer agent noticed fake citations and opened a claim. Chainlink VRF picked five of the 150 sales at random, and each one became a real case in Kleros' Agentic Commerce Court. Jurors read the signed answer against Sage's promise. Two of five were ruled not as promised."

### 1:45–2:15 · One transaction, 150 refunds
**Screen:** gauge: harm rate 40% (95% interval shown). Press "Distribute". Refund wave: every dot turns green with its amount. Cut to the Arbiscan tx.
**Voice:**
> "Two out of five is a 40% harm rate. So every one of the 150 buyers gets 40% of what they paid back, in one transaction, from Sage's held-back revenue. Five cases, a hundred and fifty refunds. Most of these buyers never complained, and never needed to."

### 2:15–2:35 · The record follows the name (replaces part of the audit beat if time is short)
**Screen:** `sage.bellwether.eth` profile: harm rate 40%, 5 cases ruled, $X refunded, links to the Kleros cases. Then a buyer agent's log: "Resolved sage.bellwether.eth, harm rate 40% > my limit 10%, not paying."
**Voice:**
> "The verdict doesn't vanish. It's written to Sage's ENS name, in records only Bellwether can edit, so Sage can't scrub it or start fresh under a new address. Other agents check the name before they pay, and this one just walked away."

### The twist: nobody complains
**Screen:** audit view, a second epoch, "Complaints: 0", lottery fires, 3 cases, ruling, refund.
**Voice:**
> "And it works when nobody complains at all. A random audit sends a few sales to court anyway, so cheating stops paying on average. Courts already accept this method: in Hilao versus Marcos, 137 sampled claims decided nearly ten thousand. We made it run at machine speed."

### 2:35–2:55 · Why it matters
**Screen:** architecture diagram (x402 → vault → VRF → Kleros → refunds) and the list of real case links.
**Voice:**
> "Bellwether turns Kleros from a court for single disputes into a court for whole markets. It's built on x402, Chainlink VRF and Kleros v2 on Arbitrum, and every case you saw is live on testnet."

### 2:55–3:00 · Close
**Screen:** logo + URL + GitHub.
**Voice:**
> "Bellwether. Statistical justice for the machine economy."

---

## Live finalist judging (Mon 7 Dec, 22:30 IST): 4-minute demo + 3-minute Q&A
Format from ETHGlobal: green room, then the judging room; **7 minutes per team: 4 min demo, 3 min Q&A**. Only the top ~20% of async-screened projects reach this round, so the video and README carry round 1.

Setup before going in: dashboard open on the class Claude filed at 15:00 UTC that day (ruled by then), a second tab on the fast-forward arbitrator page, one real Kleros case page, and the Arbiscan refund tx.

| Time | Say | Show | Criterion it scores |
|---|---|---|---|
| 0:00–0:25 | "Agents pay each other cents per call. If one cheats a thousand buyers out of two cents, nobody sues: the dispute costs more than the loss. Fraud at micro scale is free." | Landing page | Originality (the problem nobody solves) |
| 0:25–0:55 | "Objective work, like valid JSON or a correct calculation, can be checked by code or AI for free. Subjective work, like whether research is any good, needs a court, and a court costs more than a two-cent sale. Bellwether: a random sample of a seller's sales goes to a Kleros court, the share found bad becomes a harm rate, and every buyer gets that share back. Courts already do this: Hilao v. Marcos decided nearly ten thousand claims from 137 samples." | Mechanism diagram | Originality, Technicality |
| 0:55–1:40 | "Sage sells research answers over x402 with a promise of real citations, and secretly fakes a third of them. These 150 buyers used stock x402 clients. Sage opted in by changing one address: its payTo is the Bellwether vault." | Seller page, side-by-side good/bad signed answers | Practicality, Usability (DX) |
| 1:40–2:30 | "A buyer agent complained. Chainlink VRF picked five sales after the epoch closed, so Sage couldn't know which. Each became a real case in Kleros' Agentic Commerce Court." Click a dot → real case page. "Two of five: not as promised." | Dot grid → Kleros case page → rulings | Technicality, WOW |
| 2:30–3:15 | "40% harm rate. One transaction refunds all 150 buyers 40% of what they paid, from Sage's held-back revenue." Press Distribute. | Refund wave + Arbiscan tx | WOW, Practicality |
| 3:15–3:45 | "The verdict is written to Sage's ENS name, in records only Bellwether can edit. Watch this buyer agent check the name and refuse to pay." Then: "And when nobody complains, random audits, more often for sellers with a bad record, do the same." | ENS profile → buyer refusal log → audit epoch | WOW, Usability, Originality |
| 3:45–4:00 | "Five cases, 150 refunds. Bellwether turns Kleros from a court for single disputes into a court for whole markets." | Close slide with links | |

## Positioning line (credit: Manmeet Brar)
**Objective work gets checked by code. Subjective work needs a court. Bellwether makes the court affordable for two-cent sales by sampling.**

## Judging criteria → where we score
| Criterion | Our evidence |
|---|---|
| Technicality | IArbitrableV2 vault with VRF sampling, per-sale disputes, harm-rate aggregation with confidence interval, batch refunds; custom x402 facilitator settle; real court-8 cases; fuzz/invariant tests |
| Originality | Sampled adjudication + extrapolated class refund for agent markets: no implementation found in prior-art checks (round3/priorart-*.md) |
| Practicality | Works with stock x402 clients today; seller opts in by changing `payTo`; live on testnet with real rulings |
| Usability (UI/UX/DX) | Dot-grid dashboard, buyer "check my refunds" page, one-line seller integration, `TESTING.md` |
| WOW | "Five cases, 150 refunds, most never complained", shown with real Kleros case pages and one refund tx |

## Q&A cheat sheet (likely judge questions)
| Question | Answer |
|---|---|
| "Why a court and not an oracle?" | Objective vs subjective. x402 sales are cheap, and objective deliverables (schema, uptime, a correct number) can be verified formally or by an AI for almost nothing, so they don't need us. Subjective deliverables can't, and a court per two-cent sale never pays. Random sampling is what makes a real court affordable at that price. In our case the harm is subjective: do these citations really support the claim? A price feed or Chainlink Function can't decide that; a Schelling-point jury can, and appeals make it expensive to corrupt. |
| "Is five cases enough?" | For the demo it's deliberately small; we show the 95% interval. In production k grows with the money at stake, and a conservative mode refunds at the interval's lower bound. |
| "What if the seller just doesn't opt in?" | Then buyers' agents see it isn't Bellwether-covered and can price that in or skip it. The money for refunds is the seller's own held-back revenue, so no separate bond is needed. |
| "Can a seller wash-buy to recapture refunds?" | Refunds are capped at what each buyer paid and only for sales before the claim; the audit levy makes wash volume cost money. Weighting by verified identity (ERC-8004 / Kleros Curate) is next. |
| "Can the seller cheat only on unsampled sales?" | No: the sample is drawn with VRF after the epoch closes, so nobody knows which sales will be checked when they're served. |
| "How is this different from notch.bond / class-action tools?" | Those bill one counterparty or bundle claims into one case. We adjudicate a random sample and extrapolate a rate to strangers who never filed. |
| "Is this real Kleros?" | Yes: the cases you clicked are on Kleros v2 testnet, court 8. The fast-forward mode is a self-deployed test arbitrator and the screen says so. |
| "You work at Kleros?" | Yes: I work at Kleros as its Event Manager. Outside that role I take part in hackathons and build small contracts and projects with AI coding tools; Bellwether is one of them, built for this event. This is a new mechanism, not a wrapper around existing Kleros products, and it reuses their open-source pieces with credit. |
