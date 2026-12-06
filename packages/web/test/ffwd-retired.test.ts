// 5 Dec: harden.ts also took the fast-forward vault off the shared Chainlink VRF subscription (final audit F20), so an
// ffwd epoch with no random draw requested must not read as "waiting for" one; epoch 0, the completed run, is unchanged.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TimelineStep } from "../src/lib/chain";
import { FFWD_NO_NEW_RUNS, ffwdAwaitsNoDraw, ffwdNoRunTimeline } from "../src/lib/ffwd";

const tx: TimelineStep["txs"][number] = { hash: "0x01", block: 1n, label: "request" };
const step = (key: string, state: TimelineStep["state"], detail: string, txs: TimelineStep["txs"] = []): TimelineStep => ({ key, label: key, state, detail, time: null, txs });
// An open epoch with no sales (as ffwd epoch 1): the audit route lists the random draw before the audit.
const open: TimelineStep[] = [
  step("sales", "now", "0 sales paid into the vault"),
  step("close", "pending", "epoch still open"),
  step("vrf", "pending", "waiting for a random number from Chainlink VRF"),
  step("origin", "pending", "every fast-forward epoch is audited, once the holdback ends and the random draw arrives"),
  step("sample", "pending", "not drawn yet"),
];

describe("fast-forward vault off the VRF subscription (5 Dec)", () => {
  it("the note says no new runs and points at epoch 0", () => {
    expect(FFWD_NO_NEW_RUNS).toBe("No new fast-forward runs: this vault was taken off the Chainlink VRF subscription on 5 Dec; epoch 0 is the completed run.");
  });
  it("applies only while no random draw has been requested", () => {
    expect(ffwdAwaitsNoDraw(open)).toBe(true);
    expect(ffwdAwaitsNoDraw([step("vrf", "pending", "random number requested from Chainlink VRF", [tx])])).toBe(false);
    expect(ffwdAwaitsNoDraw([step("vrf", "done", "Chainlink VRF returned a random number", [tx])])).toBe(false);
    expect(ffwdAwaitsNoDraw([step("sales", "done", "")])).toBe(false);
  });
  it("replaces the pending draw, audit and sample lines with short ones, and leaves the rest alone", () => {
    const out = ffwdNoRunTimeline(open);
    expect(out.find((s) => s.key === "vrf")!.detail).toBe("not requested: no new fast-forward runs");
    expect(out.find((s) => s.key === "origin")!.detail).not.toMatch(/random draw arrives|every fast-forward epoch is audited/);
    expect(out.find((s) => s.key === "sample")!.detail).toBe("not drawn: no new fast-forward runs");
    expect(out.map((s) => s.detail).join(" ")).not.toMatch(/waiting for a random number/);
    // The full sentence is shown once, under "The sample", not again in the timeline.
    expect(out.map((s) => s.detail)).not.toContain(FFWD_NO_NEW_RUNS);
    const changed = new Set(["vrf", "origin", "sample"]);
    expect(out.filter((s) => !changed.has(s.key))).toEqual(open.filter((s) => !changed.has(s.key)));
    expect(out.map((s) => s.state)).toEqual(open.map((s) => s.state));
  });
  it("never rewrites a done step (epoch 0's completed run)", () => {
    const done = [step("vrf", "done", "Chainlink VRF (a provably fair random draw) returned a random number", [tx]), step("origin", "done", "audited")];
    expect(ffwdNoRunTimeline(done)).toEqual(done);
  });
  it("EpochView uses it for the sample and harm-rate lines, and the banner is in the past tense", () => {
    const view = readFileSync(join(__dirname, "..", "src", "components", "EpochView.tsx"), "utf8");
    expect(view).toMatch(/sample\.length === 0 && ffNoDraw \? \(\s*<p className="mt-2 text-muted">\{FFWD_NO_NEW_RUNS\}<\/p>/);
    expect(view).toMatch(/const ffNoDraw = !!ff && !failSafe && ffwdAwaitsNoDraw\(d\.timeline\)/);
    const ui = readFileSync(join(__dirname, "..", "src", "components", "ui.tsx"), "utf8");
    expect(ui).toContain("so its demo run went through the whole loop in minutes (epoch 0, 3 Dec)");
    expect(ui).not.toContain("each demo run goes through");
  });
});
