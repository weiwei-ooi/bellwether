// Final audit (docs/security/final-audit.md): a seller's own equivocation proof turns a k/k liable court epoch into
// a 1/1 fail-safe. The guard re-weights each fail-safe epoch as k liable cases so that cannot lower the rate it sees.
import { describe, expect, it } from "vitest";
import { checkHarmRate, guardRate, type SellerProfile } from "../src/guard.js";

const profile = (harm: string, cases: number, fs: number): SellerProfile =>
  ({ name: "s.bellwether.eth", harmRate: Number(harm), ci95: null, cases, failsafeEpochs: fs, payee: null, raw: { harmRate: harm, cases: String(cases), failsafeEpochs: String(fs) } }) as unknown as SellerProfile;

describe("final audit: fail-safe epochs weigh as k liable cases in the guard", () => {
  it("20 clean cases + 5/5 liable epoch (0.20) refused at max 0.20 is not rescued by an equivocation proof (1/1 -> 0.05)", () => {
    // Court path: 5 liable of 25 = 0.20. Equivocation path: 1 liable of 21 = 0.05 published.
    expect(guardRate(0.05, 20, 1, 5)).toBeGreaterThanOrEqual(0.2);
    expect(() => checkHarmRate(profile("0.05", 20, 1), { maxHarmRate: 0.15 })).toThrow(/counted as 5 not-as-promised cases/);
  });
  it("no fail-safe epochs: the published rate is used unchanged", () => {
    expect(guardRate(0.05, 20, 0)).toBe(0.05);
    expect(() => checkHarmRate(profile("0.05", 20, 0), { maxHarmRate: 0.15 })).not.toThrow();
  });
  it("failsafeWeight 1 restores the old 1/1 reading", () => {
    expect(() => checkHarmRate(profile("0.05", 20, 1), { maxHarmRate: 0.15, failsafeWeight: 1 })).not.toThrow();
  });
});
