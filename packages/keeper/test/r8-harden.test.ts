// Round 8: harden.ts with an outsider's sale in vault A's stale epoch (#3), and smoke/B armed before harden (#4).
import { describe, expect, it } from "vitest";
import { closeEmptyEpochPrecheck, closeEmptyEpochResult, notRetired, planHardening, type HardenState } from "../../ops/lib/harden.js";

const D = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as const;
const V = (n: string, i: number, feePool = 0n, courtPending = 0n) => ({ name: n, address: `0x${String(i).repeat(40)}` as `0x${string}`, feePool, courtPending, owner: D });
const base: HardenState = {
  subOwner: D,
  deployer: D,
  pendingRequest: false,
  consumers: [V("smoke", 1).address, V("A", 2).address, V("B", 3).address, V("ffwd", 4).address],
  vaults: [V("smoke", 1, 810_000_000_000_000n), V("A", 2), V("B", 3, 1_620_000_000_000_000n), V("ffwd", 4, 3_000_000_000n)],
  classVault: "A",
  current: { epoch: 2n, sales: 0n, status: 1, openedAt: 1000n, epochDuration: 3600n, now: 50_000n },
};
const withSales = { ...base, current: { ...base.current, sales: 1n } };

describe("r8 #3: an outsider sale in A's stale epoch blocks class D instead of passing silently", () => {
  it("an empty stale epoch is still closed, with no block", () => {
    const p = planHardening(base, { closeEmptyEpoch: true });
    expect(p.blocked).toBeUndefined();
    expect(p.actions[0]).toMatchObject({ do: "closeEmptyEpoch", epoch: 2n, sales: 0n });
  });
  it("with a sale and no override: VRF and fee actions still planned, the close is not, and the plan is blocked", () => {
    const p = planHardening(withSales, { closeEmptyEpoch: true });
    expect(p.refuse).toBeUndefined();
    expect(p.actions.some((a) => a.do === "closeEmptyEpoch")).toBe(false);
    expect(p.actions.map((a) => a.do)).toContain("removeConsumer");
    expect(p.blocked).toMatch(/already has 1 sale\(s\) before class D: NOT closing it/);
    expect(p.notes).toContain(p.blocked);
  });
  it("--close-stale-with-sales closes a stale epoch with its outsider sales in it", () => {
    const p = planHardening(withSales, { closeEmptyEpoch: true, closeStaleWithSales: true });
    expect(p.blocked).toBeUndefined();
    expect(p.actions[0]).toMatchObject({ do: "closeEmptyEpoch", epoch: 2n, sales: 1n });
  });
  it("--close-stale-with-sales never closes an epoch that is not stale yet", () => {
    const p = planHardening({ ...withSales, current: { ...withSales.current, now: 2000n } }, { closeEmptyEpoch: true, closeStaleWithSales: true });
    expect(p.actions.some((a) => a.do === "closeEmptyEpoch")).toBe(false);
    expect(p.blocked).toBeDefined();
  });
  it("the dry run without --close-empty-epoch warns about the sale", () => {
    expect(planHardening(withSales).notes.join("\n")).toMatch(/do not run class D on epoch 2/);
  });
  it("the pre-check refuses when the sale count moved from what the plan saw", () => {
    expect(closeEmptyEpochPrecheck(2n, { currentEpoch: 2n, sales: 1n, status: 1 }, 1n)).toBeNull();
    expect(closeEmptyEpochPrecheck(2n, { currentEpoch: 2n, sales: 2n, status: 1 }, 1n)).toMatch(/not the 1 the plan saw/);
    expect(closeEmptyEpochPrecheck(2n, { currentEpoch: 2n, sales: 1n, status: 1 })).toMatch(/1 sale/);
  });
  it("the after-check expects Closed with exactly the planned outsider sales", () => {
    expect(closeEmptyEpochResult(2n, { status: 2, sales: 1n }, 1n)).toBeNull();
    expect(closeEmptyEpochResult(2n, { status: 2, sales: 2n }, 1n)).toMatch(/do NOT start class D/);
    expect(closeEmptyEpochResult(2n, { status: 2, sales: 1n })).toMatch(/closed WITH 1 sale/);
  });
});

describe("r8 #4: a vault with courtPending after harden is reported as not retired", () => {
  it("lists smoke or B with courtPending > 0, never the class vault or ffwd", () => {
    expect(notRetired(base)).toEqual([]);
    const armed = { ...base, vaults: [V("smoke", 1), V("A", 2, 0n, 1n), V("B", 3, 1_620_000_000_000_000n, 1n), V("ffwd", 4, 0n, 2n)] };
    expect(notRetired(armed)).toEqual([{ name: "B", courtPending: 1n }]);
  });
  it("the planner still skips withdrawFees for an armed vault (it would revert)", () => {
    const armed = { ...base, vaults: [V("smoke", 1, 810_000_000_000_000n), V("A", 2), V("B", 3, 1_620_000_000_000_000n, 1n), V("ffwd", 4)] };
    const p = planHardening(armed);
    expect(p.actions.some((a) => a.do === "withdrawFees" && a.vault === "B")).toBe(false);
    expect(p.notes.join("\n")).toMatch(/B: feePool .* courtPending 1/);
  });
});
