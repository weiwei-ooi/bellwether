// Audit round 2 (docs/security/final-audit.md, "Round 2"): ops fixes for class D. Each test fails on the pre-round-2
// source (95ae3b3).
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { closeEmptyEpochPrecheck, closeEmptyEpochResult, planHardening, type HardenState } from "../../ops/lib/harden.js";
import { planAppealDefence, type AppealState } from "../../ops/lib/appeal.js";
import { genuineFromStatus, isCaseFileName, lookalikeCaseFiles, lookalikeNotice, skeleton } from "../../ops/lib/lookalike.js";

describe("round 2: harden --close-empty-epoch cannot silently close an epoch that has sales", () => {
  const D = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as const;
  const V = (n: string, i: number, feePool = 0n) => ({ name: n, address: `0x${String(i).repeat(40)}` as `0x${string}`, feePool, courtPending: 0n, owner: D });
  const base: HardenState = {
    subOwner: D,
    deployer: D,
    pendingRequest: false,
    consumers: [V("smoke", 1).address, V("A", 2).address, V("B", 3).address],
    vaults: [V("smoke", 1, 810_000_000_000_000n), V("A", 2), V("B", 3, 1_620_000_000_000_000n)],
    classVault: "A",
    current: { epoch: 2n, sales: 0n, status: 1, openedAt: 1000n, epochDuration: 3600n, now: 50_000n },
  };
  it("sends the close before the VRF and fee transactions (no 5-tx window for a sale to land)", () => {
    const p = planHardening(base, { closeEmptyEpoch: true });
    expect(p.actions[0]).toMatchObject({ do: "closeEmptyEpoch", epoch: 2n });
  });
  it("re-checks the epoch, its status and its sales right before sending", () => {
    expect(closeEmptyEpochPrecheck(2n, { currentEpoch: 2n, sales: 0n, status: 1 })).toBeNull();
    expect(closeEmptyEpochPrecheck(2n, { currentEpoch: 2n, sales: 1n, status: 1 })).toMatch(/1 sale/);
    expect(closeEmptyEpochPrecheck(2n, { currentEpoch: 3n, sales: 0n, status: 1 })).toMatch(/now 3/);
    expect(closeEmptyEpochPrecheck(2n, { currentEpoch: 2n, sales: 0n, status: 2 })).toMatch(/no longer Open/);
  });
  it("fails loudly when the closed epoch is not Settled and empty (a sale raced the close)", () => {
    expect(closeEmptyEpochResult(2n, { status: 5, sales: 0n })).toBeNull();
    expect(closeEmptyEpochResult(2n, { status: 2, sales: 1n })).toMatch(/closed WITH 1 sale/);
  });
});

describe("round 2: look-alike Case files with Unicode or punctuation tricks are found", () => {
  const D = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as const;
  const X = "0x000000000000000000000000000000000000dEaD" as const;
  const t = (c: string) => `0x${c.repeat(64)}` as Hex;
  const cf = (name: string, extra: Record<string, string> = {}) => JSON.stringify({ name, description: "x", fileURI: "/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/case.json", ...extra });
  const tricks = ["Cаse file: sale 11 of 65", "Case​file: sale 11 of 65", "Case-file: sale 11 of 65", "Case_file: sale 11 of 65", "Case fіle: sale 11 of 65", "ＣＡＳＥ ＦＩＬＥ", "C a s e  F i l e", "Cas3 fi1e"];
  it.each(tricks)("flags %j", (name) => {
    expect(isCaseFileName(name)).toBe(true);
    const f = lookalikeCaseFiles([{ disputeId: "235", party: X, evidence: cf(name), txHash: t("a") }], D);
    expect(f).toHaveLength(1);
  });
  it("does not flag an ordinary comment", () => {
    expect(isCaseFileName("Buyer comment")).toBe(false);
    expect(skeleton("Cаse file")).toBe(skeleton("case file"));
  });
  it("flags a non-owner item that quotes the genuine Case file's response hash, whatever its name", () => {
    const rh = `0x${"ab".repeat(32)}`;
    const f = lookalikeCaseFiles(
      [
        { disputeId: "240", party: D, evidence: cf("Case file: sale 1 of 65", { description: `response ${rh}` }), txHash: t("b") },
        { disputeId: "240", party: X, evidence: JSON.stringify({ name: "Seller's answer", description: `the answer ${rh} said...` }), txHash: t("c") },
      ],
      D,
    );
    expect(f.map((x) => x.txHash)).toEqual([t("c")]);
    expect(f[0].genuine).toBe(t("b"));
  });
});

