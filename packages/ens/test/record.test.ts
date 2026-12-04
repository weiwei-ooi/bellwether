import { describe, expect, it } from "vitest";
import { bpsCeil, bpsFloor, computeRecord, harmRateBpsOf, formatUsdc, microToDecimal, toTextRecords, toWriterRecord, wilson, type VaultSnapshot } from "../src/record.js";
import liveA from "./fixtures/live-A.json" with { type: "json" };
import liveB from "./fixtures/live-B.json" with { type: "json" };
import { syntheticA, syntheticA2 } from "./fixtures/synthetic.js";

describe("wilson", () => {
  // Reference values: closed-form quadratic root (p - x/n)^2 = z^2 p(1-p)/n, z = 1.959964, computed independently.
  const cases: [number, number, number, number][] = [
    [2, 5, 0.117621, 0.769276],
    [0, 5, 0, 0.434482],
    [5, 5, 0.565518, 1],
    [2, 8, 0.071479, 0.590725],
    [0, 3, 0, 0.561497],
    [1, 1, 0.206549, 1],
    [3, 10, 0.107791, 0.603222],
    [40, 100, 0.309401, 0.497997],
  ];
  for (const [x, n, lo, hi] of cases)
    it(`${x}/${n}`, () => {
      const w = wilson(x, n);
      expect(w.lo).toBeCloseTo(lo, 6);
      expect(w.hi).toBeCloseTo(hi, 6);
    });
  it("n = 0 is [0, 1]", () => expect(wilson(0, 0)).toEqual({ lo: 0, hi: 1 }));
  it("rejects bad counts", () => {
    expect(() => wilson(3, 2)).toThrow();
    expect(() => wilson(-1, 2)).toThrow();
    expect(() => wilson(0.5, 2)).toThrow();
  });
});

describe("formatUsdc", () => {
  it("keeps 2 decimals minimum and never rounds", () => {
    expect(formatUsdc(1_800_000n)).toBe("1.80");
    expect(formatUsdc(0n)).toBe("0.00");
    expect(formatUsdc(8_000n)).toBe("0.008");
    expect(formatUsdc(1_200_001n)).toBe("1.200001");
    expect(formatUsdc(12_000_000n)).toBe("12.00");
  });
});

describe("computeRecord on the live reads (vaults A and B, InCourt)", () => {
  it("vault A: nothing ruled yet, last case = latest filed dispute, source = that filing tx", () => {
    const r = computeRecord([liveA as unknown as VaultSnapshot]);
    expect(r.harmRate).toBe("n/a");
    expect(r.ci95).toBe("0.00-1.00");
    expect([r.casesRuled, r.epochsRuled, r.salesCovered, r.refundedMicroUSDC]).toEqual([0, 0, 0, 0n]);
    const ids = (liveA as any).disputes.map((d: any) => Number(d.disputeId));
    expect(r.lastCaseId).toBe(BigInt(Math.max(...ids)));
    expect(r.lastCase).toBe(`https://v2-testnet.kleros.builders/#/cases/${Math.max(...ids)}/overview`);
    const lastFiled = (liveA as any).disputes.find((d: any) => Number(d.disputeId) === Math.max(...ids));
    expect(r.sourceTx).toBe(lastFiled.tx);
    expect(r.asOfBlock).toBe(BigInt(lastFiled.block));
    expect([r.harmRateBps, r.ciLowBps, r.ciHighBps]).toEqual([0, 0, 10000]);
    expect(r.vault).toBe("eip155:421614:0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179");
  });
  it("a vault with no filings falls back to its deploy tx", () => {
    const s = { ...(liveB as unknown as VaultSnapshot), disputes: [], deployBlock: "334768903" };
    const r = computeRecord([s]);
    expect(r.sourceTx).toBe((liveB as any).deployTx);
    expect(r.asOfBlock).toBe(334768903n);
    expect(r.lastCase).toBe("");
  });
  it("vault B: in court, nothing counted", () => {
    const r = computeRecord([liveB as unknown as VaultSnapshot]);
    expect(r.decided).toBe(0);
    expect(r.casesRuled).toBe(0);
    expect(r.vault).toBe("eip155:421614:0x505Dd72a254C5bD2d3375c558284b77B609b4734");
  });
});

