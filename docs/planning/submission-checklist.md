# Submission checklist

Deadline **Sun 6 Dec 17:00 UTC = 22:30 IST**. Target: submitted by **13:00 UTC / 18:30 IST**.
Submission happens on the ETHGlobal hacker dashboard (ethglobal.com/events/agenticmarkets). Claude can't sign in there for Wei Wei, so the final clicks are theirs. Check the Event Info Center for the exact fields on Thursday, since the rules page is Cloudflare-blocked for Claude.

## Rules compliance (From Scratch track)
Read from the event's Rules page on 2 Dec 2026:
- [ ] **One team per hacker**: joining another team removes you from your current one. Teammates join by invite link from the Team tab.
- [ ] **AI tools**: allowed, but "should assist, not create the entire project". Projects relying entirely on AI "without meaningful contributions from team members may not be eligible for partner prizes or finalist consideration". So Wei Wei's own contributions must be real and documented: product decisions, mechanism choices, the policy text jurors read, testing, the demo, the video. README section "Who did what".
- [ ] **Spec-driven development**: we must include **all spec files, prompts and planning artifacts** in the repo (this prep folder goes in `docs/planning/`, dated 2 Dec, labelled "planning written before kickoff, no code").
- [ ] **Pre-existing work** must be disclosed in writing to ETHGlobal and in the submission. Prior project-specific code, designs or assets aren't allowed on From Scratch. Our prep is text planning only (no code, no UI designs); disclose it anyway.
- [ ] Video: 2–4 min, ≥ 720p, not sped up, no AI voice-over, not recorded on a phone, real narration (no music-plus-captions).
- [ ] Repo created **after** Thu 17:00 UTC; first commit after kickoff. Only the `docs/spec/` planning text predates it (no code). Say so in the README.
- [ ] Git history kept honest (no squashing into one giant commit; many small commits show the build happened during the event).
- [ ] AI usage disclosed: built with Claude Code; README section "How it was built" names it. (ETHGlobal asks about AI tools; confirm the wording on the info page.)
- [ ] Reused open-source pieces credited (kleros-v2 interfaces, KlerosCoreRuler, kleros-x402 template format, x402 packages, Chainlink VRF).
- [ ] Team members listed on the dashboard (solo unless Wei Wei says otherwise).

## Project page fields (typical ETHGlobal form)
- [ ] **Name:** Bellwether
- [ ] **Tagline (≤ 100 chars):** "Kleros rules on five sales; every buyer gets refunded. Statistical justice for agent markets."
- [ ] **Description:** problem → mechanism → what's live (draft in `submission.md` on Sun).
- [ ] **How it's made:** stack, Kleros v2 court 8, x402 exact + custom facilitator settle, Chainlink VRF v2.5, Foundry, Next.js, Claude agents; what was hacky (honest list).
- [ ] **GitHub repo:** public.
- [ ] **Live demo URL:** dashboard (GitHub Pages or Vercel).
- [ ] **Demo video:** 2–4 min, uploaded (YouTube unlisted or direct upload, whichever the form wants).
- [ ] **Logo / cover image** (Claude makes one).
- [ ] **Prize track: choose "Finalist and Partner Prizes"** (finalists present live; partners judge async either way).
- [ ] **Up to 3 partner prizes.** For each: how we used their tools, feedback, comments (Claude drafts all three). ENS if the ENS hook ships; Hedera/Uniswap/Tachi only if their requirements are actually met (need the prize text).
- [ ] **Contract addresses + Arbiscan links** and the **Kleros case links** in the description.

## Repo contents
- [ ] README: one-liner, the problem, how it works (diagram), live links, contract addresses, showcase case table (id, ruling, link), how to run locally, limits and roadmap, credits, "How it was built".
- [ ] `TESTING.md`: the step-by-step guide for testing it yourself.
- [ ] `docs/mechanism.md`: economics and fairness (sampling math, Wilson interval, audit levy, Hilao v. Marcos, Tyson Foods).
- [ ] `docs/showcase.md`: every real case filed during the event, with links.
- [ ] CI green (forge test, typecheck, lint).
- [ ] `.env.example` only; no keys in history (scan with `git log -p | grep -i "private\|0x[0-9a-f]\{64\}"`).

## Final checks (Sun morning)
- [ ] Every link in README and on the form opens.
- [ ] Dashboard loads on phone and laptop, light and dark.
- [ ] Video plays, audio clear, under 4 min.
- [ ] Testnet seller API is up (or the README explains how to start it) for judges who try it.

## After submission
- [ ] Mon 7 Dec: fresh court-8 class filed at 15:00 UTC (20:30 IST) for live judging; fast-forward arbitrator ready.
- [ ] If selected as finalist (shown on the Hacker Dashboard): Mon 22:00 IST warm-up with the 4-min live script + Q&A sheet; 7 min total (4 demo + 3 Q&A).
- [ ] Keep the cloud machine and seller API up until closing (Thu 10 Dec).
