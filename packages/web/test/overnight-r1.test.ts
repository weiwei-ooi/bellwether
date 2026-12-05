// Regression tests for the overnight round-1 plain-language and correctness fixes (dashboard).
import { describe, expect, it } from "vitest";
import { badgeOf, noRefundText, originText } from "../src/lib/epochText";
import { releasedDetail, salesDetail } from "../src/lib/chain";
import { convTxLabel, fellBackText, isFallbackTest } from "../src/lib/uniswap";
import { LABEL_EXPOSURE, LABELS_PUBLIC_BEFORE_RULING, WATCHDOG_NOTES_URL } from "../src/lib/config";
import { agentAddress, ffwdRefundedEpochs, pctOf, refundShare, unrefundedGroups } from "../src/components/BuyerLookup";
import { harmReadingText } from "../src/components/SellerView";
import { vsChainlinkText } from "../src/components/Uniswap";
import { compactColumns } from "../src/components/DotGrid";
import { sameDeps } from "../src/components/ui";

const TEST_TX = "0xae330ceebb0a6ff87e2128962d05696eacb8b2e0f8cf2ab119c45ff59a8a8298";
const V = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179" as const;

describe("audit wording: a 100% audit is not a lottery (#43)", () => {
  it("names a lottery only below 100%", () => {
    expect(originText("audit", 10000)).toBe("the audit (this vault was set to audit every epoch)");
    expect(originText("audit", 500)).toBe("the audit lottery");
    expect(originText("audit")).toBe("the audit lottery");
    expect(originText("claim", 10000)).toBe("a buyer claim");
    expect(originText("none")).toBeNull();
  });
});

describe("no-refund epochs (#36, #17)", () => {
  it("a clean epoch's badge says there is no refund", () => {
    expect(badgeOf("clean").text).toBe("No refunds");
  });
  it("explains each phase for a buyer with no refund", () => {
    expect(noRefundText("clean", 0, 3)).toBe("the court ruled on 3 randomly picked sales and found every one as promised, so there is no refund");
    expect(noRefundText("clean", 0, 1)).toContain("found it as promised");
    expect(noRefundText("released", 0, 0)).toContain("no court, so no refund");
    expect(noRefundText("distributing", 4, 5)).toContain("80% back");
    expect(noRefundText("open", 0, 0)).toContain("still open");
  });
});

describe("timeline details (#34, #46, #50)", () => {
  it("night-1 and fast-forward sales are marked as script-sent, later ones as x402", () => {
    expect(salesDetail(150, "kleros", "A", 0)).toContain("by a Bellwether test script");
    expect(salesDetail(3, "kleros", "smoke", 0)).toContain("test script");
    expect(salesDetail(6, "ffwd", "ffwd", 1)).toContain("test script");
    expect(salesDetail(65, "kleros", "A", 1)).toBe("65 sales paid into the vault (x402)");
    expect(salesDetail(1, "kleros", "B", 1)).toBe("1 sale paid into the vault (x402)");
  });
  it("Released says what the seller got, and never 'remainder' when nothing was left", () => {
    expect(releasedDetail(true, 0n)).toBe("nothing was left for the seller: all of the money went back to buyers as refunds");
    expect(releasedDetail(true, 260000n)).toBe("the seller was paid what was left after refunds: 0.26 USDC");
    expect(releasedDetail(false, null)).toBe("after the refunds, or after the holdback if there is no court");
  });
});

describe("Uniswap wording (#15, #45)", () => {
  it("shows the price gap as a percentage, not bps", () => {
    expect(vsChainlinkText(36)).toBe(" (0.36% worse for the buyer than the Chainlink price)");
    expect(vsChainlinkText(-11.4)).toBe(" (0.11% better for the buyer than the Chainlink price)");
    expect(vsChainlinkText(0.2)).toBe(" (about the same as the Chainlink price)");
    expect(vsChainlinkText(null)).toBe("");
  });
  it("the deliberate fallback is labelled a test; any other fallback stays a real one", () => {
    expect(isFallbackTest({ kind: "fell-back", txHash: TEST_TX })).toBe(true);
    expect(isFallbackTest({ kind: "fell-back", txHash: TEST_TX.toUpperCase().replace("0X", "0x") })).toBe(true);
    expect(isFallbackTest({ kind: "converted", txHash: TEST_TX })).toBe(false);
    expect(isFallbackTest({ kind: "fell-back", txHash: "0x01" })).toBe(false);
    expect(fellBackText([{ kind: "fell-back", txHash: TEST_TX }])).toContain("on purpose");
    expect(fellBackText([{ kind: "fell-back", txHash: "0x01" }])).toBe("1 order fell back and kept USDC");
    expect(fellBackText([{ kind: "converted", txHash: "0x02" }])).toBe("");
    expect(convTxLabel([{ kind: "fell-back", index: 5, txHash: TEST_TX }])).toBe("sale 6 fallback test");
    expect(convTxLabel([{ kind: "fell-back", index: 5, txHash: "0x01" }])).toBe("sale 6 fell back");
  });
});