describe("computeRecord on synthetic ruled epochs", () => {
  it("single vault: 2/5, refused case excluded, settled-without-court epoch excluded", () => {
    const r = computeRecord([syntheticA()]);
    expect(r.harmRate).toBe("0.40");
    expect(r.harmRateBps).toBe(4000);
    expect([r.ciLowBps, r.ciHighBps]).toEqual([1176, 7693]); // floor / ceil of 0.117621 / 0.769276
    expect(r.ci95).toBe("0.11-0.77"); // low rounded down, high up (review F8)
    expect(r.casesRuled).toBe(5); // epoch 0 decided: 227,228,230,231,235 (229 refused)
    expect(r.failsafeEpochs).toBe(0);
    expect(r.epochsRuled).toBe(1);
    expect(r.salesCovered).toBe(150);
    expect(r.refundedMicroUSDC).toBe(1_200_000n);
    expect(r.refundedUsdc).toBe("1.20");
    expect(r.lastCaseId).toBe(240n); // latest filed, still in court
    expect(r.sourceTx).toBe(`0x${(11).toString(16).padStart(64, "0")}`); // the Distributed tx
    expect(r.source).toMatch(/^https:\/\/sepolia\.arbiscan\.io\/tx\/0x0+b$/);
  });
  it("two vaults: lifetime sums, current vault = last, fail-safe epoch counted in the rate, not in cases", () => {
    const r = computeRecord([syntheticA(), syntheticA2()]);
    // liable 2 + 0 + 1 = 3, decided 5 + 3 + 1 = 9
    expect([r.liable, r.decided]).toEqual([3, 9]);
    expect(r.harmRate).toBe("0.34"); // 0.3333… rounded up
    expect(r.harmRateBps).toBe(3334);
    expect([r.ciLowBps, r.ciHighBps]).toEqual([1205, 6458]); // 0.120584 / 0.645798
    expect(r.ci95).toBe("0.12-0.65");
    expect(r.casesRuled).toBe(8); // 5 + 3; the expired epoch is a fail-safe, not a case
    expect(r.failsafeEpochs).toBe(1);
    expect(r.decided).toBe(r.casesRuled + r.failsafeEpochs);
    expect(r.epochsRuled).toBe(3);
    expect(r.salesCovered).toBe(150 + 30 + 12);
    expect(r.refundedUsdc).toBe("1.20");
    expect(r.lastCaseId).toBe(310n);
    expect(r.vaultAddress).toBe("0x00000000000000000000000000000000000000a2");
    expect(r.sourceTx).toBe(`0x${(105).toString(16).padStart(64, "0")}`); // the Expired/Finalized tx
  });
  it("Refund events must agree with paidOut", () => {
    const s = syntheticA();
    s.refunds.pop();
    expect(() => computeRecord([s])).toThrow(/Refund/);
  });
  it("writer struct", () => {
    const w = toWriterRecord(computeRecord([syntheticA()]), new Date("2026-12-05T12:00:00.999Z"));
    expect(w).toEqual({
      epochsRuled: 1n,
      casesRuled: 5n,
      salesCovered: 150n,
      refundedMicroUSDC: 1_200_000n,
      liable: 2n,
      decided: 5n,
      failsafeEpochs: 0n,
      ciLowBps: 1176,
      ciHighBps: 7693,
      vault: "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179",
      lastCaseId: 240n,
      sourceTx: `0x${(11).toString(16).padStart(64, "0")}`,
      updated: "2026-12-05T12:00:00Z",
    });
  });
  it("writer-mirror formatting (rate and CI high round up, CI low down: review F8)", () => {
    expect([bpsCeil(4000), bpsCeil(3333), bpsCeil(3301), bpsCeil(10000), bpsCeil(0), bpsCeil(1)]).toEqual(["0.40", "0.34", "0.34", "1.00", "0.00", "0.01"]);
    expect([bpsFloor(4000), bpsFloor(1176), bpsFloor(1199), bpsFloor(10000), bpsFloor(99)]).toEqual(["0.40", "0.11", "0.11", "1.00", "0.00"]);
    // a true rate just above a buyer's 0.20 limit never reads as 0.20
    expect(bpsCeil(harmRateBpsOf(2049, 10000))).toBe("0.21");
    expect(bpsCeil(harmRateBpsOf(2001, 10000))).toBe("0.21");
    expect(bpsCeil(harmRateBpsOf(1, 5))).toBe("0.20");
    expect([harmRateBpsOf(1, 3), harmRateBpsOf(2, 5), harmRateBpsOf(0, 0), harmRateBpsOf(7, 7)]).toEqual([3334, 4000, 0, 10000]);
    expect([microToDecimal(1_800_000n), microToDecimal(5_000n), microToDecimal(4_999n), microToDecimal(12_345_678n)]).toEqual([
      "1.80", "0.01", "0.00", "12.35",
    ]);
  });
  it("text records", () => {
    const t = toTextRecords(computeRecord([syntheticA()]), new Date("2026-12-05T12:00:00.123Z"));
    expect(t).toMatchObject({
      "eth.bellwether.harm-rate": "0.40",
      "eth.bellwether.harm-rate.ci95": "0.11-0.77",
      "eth.bellwether.cases": "5",
      "eth.bellwether.epochs": "1",
      "eth.bellwether.refunded-usdc": "1.20",
      "eth.bellwether.sales": "150",
      "eth.bellwether.last-case": "https://v2-testnet.kleros.builders/#/cases/240/overview",
      "eth.bellwether.vault": "eip155:421614:0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179",
      "eth.bellwether.source": `https://sepolia.arbiscan.io/tx/0x${(11).toString(16).padStart(64, "0")}`,
      "eth.bellwether.updated": "2026-12-05T12:00:00Z",
      "eth.bellwether.failsafe-epochs": "0",
    });
  });
  it("fail-safe detection: an epoch finalized with every case refused (1/1, no ruling 1 or 2) is a fail-safe", () => {
    const s = syntheticA();
    s.epochs[1] = { ...s.epochs[1], status: 4, liable: 1, decided: 1 };
    s.disputes.push({ disputeId: "250", epoch: 1, slot: 0, ruled: true, ruling: 0, tx: s.disputes[0].tx, block: "1", logIndex: 0 });
    const r = computeRecord([s]);
    expect([r.casesRuled, r.failsafeEpochs, r.decided, r.epochsRuled]).toEqual([5, 1, 6, 2]);
  });
  it("late rulings in an expired epoch do not count as cases", () => {
    const s = syntheticA2();
    s.disputes[3] = { ...s.disputes[3], ruled: true, ruling: 2 };
    const r = computeRecord([s]);
    expect([r.casesRuled, r.failsafeEpochs]).toEqual([3, 1]);
  });
  it("text records before any ruling match the writer (0.00 / 0.00-1.00, empty last case)", () => {
    const s = { ...(liveB as unknown as VaultSnapshot), disputes: [] };
    const t = toTextRecords(computeRecord([s]), new Date(0));
    expect(t["eth.bellwether.harm-rate"]).toBe("0.00");
    expect(t["eth.bellwether.harm-rate.ci95"]).toBe("0.00-1.00");
    expect(t["eth.bellwether.last-case"]).toBe("");
  });
});

