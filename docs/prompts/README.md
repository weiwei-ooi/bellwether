# Prompts

The ETHGlobal rules ask every project to include its spec files, prompts and planning artifacts. The planning written before kickoff is in [docs/planning/](../planning/) and the build specs are in [docs/spec/](../spec/). This folder holds the rest: the prompts that directed Claude Code while it planned and built Bellwether, and the instructions Wei Wei gave it.

Everything here was exported on 6 Dec 2026 from the records of the one Claude Code session that did the work (its transcript and its workflow runs). Nothing was reworded. The only changes: a short header comment at the top of each workflow script, and a link to a private email removed from Wei Wei's first message. No secret was ever in these prompts: they name the key files the scripts load (for example `secrets/bellwether-keys.env`), never what is in them, and every 0x hash in them is a public transaction hash, address or VRF key hash that also appears in the repo.

## What is here

| File | What it is |
|---|---|
| [instructions.md](instructions.md) | Every message from Wei Wei that reached the build session, verbatim and in time order, with the decision cards Wei Wei answered, the notes a Claude coordinator session added when it relayed those messages, and the wake-up prompts the build session scheduled for itself (including the one that started the build at kickoff). |
| [workflows/](workflows/) | The 25 workflow scripts the build session wrote and ran. Each one starts a set of Claude agents; the prompt each agent got is the template text inside the script. They cover the build, every security review and audit, and every review round on the dashboard and docs. |
| [pre-kickoff/round3-ideation-brief.md](pre-kickoff/round3-ideation-brief.md) | The brief given to the ideation agents in round 3 of idea generation, before 2 Dec, out of which Bellwether was chosen. The earlier rounds ran in a session that is no longer available. |

Not included: Claude's replies to Wei Wei and each tool call the agents made (the results are the commits and the docs), and the platform's own standing instructions to the session.

The prompts the running product sends to Claude are in the code, not here: the watchdog ([packages/watchdog/src/agent.ts](../../packages/watchdog/src/agent.ts), `SYSTEM`), the seller ([packages/seller/src/answers.ts](../../packages/seller/src/answers.ts), `genSystem`), the fast-forward juror ([packages/ffwd/lib/juror.ts](../../packages/ffwd/lib/juror.ts), `buildJurorPrompt`) and the showcase answer generator ([packages/showcase/scripts/gen-answers.ts](../../packages/showcase/scripts/gen-answers.ts)).

## The workflow runs, in order

Times are UTC. "Agents" is how many Claude agents the run started. Kickoff was Thu 3 Dec 17:00 UTC; run 01 was before it and did research only (its notes are in [docs/planning/research/](../planning/research/)).

