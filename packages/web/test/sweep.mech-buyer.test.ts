import { describe, expect, it } from "vitest";
import { BREAK_EVEN_MAX_K, breakEven } from "../src/lib/stats";
import { lookupError } from "../src/components/BuyerLookup";

const base = { k: 5, feeEth: 0.00081, ethUsd: 1600, pricePerSale: 0.02, targetPct: 5 };

describe("breakEven bounds (sweep #32)", () => {
  it("still computes the normal case", () => {
    expect(breakEven(base)?.sales).toBe(6480);
    expect(breakEven({ ...base, k: BREAK_EVEN_MAX_K })).not.toBeNull();
    expect(breakEven({ ...base, targetPct: 100 })).not.toBeNull();
  });
  it("rejects a fractional k and k above the vault's MAX_SAMPLE (32)", () => {
    expect(BREAK_EVEN_MAX_K).toBe(32);
    expect(breakEven({ ...base, k: 2.5 })).toBeNull();
    expect(breakEven({ ...base, k: 33 })).toBeNull();
    expect(breakEven({ ...base, k: 1e3 })).toBeNull();
  });
  it("rejects a target above 100%", () => {
    expect(breakEven({ ...base, targetPct: 100.5 })).toBeNull();
    expect(breakEven({ ...base, targetPct: 1000 })).toBeNull();
  });
  it("rejects inputs whose results would print Infinity or a huge number", () => {
    expect(breakEven({ ...base, feeEth: 1e308 })).toBeNull();
    expect(breakEven({ ...base, pricePerSale: 1e-300 })).toBeNull();
    expect(breakEven({ ...base, ethUsd: 1e20 })).toBeNull();
  });
});

describe("buyer lookup input errors (sweep #40)", () => {
  it("says which ENS names it does take (the listed buyer agents, r3 issue 11)", () => {
    expect(lookupError(" Sage.Bellwether.ETH ")).toMatch(/0x address, not that ENS name/);
    expect(lookupError("sage.bellwether.eth")).toMatch(/watchdog\.bellwether\.eth/);
    // With no listed agents it says plainly that names are not taken.
    expect(lookupError("sage.bellwether.eth", [])).toMatch(/not an ENS name/);
  });
  it("keeps the plain error for other input", () => {
    expect(lookupError("0x123")).toBe("That is not a buyer address: those are 0x followed by 40 characters (digits 0-9 and letters a-f).");
  });
});
