import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { assertLiveNight1, assertLiveScope, night1Of, NIGHT1, spendLeft } from "../src/night1.js";
import type { ClassState } from "../../ops/lib/flow.js";

const A = NIGHT1.arbitrumSepolia!.A!;
const opsState = (cls: string) => JSON.parse(readFileSync(new URL(`../../ops/state/arbitrumSepolia-${cls}.json`, import.meta.url), "utf8")) as ClassState;

describe("W2-R5: night-1 epochs are pinned in code", () => {
  it("the pin matches the committed ops state files and the deployments", () => {
    const dep = JSON.parse(readFileSync(new URL("../../ops/deployments/arbitrumSepolia.json", import.meta.url), "utf8"));
    for (const [cls, pin] of Object.entries(NIGHT1.arbitrumSepolia!)) {
      expect(dep.vaults[cls].address.toLowerCase()).toBe(pin!.vault.toLowerCase());
      const s = opsState(cls);
      expect(s.vault.toLowerCase()).toBe(pin!.vault.toLowerCase());
      expect(s.epoch).toBe(pin!.epoch);
      for (const d of pin!.disputes) expect(s.filed.map((f) => f.disputeId)).toContain(d);
    }
  });
  it("a missing or overwritten state file never turns a night-1 epoch into a keeper epoch", () => {
    expect(night1Of("arbitrumSepolia", "A", A.vault, 0n, null)).toEqual({ night1: true, stateOk: false });
    const other = { ...opsState("A"), epoch: "1" };
    expect(night1Of("arbitrumSepolia", "A", A.vault, 0n, other)).toEqual({ night1: true, stateOk: false });
    expect(night1Of("arbitrumSepolia", "A", A.vault, 0n, opsState("A"))).toEqual({ night1: true, stateOk: true });
    // epoch 1 is the keeper's own
    expect(night1Of("arbitrumSepolia", "A", A.vault, 1n, opsState("A"))).toEqual({ night1: false, stateOk: true });
  });
  it("a live run refuses BELLWETHER_STATE_DIR and a missing/mismatched night-1 file", () => {
    expect(() => assertLiveNight1("arbitrumSepolia", {}, (c) => opsState(c))).not.toThrow();
    expect(() => assertLiveNight1("arbitrumSepolia", { BELLWETHER_STATE_DIR: "/tmp/x" }, (c) => opsState(c))).toThrow(/BELLWETHER_STATE_DIR/);
    expect(() => assertLiveNight1("arbitrumSepolia", {}, (c) => (c === "B" ? null : opsState(c)))).toThrow(/missing/);
    expect(() => assertLiveNight1("arbitrumSepolia", {}, (c) => ({ ...opsState(c), epoch: "1" }))).toThrow(/names/);
  });
});

describe("F2: keeper spend limits", () => {
  it("a real network needs an explicit --class allowlist; a fork does not", () => {
    expect(() => assertLiveScope(false, undefined)).toThrow(/--class/);
    expect(() => assertLiveScope(false, [])).toThrow(/--class/);
    expect(() => assertLiveScope(false, ["A"])).not.toThrow();
    expect(() => assertLiveScope(true, undefined)).not.toThrow();
  });
  it("a top-up may take only min(per-epoch left, global left), never below zero", () => {
    const E = 10n ** 15n;
    expect(spendLeft(5n * E, 0n, 10n * E, 0n)).toBe(5n * E);
    expect(spendLeft(5n * E, 0n, 10n * E, 9n * E)).toBe(1n * E); // the global budget binds across epochs
    expect(spendLeft(5n * E, 6n * E, 10n * E, 0n)).toBe(0n);
    expect(spendLeft(5n * E, 0n, 10n * E, 12n * E)).toBe(0n);
  });
});
