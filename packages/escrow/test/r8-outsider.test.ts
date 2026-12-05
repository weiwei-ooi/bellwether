// Round 8 (#5): an outsider's direct authorize into escrow epoch 1, after the run's epoch 0 closed, must not fail the
// report or stop the run's keeper.
import { describe, expect, it } from "vitest";
import { coverageChecks, outsiderEpochNote } from "../src/liveChecks.js";
import { onlyEpoch } from "../src/keeper.js";

describe("r8: outsider-only later epoch in the escrow report", () => {
  it("a later epoch whose every sale lacks a store record is a note, not a failure", () => {
    expect(outsiderEpochNote("1", 1, [0])).toMatch(/epoch 1: 1 sale\(s\) paid straight to the operator .*not affected/);
  });
  it("epoch 0, an empty epoch, or a mixed epoch is never excused", () => {
    expect(outsiderEpochNote("0", 2, [0, 1])).toBeNull();
    expect(outsiderEpochNote("1", 0, [])).toBeNull();
    expect(outsiderEpochNote("1", 3, [2])).toBeNull();
    expect(coverageChecks("1", 3, [2])[0]).toMatch(/CONTAMINATED/);
  });
});

describe("r8: keeper --only-epoch", () => {
  it("drives only the named epoch", () => {
    const f = onlyEpoch("0")!;
    expect(f(0n)).toBe(true);
    expect(f(1n)).toBe(false);
    expect(onlyEpoch(undefined)).toBeUndefined();
  });
  it("refuses a value that is not an epoch number (a missing value would be the next flag)", () => {
    expect(() => onlyEpoch("--interval")).toThrow(/epoch number/);
  });
});
