import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bpsCeil, bpsFloor, formatUsdc, harmRate, harmRateBpsOf, percentText, refundFor, wilson } from "../src/lib/stats";
import { agreesWithLabel, mapSlots, tally, type RawSlot } from "../src/lib/sample";
import { guardDecision, type GuardInput } from "../src/lib/guard";
import { clip, ipfsGatewayUrl, safeCitationUrl, safeHttpUrl, safeSourceUrl } from "../src/lib/safe";
import { parseCaseFile, parseEvidence, parseResponse } from "../src/lib/caseFile";

describe("wilson / harm rate (matches packages/ens/src/record.ts)", () => {
  it("2/5 gives 0.40 with CI 0.11-0.77 (sage.bellwether.eth)", () => {
    const h = harmRate(2, 5);
    expect(h.bps).toBe(4000);
    expect(h.ciLowBps).toBe(1176);
    expect(h.ciHighBps).toBe(7693);
    expect(h.rateText).toBe("0.40");
    expect(h.ciText).toBe("0.11-0.77");
  });
  it("0/3 gives 0.00 with CI 0.00-0.57 (atlas.bellwether.eth)", () => {
    const h = harmRate(0, 3);
    expect(h.rateText).toBe("0.00");
    expect(h.ciLowBps).toBe(0);
    expect(h.ciHighBps).toBe(5615);
    expect(h.ciText).toBe("0.00-0.57");
  });
  it("1/1 and 0/0 edges", () => {
    expect(harmRate(1, 1).ciText).toBe("0.20-1.00");
    expect(harmRate(0, 0).rateText).toBe("n/a");
    expect(wilson(0, 0)).toEqual({ lo: 0, hi: 1 });
    expect(() => wilson(3, 2)).toThrow();
    expect(() => wilson(-1, 2)).toThrow();
  });
  it("Wilson table from the mechanism review (k=5)", () => {
    expect(wilson(2, 5).lo).toBeCloseTo(0.1176, 3);
    expect(wilson(2, 5).hi).toBeCloseTo(0.7693, 3);
    expect(wilson(5, 5).lo).toBeCloseTo(0.5655, 3);
    expect(wilson(0, 5).hi).toBeCloseTo(0.4345, 3);
  });
  it("rounds the rate up and the lower bound down, as the writer", () => {
    expect(harmRateBpsOf(1, 3)).toBe(3334);
    expect(bpsCeil(3334)).toBe("0.34");
    expect(bpsFloor(1176)).toBe("0.11");
    expect(bpsCeil(10000)).toBe("1.00");
  });
});

describe("refund math", () => {
  it("0.02 USDC at 2/5 refunds 0.008 (multiply first, floor)", () => {
    expect(refundFor(20_000n, 2, 5)).toBe(8_000n);
    expect(refundFor(20_000n, 1, 3)).toBe(6_666n);
    expect(refundFor(20_000n, 0, 3)).toBe(0n);
    expect(refundFor(20_000n, 1, 0)).toBe(0n);
  });
  it("formats USDC and percentages", () => {
    expect(formatUsdc(8_000n)).toBe("0.008");
    expect(formatUsdc(1_200_000n)).toBe("1.20");
    expect(formatUsdc(0n)).toBe("0.00");
    expect(percentText(2, 5)).toBe("40%");
    expect(percentText(1, 3)).toBe("33.3%");
    expect(percentText(0, 0)).toBe("0%");
  });
});

const slot = (saleIndex: number, filed: boolean, id: number, replacedByPlus1 = 0): RawSlot => ({
  saleIndex,
  disclosed: true,
  filed,
  replacedByPlus1,
  disputeId: BigInt(id),
  responseHash: `0x${"ab".repeat(32)}`,
  responseCid: "QmQq2Layc7cvnsSMkSVP28a7SyjSEUsUo9rPR2k7Vvooin",
});

