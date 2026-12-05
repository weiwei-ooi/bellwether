import { describe, expect, it } from "vitest";
import { epochRowOutcome, scriptFiledClaim, showAsAgent } from "@/components/SellerView";

const VAULT_A = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";

describe("watchdog page: agent or seller (sweep #6)", () => {
  it("a known agent shows as an agent while ENS loads or fails", () => {
    expect(showAsAgent("loading", false, true)).toBe(true);
    expect(showAsAgent("error", false, true)).toBe(true);
  });
  it("a seller never shows as an agent while loading", () => {
    expect(showAsAgent("loading", false, false)).toBe(false);
    expect(showAsAgent("error", false, false)).toBe(false);
  });
  it("once read, the live record decides", () => {
    expect(showAsAgent("ok", false, true)).toBe(false);
    expect(showAsAgent("ok", true, false)).toBe(true);
  });
});

describe("script-filed claim label (sweep #5, #17)", () => {
  it("labels only vault A epoch 0, any address case", () => {
    expect(scriptFiledClaim(VAULT_A, 0)).toBe(true);
    expect(scriptFiledClaim(VAULT_A.toLowerCase(), 0)).toBe(true);
    expect(scriptFiledClaim(VAULT_A, 1)).toBe(false);
    expect(scriptFiledClaim(VAULT_A, 2)).toBe(false);
    expect(scriptFiledClaim("0x0000000000000000000000000000000000000001", 0)).toBe(false);
  });
});

describe("seller epoch rows (sweep #48)", () => {
  const base = { claimant: "0x1", sampledAt: 5 } as const;
  it("uses the home page wording for a ruled epoch", () => {
    expect(epochRowOutcome({ ...base, status: "Settled", decided: 5, liable: 4 })).toBe("4 of 5 judged not as promised");
  });
  it("a lapsed epoch is not a harm datapoint", () => {
    expect(epochRowOutcome({ status: "Ruled", decided: 1, liable: 1, claimant: null, sampledAt: 0 })).toBe("lapsed (not a harm datapoint)");
  });
  it("an unruled epoch shows its status", () => {
    expect(epochRowOutcome({ ...base, status: "InCourt", decided: 0, liable: 0 })).toBe("In court");
  });
  it("an epoch closed with 0 sales reads Empty, like its epoch page badge, not Settled", () => {
    expect(epochRowOutcome({ status: "Settled", decided: 0, liable: 0, claimant: null, sampledAt: 0, sales: 0 })).toBe("Empty");
    expect(epochRowOutcome({ status: "Settled", decided: 0, liable: 0, claimant: null, sampledAt: 0, sales: 3 })).toBe("Settled");
  });
});