| # | Started | Workflow | Agents | What it did (resulting commits) |
|---|---|---|---|---|
| 01 | 2 Dec 10:52 | [bellwether-prep-derisk](workflows/01-bellwether-prep-derisk.js) | 7 | Before kickoff, research only: checked the risky technical assumptions behind the plan and wrote dated notes. No project code. |
| 02 | 3 Dec 17:08 | [bellwether-w1-core](workflows/02-bellwether-w1-core.js) | 23 | The kickoff build: BellwetherVault v0, case content, dispute template and ops scripts, with tests and review (`99f0b0a`, `38de8ab`). |
| 03 | 3 Dec 18:43 | [bellwether-w1b-fixes](workflows/03-bellwether-w1b-fixes.js) | 4 | Remaining W1 findings, self-contained Case files for the AI juror (`5db3782`). |
| 04 | 3 Dec 20:06 | [bellwether-w2-rails-agents](workflows/04-bellwether-w2-rails-agents.js) | 21 | The x402 facilitator and seller, buyers, watchdog, keeper and fast-forward vault, with a security review (`28632c7`, `1bfd588`). |
| 05 | 3 Dec 20:08 | [bellwether-ens-layer](workflows/05-bellwether-ens-layer.js) | 15 | The ENS layer: names, per-seller resolvers, writer contract, sync and buyer guard (`1fe88ab`, `f3c716a`). |
| 06 | 3 Dec 21:33 | [w3-dashboard](workflows/06-w3-dashboard.js) | 7 | The dashboard, browser QA and a three-angle review (`503c70e` to `29f2b5b`). |
| 07 | 3 Dec 23:22 | [night2-ffwd-docs-hardening](workflows/07-night2-ffwd-docs-hardening.js) | 34 | Fast-forward demo live, README/TESTING/submission drafts, whole-repo security sweep (`d87cbc3` to `d0cf410`). Resumed once at 00:12. |
| 08 | 4 Dec 00:37 | [uniswap-refund-design](workflows/08-uniswap-refund-design.js) | 5 | Three independent Uniswap designs, a judge panel and the spec (`dd84ee7`). |
| 09 | 4 Dec 01:08 | [uniswap-refunds-build](workflows/09-uniswap-refunds-build.js) | 6 | The refund converter, review, live deploy and conversions, FEEDBACK.md (`0e534d2` to `e00867b`). |
| 10 | 4 Dec 02:26 | [judge-eye-review](workflows/10-judge-eye-review.js) | 5 | Fresh-eyes review as four kinds of judge, merged into a punch list. |
| 11 | 4 Dec 02:43 | [friday-polish](workflows/11-friday-polish.js) | 4 | Worked the punch list: dashboard story, docs, ENS access-control proof (`52577ca` to `7386e69`). |
| 12 | 4 Dec 03:10 | [friday-fixups](workflows/12-friday-fixups.js) | 3 | Leftovers from the polish pass (`8abb456`, `688c8d2`). |
| 13 | 4 Dec 04:35 | [class-d-cheat-mix](workflows/13-class-d-cheat-mix.js) | 3 | The second cheat kind Wei Wei chose for Saturday's class (`1c581ec`, `2db3367`). |
| 14 | 4 Dec 07:08 | [escrow-rail](workflows/14-escrow-rail.js) | 10 | The escrow rail on Diogo's kleros-x402 escrow, after Wei Wei asked for it (`4b6ba6b`, `852525b`). |
| 15 | 4 Dec 07:09 | [deep-audit](workflows/15-deep-audit.js) | 244 | The "quadruple check" Wei Wei asked for: full test runs, fuzzing and a loop-until-dry audit with three-vote verification (`95ae3b3`). |
| 16 | 4 Dec 11:32 | [audit-round-2](workflows/16-audit-round-2.js) | 79 | Second audit pass, including the escrow rail (`2f09914`). |
| 17 | 4 Dec 13:53 | [dashboard-judge-sweep](workflows/17-dashboard-judge-sweep.js) | 61 | Click-through bug sweep and first-time-visitor review. |
| 18 | 4 Dec 14:57 | [dashboard-fix-and-verify](workflows/18-dashboard-fix-and-verify.js) | 13 | Fixed and re-checked the sweep's findings (`85eebba`). A first start was stopped at once and restarted. |
| 19-22 | 4 Dec 18:21 to 5 Dec 06:57 | overnight-scrutiny-round, rounds 1-8 ([r1](workflows/19-overnight-scrutiny-round-r1.js), [r2](workflows/20-overnight-scrutiny-round-r2.js), [r3-r6](workflows/21-overnight-scrutiny-round-r3-r6.js), [r7-r8](workflows/22-overnight-scrutiny-round-r7-r8.js)) | 179, 137, 135, 51, 33, 25, 35, 41 | The overnight review rounds Wei Wei asked for after their walkthrough: novice, judge, functional, truth, consistency, docs and Saturday-ops reviewers, verification, fixes (`f02a571` to `e285740`). Each round's arguments, including the extra instructions added between rounds, are in `workflows/overnight-scrutiny-round-rN.args.json`. |
| 23 | 5 Dec 19:08 | [class-d-publish](workflows/23-class-d-publish.js) | 4 | Published class D's results (`fd9d792`). |
| 24 | 5 Dec 22:30 | [escrow-publish](workflows/24-escrow-publish.js) | 3 | Published the escrow live run (`e0527e2`). |
| 25 | 6 Dec 04:15 | [github-hackathon-readiness](workflows/25-github-hackathon-readiness.js) | | Rules and judge-eye check of the public repo before submission (this folder came out of it). |

Work between these runs (the live runs on the testnets, the ENS syncs and the smaller fixes) was done by the build session directly, as recorded in the commit messages and in [docs/planning/decisions-log.md](../planning/decisions-log.md).
