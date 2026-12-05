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
    expect(PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:3"]).toEqual({ cheats: 27, sales: 65 });
    // Sage's first two epochs: 91 of 215; with class D (epoch 3) 118 of 280 (42%), the figure the seller note quotes.
    const a0 = PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:0"];
    const a1 = PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:1"];
    const a3 = PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:3"];
    expect(a0.cheats + a1.cheats).toBe(91);
    expect(a0.sales + a1.sales).toBe(215);
    expect(a0.cheats + a1.cheats + a3.cheats).toBe(118);
    expect(a0.sales + a1.sales + a3.sales).toBe(280);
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
  it("warns only when the buyer kit's 5% guard would refuse a new order (the why is in the page paragraph, r3 issue 47)", () => {
    const small = poolGapNote(1605.95, 1523.13)!; // pool 5.4% above: about 5.2% less ETH
    expect(small).toMatch(/^At the current gap/);
    expect(small).toContain("would not convert a new refund");
    expect(small).not.toContain("Nobody arbitrages");
    expect(poolGapNote(1560, 1523.13)).toBeNull(); // 2.4% above: under the guard
    // Pool below Chainlink: the buyer gets more ETH, never refused.
    expect(poolGapNote(1400, 1523.13)).toBeNull();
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

// Round 5: the home hero shows the answer key next to its refund share (r2 #90 on the home page), and the watchdog's
// verdicts are checked against the answer key on the site, not only in the README.
import { answerKeyLine } from "../src/components/EpochView";
import { WATCHDOG_KEY_CHECK, watchdogKeyAgrees } from "../src/lib/watchdog";

describe("r5: home hero answer key line", () => {
  it("states the epoch's true cheat share next to the refund and why they differ", () => {
    const s = answerKeyLine(PLANTED_TOTALS["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:1"], 4, 5, 65)!;
    expect(s).toContain("31 of these 65 sales (48%) were set to cheat.");
    expect(s).toContain("The 80% refund follows what the court found in its 5 cases, not our answer key");
    expect(s).toContain("above or below the true share");
  });
  it("shows nothing for an unknown epoch, a sale-count mismatch or nothing decided", () => {
    expect(answerKeyLine(undefined, 4, 5, 65)).toBeNull();
    expect(answerKeyLine({ cheats: 31, sales: 65 }, 4, 5, 66)).toBeNull();
    expect(answerKeyLine({ cheats: 31, sales: 65 }, 0, 0, 65)).toBeNull();
    expect(answerKeyLine({ cheats: 0, sales: 0 }, 1, 1, 0)).toBeNull();
  });
  it("uses the singular for one case", () => {
    expect(answerKeyLine({ cheats: 1, sales: 3 }, 1, 1, 3)).toContain("in its 1 case,");
  });
});

describe("r5: watchdog verdicts checked against the answer key", () => {
  const A1 = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";
  const v = (s: string) => ({ verdict: s }) as never;
  const note = (vault: string, epoch: number, verdicts: string[]) => ({ vault, epoch, purchases: verdicts.map(v) });
  it("agrees for vault A epoch 1 (4 flagged of 5, any address case)", () => {
    expect(WATCHDOG_KEY_CHECK["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:1"]).toEqual({ purchases: 5, flagged: 4 });
    expect(watchdogKeyAgrees(note(A1, 1, ["unsupported", "unsupported", "unsupported", "supported", "unsupported"]))).toBe(true);
  });
  it("agrees for vault A epoch 3 (class D: 2 flagged of 5)", () => {
    expect(WATCHDOG_KEY_CHECK["0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:3"]).toEqual({ purchases: 5, flagged: 2 });
    expect(watchdogKeyAgrees(note(A1, 3, ["supported", "unsupported", "supported", "unsupported", "supported"]))).toBe(true);
    expect(watchdogKeyAgrees(note(A1, 3, ["supported", "unsupported", "supported", "supported", "supported"]))).toBe(false);
  });
  it("never claims agreement for another epoch, a changed note or no note", () => {
    expect(watchdogKeyAgrees(note(A1, 2, ["unsupported", "unsupported", "unsupported", "supported", "unsupported"]))).toBe(false);
    expect(watchdogKeyAgrees(note(A1, 1, ["unsupported", "supported", "unsupported", "supported", "unsupported"]))).toBe(false);
    expect(watchdogKeyAgrees(note(A1, 1, ["unsupported", "unsupported", "unsupported", "unsupported"]))).toBe(false);
    expect(watchdogKeyAgrees(null)).toBe(false);
  });
});
