// r13 regression findings: fast-forward epoch 1 (no new runs) must not promise a future ruling or refund, must state
// FFWD_NO_NEW_RUNS once, and the class D epoch page says when its sample drew only one kind of cheat.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TimelineStep } from "../src/lib/chain";
import { FFWD_NO_NEW_RUNS, FFWD_NO_RUN_REFUND, ffwdNoRunHeadline, ffwdNoRunTimeline } from "../src/lib/ffwd";
import { oneKindNote, type CheatKind } from "../src/lib/groundTruth";

const step = (key: string, state: TimelineStep["state"], detail: string): TimelineStep => ({ key, label: key, state, detail, time: null, txs: [] });
// Fast-forward epoch 1 as built by chain.ts (open, 0 sales, audit route).
const ff1: TimelineStep[] = [
  step("sales", "now", "0 sales paid into the vault"),
  step("close", "pending", "epoch still open; no buyer has paid into it yet, so nothing is waiting on it"),
  step("vrf", "pending", "waiting for a random number from Chainlink VRF"),
  step("origin", "pending", "every fast-forward epoch is audited, once the holdback ends and the random draw arrives"),
  step("sample", "pending", "not drawn yet"),
  step("disclosure", "pending", "waiting for the seller's disclosures"),
  step("filed", "pending", "no cases opened yet"),
  step("ruled", "pending", "after the cases are filed"),
  step("distributed", "pending", "after the ruling"),
  step("released", "pending", "after the refunds, or after the holdback if there is no court"),
];
const view = readFileSync(join(__dirname, "..", "src", "components", "EpochView.tsx"), "utf8");

describe("fast-forward epoch with no new runs (r13 raw[0], raw[1])", () => {
  it("timeline: later court steps say no new runs; sales, close and release are untouched; states unchanged", () => {
    const out = ffwdNoRunTimeline(ff1);
    const d = Object.fromEntries(out.map((s) => [s.key, s.detail]));
    expect(d.vrf).toBe("not requested: no new fast-forward runs");
    expect(d.disclosure).toBe("nothing to disclose: no new runs");
    expect(d.filed).toBe("no cases: no new runs");
    expect(d.ruled).toBe("nothing to rule on: no new runs");
    expect(d.distributed).toBe("nothing to refund: no new runs");
    for (const k of ["sales", "close", "released"]) expect(d[k]).toBe(ff1.find((s) => s.key === k)!.detail);
    expect(out.map((s) => s.state)).toEqual(ff1.map((s) => s.state));
    const all = out.map((s) => s.detail).join(" ");
    expect(all).not.toContain(FFWD_NO_NEW_RUNS);
    expect(all).not.toMatch(/waiting for|after the cases are filed|after the ruling$/);
  });
  it("timeline: done and skipped steps (epoch 0) are never rewritten", () => {
    const done = ff1.map((s) => ({ ...s, state: "done" as const }));
    expect(ffwdNoRunTimeline(done)).toEqual(done);
    const skipped = ff1.map((s) => ({ ...s, state: "skipped" as const }));
    expect(ffwdNoRunTimeline(skipped)).toEqual(skipped);
  });
  it("headline and refund text", () => {
    expect(ffwdNoRunHeadline(0)).toBe("Open, no new runs: 0 sales.");
    expect(ffwdNoRunHeadline(1)).toBe("Open, no new runs: 1 sale.");
    expect(FFWD_NO_RUN_REFUND).toBe("No sales, and no new fast-forward runs, so nothing will be judged or refunded in this epoch.");
  });
  it("EpochView uses them only when ffNoDraw, and shows FFWD_NO_NEW_RUNS once", () => {
    expect(view).toMatch(/: ffNoDraw && phase === "open"\s*\? ffwdNoRunHeadline\(state\.sales\)/);
    expect(view).toContain('{ffNoDraw ? "nobody (no new runs)" : "nobody yet"}');
    expect(view).toMatch(/\) : ffNoDraw && phase === "open" && state\.sales === 0 \? \(\s*<p className="mt-2 text-sm text-muted">\{FFWD_NO_RUN_REFUND\}<\/p>/);
    // The no-runs refund branch comes before the general open branch (which promises a later ruling).
    expect(view.indexOf("{FFWD_NO_RUN_REFUND}")).toBeLessThan(view.indexOf('judges some of the sampled sales not as promised'));
    expect(view.match(/\{FFWD_NO_NEW_RUNS\}/g)?.length).toBe(1);
  });
});

describe("one kind of cheat drawn (r13 raw[2] item 3)", () => {
  const m = (...k: CheatKind[]) => new Map(k.map((x, i) => [String(i), x]));
  it("says which kind only when all sampled cheats are one kind", () => {
    expect(oneKindNote(m("misattribution"))).toBe(" In this epoch the sample drew only a wrong citation.");
    expect(oneKindNote(m("falseClaim"))).toBe(" In this epoch the sample drew only a false statement.");
    expect(oneKindNote(m("misattribution", "misattribution"))).toBe(" In this epoch the sample drew only wrong citations.");
    expect(oneKindNote(m("falseClaim", "falseClaim"))).toBe(" In this epoch the sample drew only false statements.");
    expect(oneKindNote(m("misattribution", "falseClaim"))).toBe("");
    expect(oneKindNote(m())).toBe("");
  });
  it("EpochView appends it right after the two-kinds sentence, from the epoch's kinds map", () => {
    expect(view).toMatch(/statement it contradicts\)\."\}\s*\{oneKindNote\(kinds\)\}/);
  });
});