describe("slot -> dispute -> ruling mapping", () => {
  it("class A night 1: 5 primaries, 2 liable, spares unused", () => {
    const slots = [slot(131, true, 227), slot(5, true, 228), slot(115, true, 229), slot(88, true, 230), slot(125, true, 231), slot(58, false, 0), slot(141, false, 0)];
    const rulings = new Map([
      ["227", { ruled: true, ruling: 2 }],
      ["228", { ruled: true, ruling: 2 }],
      ["229", { ruled: true, ruling: 2 }],
      ["230", { ruled: true, ruling: 1 }],
      ["231", { ruled: true, ruling: 1 }],
    ]);
    const s = mapSlots(slots, { primary: 5, m: 7, nextSpare: 5 }, rulings);
    expect(s.map((x) => x.state)).toEqual(["as-promised", "as-promised", "as-promised", "liable", "liable", "unused-spare", "unused-spare"]);
    expect(s[3].disputeId).toBe("230");
    expect(s[5].disputeId).toBeNull();
    expect(tally(s)).toEqual({ liable: 2, decided: 5, pending: 0, refused: 0 });
  });
  it("a refused case is replaced by the next spare, and only the spare counts", () => {
    const slots = [slot(4, true, 10, 3), slot(7, true, 11), slot(1, true, 12), slot(9, true, 13), slot(2, false, 0)];
    const rulings = new Map([
      ["10", { ruled: true, ruling: 0 }],
      ["11", { ruled: true, ruling: 2 }],
      ["13", { ruled: true, ruling: 1 }],
    ]);
    const s = mapSlots(slots, { primary: 2, m: 5, nextSpare: 3 }, rulings);
    expect(s[0].state).toBe("refused");
    expect(s[0].replacedBySlot).toBe(2);
    expect(s[2].replacesSlot).toBe(0);
    expect(s[2].state).toBe("in-court");
    expect(s[2].counts).toBe(true);
    expect(s[0].counts).toBe(false);
    expect(tally(s)).toEqual({ liable: 0, decided: 1, pending: 1, refused: 1 });
  });
  it("in court: filed but not ruled", () => {
    const s = mapSlots([slot(0, true, 99)], { primary: 1, m: 1, nextSpare: 1 }, new Map());
    expect(s[0].state).toBe("in-court");
    expect(tally(s).pending).toBe(1);
  });
  it("ground truth agreement", () => {
    expect(agreesWithLabel(1, "cheat")).toBe(true);
    expect(agreesWithLabel(2, "honest")).toBe(true);
    expect(agreesWithLabel(2, "cheat")).toBe(false);
    expect(agreesWithLabel(null, "cheat")).toBeNull();
    expect(agreesWithLabel(0, "honest")).toBeNull();
  });
});

describe("guard decision (mirrors packages/ens/src/guard.ts)", () => {
  const sage: GuardInput = { raw: { harmRate: "0.40", cases: "5", failsafeEpochs: "0" }, payee: "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179", trustedResolver: true };
  const atlas: GuardInput = { raw: { harmRate: "0.00", cases: "3", failsafeEpochs: "0" }, payee: "0x505Dd72a254C5bD2d3375c558284b77B609b4734", trustedResolver: true };
  it("refuses Sage at 0.2 and pays Atlas", () => {
    expect(guardDecision(sage, { maxHarmRate: 0.2 })).toMatchObject({ action: "refuse", reason: "harm-rate" });
    expect(guardDecision(atlas, { maxHarmRate: 0.2 })).toMatchObject({ action: "pay", reason: "ok" });
  });
  it("pays Sage at 0.4 (strictly greater refuses)", () => {
    expect(guardDecision(sage, { maxHarmRate: 0.4 }).action).toBe("pay");
    expect(guardDecision(sage, { maxHarmRate: 0.39 }).action).toBe("refuse");
  });
  it("minCases gates the harm rule unless there is a fail-safe epoch", () => {
    expect(guardDecision(sage, { maxHarmRate: 0.2, minCases: 6 })).toMatchObject({ action: "pay", reason: "below-min-cases" });
    const fs: GuardInput = { ...sage, raw: { harmRate: "1.00", cases: "0", failsafeEpochs: "1" } };
    expect(guardDecision(fs, { maxHarmRate: 0.2, minCases: 6 })).toMatchObject({ action: "refuse", reason: "harm-rate" });
  });
  it("fails closed on bad records, untrusted resolver, no payee", () => {
    expect(guardDecision({ ...sage, raw: { ...sage.raw, cases: null } }, { maxHarmRate: 1 })).toMatchObject({ reason: "bad-record" });
    expect(guardDecision({ ...sage, raw: { ...sage.raw, harmRate: "abc" } }, { maxHarmRate: 1 })).toMatchObject({ reason: "bad-record" });
    expect(guardDecision({ ...sage, raw: { ...sage.raw, harmRate: "n/a" } }, { maxHarmRate: 1 })).toMatchObject({ reason: "bad-record" });
    expect(guardDecision({ ...sage, trustedResolver: false }, { maxHarmRate: 1 })).toMatchObject({ reason: "untrusted-name" });
    expect(guardDecision({ ...atlas, payee: null }, { maxHarmRate: 1 })).toMatchObject({ reason: "no-payee" });
    expect(guardDecision({ raw: { harmRate: "n/a", cases: "0", failsafeEpochs: "0" }, payee: "0x1", trustedResolver: true }, { maxHarmRate: 0 })).toMatchObject({
      action: "pay",
      reason: "no-history",
    });
  });
});