describe("label exposure note (#16)", () => {
  it("covers every night-1 dispute and no other", () => {
    expect(Object.keys(LABEL_EXPOSURE).sort()).toEqual([...LABELS_PUBLIC_BEFORE_RULING].sort());
    expect(LABEL_EXPOSURE["226"]).toContain("after the juror had voted");
    expect(LABEL_EXPOSURE["227"]).toContain("20 to 31 minutes before");
    expect(LABEL_EXPOSURE["232"]).toContain("31 to 32 minutes before");
    expect(LABEL_EXPOSURE["235"]).toBeUndefined();
  });
  it("the watchdog notes link points at a tracked file (#35)", () => {
    expect(WATCHDOG_NOTES_URL).toMatch(/\/blob\/main\/packages\/web\/src\/generated\/watchdog\.json$/);
  });
});

describe("buyer lookup (#7, #11, #12, #17)", () => {
  it("the watchdog's ENS name looks up its wallet", () => {
    expect(agentAddress(" Watchdog.Bellwether.eth ")).toBe("0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95");
    expect(agentAddress("sage.bellwether.eth")).toBeNull();
    expect(agentAddress("0x01")).toBeNull();
  });
  it("lists only fast-forward epochs with a not-as-promised ruling", () => {
    const data = {
      vaults: [{ address: "0xAA", epochs: [0, 1] }],
      rulings: [
        { vault: "0xaa", epoch: 0, ruling: 1 },
        { vault: "0xaa", epoch: 0, ruling: 2 },
      ],
    } as never;
    expect(ffwdRefundedEpochs(data)).toEqual([{ address: "0xAA", n: 0 }]);
  });
  it("works out what came back of what was paid", () => {
    const refunds = [{ vault: V, epoch: 1, index: 2, amount: 16000n }];
    const purchases = [
      { vault: V.toLowerCase(), epoch: 1, index: 2, amount: 20000n },
      { vault: V, epoch: 0, index: 9, amount: 20000n },
    ];
    const s = refundShare(refunds, purchases);
    expect(s.got).toBe(16000n);
    expect(s.paid).toBe(20000n);
    expect(pctOf(s.got, s.paid!)).toBe("80%");
    expect(refundShare([{ vault: V, epoch: 3, index: 0, amount: 1n }], purchases).paid).toBeNull();
  });
  it("groups the purchases that got no refund by epoch", () => {
    const p = [
      { vault: V, epoch: 0, index: 4, amount: 20000n },
      { vault: V, epoch: 0, index: 7, amount: 20000n },
      { vault: V, epoch: 1, index: 2, amount: 20000n },
    ];
    expect(unrefundedGroups(p, new Set([`${V}:1`]))).toEqual([{ vault: V, epoch: 0, sales: [5, 8], paid: 40000n }]);
  });
});

describe("seller page reading (#5)", () => {
  it("states the harm rate in plain words from the live record", () => {
    const t = { "eth.bellwether.harm-rate": "0.60", "eth.bellwether.cases": "10", "eth.bellwether.harm-rate.ci95": "0.31-0.84", "eth.bellwether.failsafe-epochs": "0" };
    const s = harmReadingText(t)!;
    expect(s).toContain("ruled on 10 of this seller's answers");
    expect(s).toContain("judged 60% of them not as promised");
    expect(s).toContain("between 31% and 84%");
    expect(s).not.toContain("got back 60%");
  });
  it("says when nothing is measured yet, and gives up on a bad record", () => {
    expect(harmReadingText({ "eth.bellwether.harm-rate": "0", "eth.bellwether.cases": "0" })).toContain("not a measurement yet");
    expect(harmReadingText({ "eth.bellwether.harm-rate": null, "eth.bellwether.cases": "3" })).toBeNull();
    expect(harmReadingText({ "eth.bellwether.harm-rate": "x", "eth.bellwether.cases": "3" })).toBeNull();
  });
});

describe("layout helpers (#63, #38)", () => {
  it("spreads the hero dots evenly over the rows", () => {
    expect(compactColumns(65, 452)).toBe(22); // 32 fit; 3 rows of 22, 22, 21 instead of 32, 32, 1
    expect(compactColumns(65, null)).toBeNull();
    expect(compactColumns(0, 400)).toBeNull();
    expect(compactColumns(150, 326)).toBe(22); // 23 fit; 7 rows
  });
  it("a retry keeps the same read; new deps are a new read", () => {
    expect(sameDeps(null, [1])).toBe(false);
    expect(sameDeps(["0xa", 1], ["0xa", 1])).toBe(true);
    expect(sameDeps(["0xa", 1], ["0xa", 2])).toBe(false);
    expect(sameDeps([1], [1, 2])).toBe(false);
  });
});