describe("N2-M1: an unclaimed epoch that lapsed at VRF_TIMEOUT is not a harm outcome", () => {
  const ZERO = "0x0000000000000000000000000000000000000000" as const;
  it("a direct sale left to expire with no claim and no sample adds nothing to the rate", () => {
    const s = syntheticA2();
    const base = computeRecord([syntheticA(), syntheticA2()]);
    // epoch 2: one direct sale, closed by anyone, expired at holdbackEnd + VRF_TIMEOUT, refunded 100%
    s.epochs[2] = { id: 2, status: 5, liable: 1, decided: 1, sales: 1, revenue: "20000", paidOut: "20000", claimant: ZERO, sampledAt: "0" };
    s.epochs.push({ id: 3, status: 1, liable: 0, decided: 0, sales: 0, revenue: "0", paidOut: "0" });
    s.refunds.push({ epoch: 2, index: 0, buyer: "0x00000000000000000000000000000000000000ee", amount: "20000", pushed: true, tx: `0x${"c1".repeat(32)}`, block: "334901000", logIndex: 0 });
    s.outcomes.push({ event: "Expired", epoch: 2, tx: `0x${"c0".repeat(32)}`, block: "334900990", logIndex: 0 }, { event: "Finalized", epoch: 2, tx: `0x${"c0".repeat(32)}`, block: "334900990", logIndex: 1 });
    const r = computeRecord([syntheticA(), s]);
    expect([r.liable, r.decided, r.failsafeEpochs, r.epochsRuled, r.casesRuled]).toEqual([base.liable, base.decided, base.failsafeEpochs, base.epochsRuled, base.casesRuled]);
    expect(r.lapsedEpochs).toBe(1);
    expect(r.harmRate).toBe(base.harmRate);
    // the refund itself is still counted
    expect(r.refundedMicroUSDC).toBe(base.refundedMicroUSDC + 20000n);
  });
  it("a claimed epoch that expires, and an equivocation, still count as fail-safes", () => {
    const claimed = syntheticA2();
    claimed.epochs[1] = { ...claimed.epochs[1], claimant: "0x00000000000000000000000000000000000000cc", sampledAt: "0" };
    expect(computeRecord([claimed]).failsafeEpochs).toBe(1);
    const eq = syntheticA2();
    eq.epochs[1] = { ...eq.epochs[1], claimant: ZERO, sampledAt: "0" };
    eq.outcomes = eq.outcomes.map((o) => (o.event === "Expired" ? { ...o, event: "Equivocation" as const } : o));
    expect(computeRecord([eq]).failsafeEpochs).toBe(1);
  });
});