describe("round 2: the operator's own notice is never the genuine Case file, and answered look-alikes are not re-noticed", () => {
  const D = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as const;
  const X = "0x000000000000000000000000000000000000dEaD" as const;
  const t = (c: string) => `0x${c.repeat(64)}` as Hex;
  const cf = (name: string) => JSON.stringify({ name, description: "x", fileURI: "/ipfs/Qm" });
  it("second run: the notice is skipped as genuine, the real Case file is named, the forgery is already answered", () => {
    const forgery = { disputeId: "240", party: X, evidence: cf("Case file: sale 1 of 65"), txHash: t("1") };
    const first = lookalikeCaseFiles([forgery], D);
    expect(first[0]).toMatchObject({ genuine: null, answered: false });
    const notice = { disputeId: "240", party: D, evidence: lookalikeNotice(first[0], D), txHash: t("3") };
    const real = { disputeId: "240", party: D, evidence: cf("Case file: sale 1 of 65"), txHash: t("4") };
    const second = lookalikeCaseFiles([forgery, notice, real], D);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ txHash: t("1"), genuine: t("4"), answered: true });
  });
  it("prefers the keeper's recorded evidenceTx (keeper-status, URL or hash)", () => {
    const g = genuineFromStatus({ vaults: [{ epochs: [{ disputes: [{ disputeId: "240", evidenceTx: `https://sepolia.arbiscan.io/tx/${t("9")}` }] }] }] });
    expect(g.get("240")).toBe(t("9"));
    const f = lookalikeCaseFiles([{ disputeId: "240", party: X, evidence: cf("Case file: sale 1 of 65"), txHash: t("1") }], D, { genuine: g });
    expect(f[0].genuine).toBe(t("9"));
  });
});

describe("round 2: Kleros appeal override is defended (ops/lib/appeal.ts, used by followDispute and the escrow keeper)", () => {
  const st = (o: Partial<AppealState> = {}): AppealState => ({
    disputeId: 240n, period: 3, coreRuled: false, ruling: 2n, tied: false, overridden: false, funded: [], appealCost: 1_890_000_000_000_000n,
    winnerMultiplier: 10_000n, appealEnd: 11_700n, rounds: 1n, now: 10_000n, ...o,
  });
  it("funds the jurors' ruling (appealCost x 2) when only the losing choice is fully funded", () => {
    expect(planAppealDefence(st({ funded: [1n] })).fund).toMatchObject({ choice: 2n, value: 3_780_000_000_000_000n });
    expect(planAppealDefence(st({ ruling: 1n, funded: [2n] })).fund).toMatchObject({ choice: 1n });
  });
  it("does nothing when nobody funded, only the ruling's side, or both sides", () => {
    for (const funded of [[], [2n], [1n, 2n]]) expect(planAppealDefence(st({ funded })).fund).toBeUndefined();
  });
  it("alerts instead of funding over the cap, after the period, or on a tied ruling", () => {
    expect(planAppealDefence(st({ funded: [1n] }), 1n).alert).toMatch(/over the cap/);
    expect(planAppealDefence(st({ funded: [1n], now: 11_700n })).alert).toMatch(/period is over/);
    expect(planAppealDefence(st({ funded: [1n], ruling: 0n, tied: true })).alert).toMatch(/tied/);
  });
  it("marks an executed override as contamination", () => {
    expect(planAppealDefence(st({ period: 4, overridden: true, ruling: 1n }))).toMatchObject({ contaminated: true });
  });
});
