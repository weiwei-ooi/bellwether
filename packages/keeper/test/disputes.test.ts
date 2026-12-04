// Night-2 review: the keeper recovers filed disputes it failed to record (N2-M2), and planted labels of cases
// still in court stay out of committed files (N2-M5).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { needsDisputeSync, redactUnruled, ruledIds, unrecordedDisputes, unruledLabels } from "../src/disputes.js";
import { plantedLabel } from "../src/status.js";

const buyer = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address;
const nonce = (i: number) => `0x${(i + 1).toString(16).padStart(64, "0")}` as Hex;
const sales = Array.from({ length: 10 }, (_, i) => ({ buyer: buyer(i), nonce: nonce(i) }));
const FILE = `0x${"f".repeat(64)}` as Hex;
const SPARE = `0x${"e".repeat(64)}` as Hex;
// 5 primaries filed (disputes 240-244), 2 spares drawn, spare slot 5 filed later by replaceRefused (245)
const slots = [3, 7, 1, 9, 0, 4, 6].map((saleIndex, i) => ({ saleIndex, filed: i < 6, disputeId: BigInt(240 + i) }));

describe("N2-M2: filed disputes are recovered from the vault", () => {
  it("a keeper record left empty by a failure after fileDisputes is rebuilt from slotsOf", () => {
    expect(needsDisputeSync(slots, [])).toBe(true);
    const got = unrecordedDisputes(slots, 5, sales, [], (slot) => (slot < 5 ? FILE : SPARE), (_b, _n, i) => `q${i}`);
    expect(got.map((d) => d.disputeId)).toEqual(["240", "241", "242", "243", "244", "245"]);
    expect(got[0]).toEqual({ slot: 0, primary: true, saleIndex: 3, disputeId: "240", fileTx: FILE, buyer: buyer(3), nonce: nonce(3), questionId: "q3" });
    expect(got[5]).toMatchObject({ slot: 5, primary: false, fileTx: SPARE });
    // no planted label is part of the record
    expect(got.every((d) => !("mode" in d))).toBe(true);
  });
  it("only the missing slots are added (a spare filed after a failed replaceRefused)", () => {
    const known = [0, 1, 2, 3, 4].map((slot) => ({ slot }));
    expect(needsDisputeSync(slots, known)).toBe(true);
    expect(unrecordedDisputes(slots, 5, sales, known, () => SPARE).map((d) => d.slot)).toEqual([5]);
    const all = [...known, { slot: 5 }];
    expect(needsDisputeSync(slots, all)).toBe(false);
    expect(unrecordedDisputes(slots, 5, sales, all, () => SPARE)).toEqual([]);
  });
});

describe("N2-M5: no planted label of an unruled case in committed files", () => {
  it("finds labels of unruled disputes, in keeper state, keeper status and ops state shapes", () => {
    const keeperState = { epochs: { "A:2": { disputes: [{ disputeId: "240", mode: "cheat", ruling: 1 }, { disputeId: "241", mode: "honest" }] } } };
    const keeperStatus = { vaults: [{ epochs: [{ disputes: [{ disputeId: "242", mode: "cheat", ruling: null, rulingLabel: "pending" }] }] }] };
    const opsState = { filed: [{ disputeId: "243", cheat: true }, { disputeId: "244", cheat: false, ruling: 2 }] };
    expect(unruledLabels(keeperState)).toEqual(["$.epochs.A:2.disputes[1] (dispute 241)"]);
    expect(unruledLabels(keeperStatus)).toEqual(["$.vaults[0].epochs[0].disputes[0] (dispute 242)"]);
    expect(unruledLabels(opsState)).toEqual(["$.filed[0] (dispute 243)"]);
    // a ruling recorded in another file (the status reads it from the chain) clears the label
    expect(unruledLabels(keeperState, ruledIds({ disputes: [{ disputeId: "241", ruling: 2 }] }))).toEqual([]);
  });
  it("class D: a cheat kind (misattribution | falseClaim) is a label too", () => {
    const status = { vaults: [{ epochs: [{ disputes: [{ disputeId: "250", cheatKind: "falseClaim", ruling: null, rulingLabel: "pending" }, { disputeId: "251", mode: "cheat", cheatKind: "misattribution", ruling: 1, rulingLabel: "not as promised (refund)" }] }] }] };
    expect(unruledLabels(status)).toEqual(["$.vaults[0].epochs[0].disputes[0] (dispute 250)"]);
    const ds: { disputeId: string; mode?: string; cheatKind?: string; ruling?: number }[] = [{ disputeId: "1", cheatKind: "falseClaim" }, { disputeId: "2", mode: "cheat", cheatKind: "falseClaim", ruling: 1 }];
    expect(redactUnruled(ds)).toBe(1);
    expect(ds).toEqual([{ disputeId: "1" }, { disputeId: "2", mode: "cheat", cheatKind: "falseClaim", ruling: 1 }]);
  });
  it("keeper status publishes mode and cheat kind only once a case is ruled, and never reads them before", () => {
    let reads = 0;
    const src = () => (reads++, { mode: "cheat", cheatKind: "falseClaim" });
    expect(plantedLabel(null, src)).toEqual({});
    expect(reads).toBe(0);
    expect(JSON.stringify({ disputeId: "9", ...plantedLabel(null, src), ruling: null })).toBe('{"disputeId":"9","ruling":null}');
    expect(plantedLabel(1, src)).toEqual({ mode: "cheat", cheatKind: "falseClaim" });
    expect(plantedLabel(0, src)).toEqual({ mode: "cheat", cheatKind: "falseClaim" });
    expect(plantedLabel(2, () => ({ mode: "honest", cheatKind: "falseClaim" }))).toEqual({ mode: "honest" }); // a kind only on a cheat
    expect(plantedLabel(2, () => ({ mode: undefined }))).toEqual({});
  });
  it("redactUnruled drops only the labels of unruled disputes", () => {
    const ds = [{ disputeId: "1", mode: "cheat", ruling: 1 }, { disputeId: "2", mode: "honest" }, { disputeId: "3" }];
    expect(redactUnruled(ds)).toBe(1);
    expect(ds).toEqual([{ disputeId: "1", mode: "cheat", ruling: 1 }, { disputeId: "2" }, { disputeId: "3" }]);
  });
  it("the committed keeper and ops state files hold no label of an unruled case now", () => {
    const root = join(__dirname, "..", "..", "..");
    const files = ["packages/keeper/data/keeper-state-arbitrumSepolia.json", "packages/keeper/data/keeper-status.json", "packages/ops/state/arbitrumSepolia-A.json", "packages/ops/state/arbitrumSepolia-B.json", "packages/ops/state/arbitrumSepolia-smoke.json"].map((f) => JSON.parse(readFileSync(join(root, f), "utf8")) as unknown);
    const ruled = new Set<string>();
    for (const f of files) ruledIds(f, ruled);
    expect(files.flatMap((f) => unruledLabels(f, ruled))).toEqual([]);
  });
});
