// Regression tests for the overnight round-2 fixes (copy and small logic changes found by the novice/judge review).
import { describe, expect, it } from "vitest";
import { BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, parseAbi } from "viem";
import { pendingText } from "../src/components/Home";
import { PLANTED_TOTALS, plantedNote } from "../src/components/EpochView";
import { themeColorFor } from "../src/components/ThemeToggle";
import { poolGapNote } from "../src/components/Uniswap";
import { isRevertError, isZeroDataError, pendingOriginStep, salesDetail } from "../src/lib/chain";
import { harmRate } from "../src/lib/stats";

describe("home: what is still pending (issue 25)", () => {
  it("says nothing is pending when every epoch with sales is final, and counts empty open epochs", () => {
    const t = pendingText([
      { phase: "refunded", sales: 65 },
      { phase: "clean", sales: 60 },
      { phase: "open", sales: 0 },
      { phase: "open", sales: 0 },
      { phase: "open", sales: 0 },
    ]);
    expect(t).toBe(
      "Nothing is pending on the Kleros vaults right now: every epoch with sales has its final result, and every refund owed has been paid. 3 epochs are open with no sales yet.",
    );
  });
  it("lists open, waiting, in-court and paying epochs", () => {
    const t = pendingText([
      { phase: "open", sales: 12 },
      { phase: "holdback", sales: 5 },
      { phase: "in-court", sales: 65 },
      { phase: "claimed", sales: 3 },
      { phase: "distributing", sales: 65 },
      { phase: "open", sales: 0 },
    ]);
    expect(t).toBe(
      "Still pending on the Kleros vaults: 1 epoch still taking sales · 1 epoch closed, waiting for a complaint, the audit draw or the seller's payout · 2 epochs in court or on the way there · 1 epoch with refunds being paid. 1 epoch is open with no sales yet.",
    );
  });
});

describe("epoch page: our answer key next to the court's estimate (issue 0)", () => {
  it("holds the real planted counts of the ruled Kleros epochs", () => {
    expect(PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:1"]).toEqual({ cheats: 31, sales: 65 });
    expect(PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:0"]).toEqual({ cheats: 60, sales: 150 });
    // Sage's two epochs: 91 of 215 (42%), the figure the seller note quotes.
    const a0 = PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:0"];
    const a1 = PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:1"];
    expect(a0.cheats + a1.cheats).toBe(91);
    expect(a0.sales + a1.sales).toBe(215);
  });
  it("class C: 31 of 65 (48%) lies inside the 4-of-5 interval 0.37-0.97", () => {
    const n = plantedNote({ cheats: 31, sales: 65 }, harmRate(4, 5), 65)!;
    expect(n).toContain("31 of 65 sales in this epoch (48%) were set to cheat.");
    expect(n).toContain("That is inside the shaded range.");
    expect(n).toContain("5-case estimate");
  });
  it("says so when the true share is outside the interval", () => {
    expect(plantedNote({ cheats: 1, sales: 100 }, harmRate(5, 5), 100)).toContain("That is outside the shaded range.");
  });
  it("shows nothing for an unknown epoch or when the sale count does not match the chain", () => {
    expect(plantedNote(undefined, harmRate(1, 5), 10)).toBeNull();
    expect(plantedNote({ cheats: 31, sales: 65 }, harmRate(4, 5), 66)).toBeNull();
  });
});

describe("timeline: the claim/audit step of an epoch with no claim yet (issue 20)", () => {
  it("fast-forward: the audit comes after the random draw, which only comes after the holdback", () => {
    const o = pendingOriginStep("ffwd", 10_000, false);
    expect(o).toEqual({ label: "Audit", detail: "every fast-forward epoch is audited, once the holdback ends and the random draw arrives", vrfFirst: true });
    expect(o.detail).not.toMatch(/until its holdback ends/);
  });
  it("a vault that audits every epoch: a claim is possible during the holdback, the audit after it", () => {
    expect(pendingOriginStep("kleros", 10_000, false).detail).toBe(
      "once the epoch closes, a buyer can claim until the holdback ends; if nobody does, the epoch is audited after the holdback",
    );
    expect(pendingOriginStep("kleros", 10_000, true).detail).toBe("a buyer can claim until the holdback ends; if nobody does, the epoch is audited after the holdback");
  });
  it("a lottery vault and a claim-only vault", () => {
    expect(pendingOriginStep("kleros", 500, true).detail).toMatch(/a random lottery after the holdback decides whether it is audited$/);
    expect(pendingOriginStep("kleros", 0, false)).toEqual({ label: "Claim", detail: "possible once the epoch closes, until its holdback ends", vrfFirst: false });
  });
  it("an epoch with no sales does not claim a script paid it", () => {
    expect(salesDetail(0, "ffwd", null, 1)).toBe("0 sales paid into the vault");
    expect(salesDetail(0, "kleros", "B", 1)).toBe("0 sales paid into the vault");
    expect(salesDetail(3, "ffwd", null, 0)).toMatch(/by a Bellwether test script/);
  });
});

describe("epoch link to a contract that is not a vault (issue 32)", () => {
  const abi = parseAbi(["function sellerName() view returns (string)"]);
  it("a revert from another contract counts as 'not a vault', not as a read failure", () => {
    const revert = new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi, functionName: "sellerName" }) as unknown as BaseError, {
      abi,
      functionName: "sellerName",
      args: [],
      contractAddress: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    });
    expect(isRevertError(revert)).toBe(true);
    expect(isZeroDataError(revert)).toBe(false);
  });
  it("a network error is still a read failure (Retry stays)", () => {
    expect(isRevertError(new BaseError("HTTP request failed"))).toBe(false);
    expect(isRevertError(new Error("rate limited"))).toBe(false);
  });
});

describe("Uniswap pool card: why the pool sits away from Chainlink (issue 29)", () => {
  it("is silent when the gap is under 1% or a price is missing", () => {
    expect(poolGapNote(1600, 1597)).toBeNull();
    expect(poolGapNote(null, 1500)).toBeNull();
    expect(poolGapNote(1600, null)).toBeNull();
  });
  it("explains a gap, and warns only when the buyer kit's 5% guard would refuse a new order", () => {
    const small = poolGapNote(1605.95, 1523.13)!; // pool 5.4% above: about 5.2% less ETH
    expect(small).toMatch(/^Nobody arbitrages this test pool/);
    expect(small).toContain("would not convert a new refund");
    const mild = poolGapNote(1560, 1523.13)!; // 2.4% above: under the guard
    expect(mild).not.toContain("would not convert");
    // Pool below Chainlink: the buyer gets more ETH, never refused.
    expect(poolGapNote(1400, 1523.13)).not.toContain("would not convert");
  });
});

describe("theme toggle keeps the phone toolbar colour in step (issue 53)", () => {
  it("a hand-picked mode sets every meta to that mode; system follows each meta's own media query", () => {
    expect(themeColorFor("dark", "(prefers-color-scheme: light)")).toBe("#141412");
    expect(themeColorFor("light", "(prefers-color-scheme: dark)")).toBe("#f7f6f2");
    expect(themeColorFor("system", "(prefers-color-scheme: dark)")).toBe("#141412");
    expect(themeColorFor("system", "(prefers-color-scheme: light)")).toBe("#f7f6f2");
    expect(themeColorFor("system", null)).toBe("#f7f6f2");
  });
});