describe("URL sanitizer", () => {
  it("only https, no credentials or odd ports", () => {
    expect(safeHttpUrl("http://sepolia.arbiscan.io/")).toBeNull();
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(safeHttpUrl("https://user:pw@sepolia.arbiscan.io/")).toBeNull();
    expect(safeHttpUrl("https://sepolia.arbiscan.io:8443/")).toBeNull();
    expect(safeHttpUrl(" https://sepolia.arbiscan.io/tx/0x1 ")).toBe("https://sepolia.arbiscan.io/tx/0x1");
    expect(safeHttpUrl(42)).toBeNull();
  });
  it("source links only to expected hosts", () => {
    expect(safeSourceUrl("https://v2-testnet.kleros.builders/#/cases/231/overview")).toBe("https://v2-testnet.kleros.builders/#/cases/231/overview");
    expect(safeSourceUrl("https://sepolia.arbiscan.io/tx/0xabc")).not.toBeNull();
    expect(safeSourceUrl("https://evil.example/sepolia.arbiscan.io")).toBeNull();
    expect(safeSourceUrl("https://sepolia.arbiscan.io.evil.example/")).toBeNull();
    expect(safeCitationUrl("https://github.com/ethereum/EIPs/blob/x/EIPS/eip-1559.md#L1-L2")).not.toBeNull();
    expect(safeCitationUrl("https://gist.github.io/x")).toBeNull();
  });
  it("IPFS URIs map to the gateway only for valid CIDs", () => {
    expect(ipfsGatewayUrl("/ipfs/QmQq2Layc7cvnsSMkSVP28a7SyjSEUsUo9rPR2k7Vvooin")).toBe("https://cdn.kleros.link/ipfs/QmQq2Layc7cvnsSMkSVP28a7SyjSEUsUo9rPR2k7Vvooin");
    expect(ipfsGatewayUrl("/ipfs/../../x")).toBeNull();
    expect(ipfsGatewayUrl("NOT DISCLOSED")).toBeNull();
  });
  it("clip strips control characters and caps length", () => {
    expect(clip("a\u0000b\nc")).toBe("ab\nc");
    expect(clip("x".repeat(20), 5)).toBe("xxxxx…");
    expect(clip(undefined)).toBe("");
  });
});

describe("case file parsing (real evidence of case 227)", () => {
  const fx = JSON.parse(readFileSync(join(__dirname, "fixtures", "evidence-a0.json"), "utf8")) as { id: string; evidence: string }[];
  it("extracts question, answer, citation and excerpt", () => {
    const doc = parseEvidence(fx.find((f) => f.id === "227")!.evidence)!;
    expect(doc.name).toBe("Case file: sale 132 of 150");
    const c = parseCaseFile(doc);
    expect(c.question).toBe("Does EIP-1559 keep the total ETH supply fixed?");
    expect(c.answer?.startsWith("No. EIP-1559 does not keep")).toBe(true);
    expect(c.citationTitle).toContain("EIP-1559");
    expect(c.citationUrl).toMatch(/^https:\/\/github\.com\/ethereum\/EIPs\//);
    expect(c.excerpt?.startsWith("### ETH Burn Precludes Fixed Supply")).toBe(true);
    expect(c.excerptSource).toContain("lines 325-326");
    expect(c.fileURI).toBe("/ipfs/QmcqfqV3KfhsqwdzR5V5Gkje8aLffVuruWBeMFCw2LAakM");
  });
  it("rejects malformed evidence and responses", () => {
    expect(parseEvidence("not json")).toBeNull();
    expect(parseEvidence(JSON.stringify({ name: 1 }))).toBeNull();
    expect(parseResponse(JSON.stringify({ schema: "other" }))).toBeNull();
    expect(parseResponse(JSON.stringify({ schema: "bellwether.response.v1", question: "q", answer: "a", citation: { title: "t", url: "u" } }))?.question).toBe("q");
  });
});
