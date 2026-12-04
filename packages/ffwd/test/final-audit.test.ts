// Final audit (docs/security/final-audit.md): the live ffwd demo no longer wedges on a third party's sale or close,
// or on a lost VRF fulfilment.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { checkRun, freshEpochStep, vrfStep } from "../lib/runs.js";
import { FFWD_DIR } from "../lib/net.js";

const S = (b: number, n: number) => ({ buyer: `0x${String(b).repeat(40)}` as Hex, nonce: `0x${String(n).repeat(64)}` as Hex });
const ours = [S(1, 1), S(2, 2), S(3, 3)];

describe("final audit: ffwd runs", () => {
  it("a run whose epoch holds a foreign sale is unusable (was: 'has 7 sales, expected 6' on every rerun)", () => {
    expect(checkRun(1, [...ours, S(9, 9)], ours)).toEqual({ usable: false, reason: "epoch holds 1 sale(s) the demo did not make" });
    expect(checkRun(1, ours.slice(0, 2), ours)).toEqual({ usable: true }); // still selling
    expect(checkRun(1, ours, ours)).toEqual({ usable: true });
  });
  it("a run closed by someone else before all our sales landed is unusable", () => {
    expect(checkRun(2, ours.slice(0, 1), ours)).toMatchObject({ usable: false });
    expect(checkRun(2, ours, ours)).toEqual({ usable: true });
  });
  it("matches by (buyer, nonce), not by count or order", () => {
    expect(checkRun(2, [ours[2], ours[0], ours[1]], ours)).toEqual({ usable: true });
    expect(checkRun(2, [ours[0], ours[1], { ...ours[2], nonce: S(0, 7).nonce }], ours)).toMatchObject({ usable: false });
  });
  it("starts a new run only on a fresh epoch: a stale or foreign one is closed first", () => {
    const base = { status: 1, sales: 0, openedAt: 1000n, epochDuration: 120n, now: 1050n, k: 3 };
    expect(freshEpochStep(base)).toEqual({ do: "use" });
    expect(freshEpochStep({ ...base, now: 30_000n })).toMatchObject({ do: "close", by: "anyone" }); // the live epoch 1, open 8 h
    expect(freshEpochStep({ ...base, sales: 3 })).toMatchObject({ do: "close", by: "seller" });
    expect(freshEpochStep({ ...base, sales: 1 })).toMatchObject({ do: "wait", until: 1120n });
  });
  it("a lost VRF fulfilment is re-requested after VRF_RETRY_AFTER and expired after VRF_TIMEOUT", () => {
    const v = { wordSet: false, vrfRequestId: 7n, requestedAt: 1000n, holdbackEnd: 900n, retryAfter: 86_400n, vrfTimeout: 604_800n };
    expect(vrfStep({ ...v, now: 2000n })).toBe("wait");
    expect(vrfStep({ ...v, now: 1000n + 86_401n })).toBe("rerequest");
    expect(vrfStep({ ...v, now: 900n + 604_800n })).toBe("expire");
    expect(vrfStep({ ...v, wordSet: true, now: 1n })).toBe("done");
    expect(vrfStep({ ...v, vrfRequestId: 0n, now: 2000n })).toBe("request");
  });
  it("demo.ts uses these checks (run pick, sales check, VRF step)", () => {
    const src = readFileSync(join(FFWD_DIR, "scripts", "demo.ts"), "utf8");
    expect(src).toMatch(/!r\.steps\.abandoned/);
    expect(src).toMatch(/freshEpochStep\(/);
    expect(src).toMatch(/checkRun\(\(await epoch\(\)\)\.status, page, oursIn\(e\)\)/);
    expect(src).toMatch(/s0 === "expire"/);
    expect(src).toMatch(/s0 === "rerequest"/);
  });
});
