// Final audit (docs/security/final-audit.md): dashboard regressions. Each test fails on the pre-audit source.
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { epochOutcomes, pickCaseFile, vaultCheckFacts, verifiedCourt, type VLog } from "../src/lib/chain";
import { MAX_FOREIGN_EPOCH_LINKS, otherEpochs } from "../src/lib/config";
import { epochPhase, failSafeCard, headline, lapsedEpoch, type TextCtx } from "../src/lib/epochText";
import { parseBlocks } from "../src/lib/miniMarkdown";
import type { SampledSale } from "../src/lib/sample";
import { watchdogStrip } from "../src/lib/watchdog";

const ZERO = null;
const W = "0x00000000000000000000000000000000000000aa" as Address;
const log = (eventName: string, args: Record<string, unknown>): VLog => ({ eventName, args, blockNumber: 1n, txHash: `0x${"1".repeat(64)}` as Hex }) as VLog;

describe("final audit: miniMarkdown terminates on U+2028/U+2029", () => {
  it("a heading line holding a line separator parses (the old loop never advanced)", () => {
    const b = parseBlocks("# Title more\n\npara # next");
    expect(b.length).toBeGreaterThan(0);
    expect(b.some((x) => x.kind === "h")).toBe(true);
  });
});

describe("final audit: an unlisted vault's epoch links are bounded", () => {
  it("currentEpoch 2^31 on an unknown vault links a window, never 2^31 pages", () => {
    const out = otherEpochs(2 ** 31, 5, false);
    expect(out.length).toBeLessThanOrEqual(MAX_FOREIGN_EPOCH_LINKS);
    expect(out).not.toContain(5);
    expect(otherEpochs(3, 1, true)).toEqual([0, 2, 3]);
  });
});

describe("final audit: an unlisted vault is Kleros only if KlerosCore knows its disputes", () => {
  it("a fake arbitrator claiming KlerosCore's address with unknown ids is external", () => {
    expect(verifiedCourt("kleros", false, ["9"], new Map())).toBe("external");
    expect(verifiedCourt("kleros", false, ["9"], new Map([["9", {}]]))).toBe("kleros");
    expect(verifiedCourt("kleros", true, ["9"], new Map())).toBe("kleros");
  });
});

describe("final audit: lapsed and empty epochs are never measurements", () => {
  it("an expire() with no claim and no sample is lapsed, and epochOutcomes says so", () => {
    expect(lapsedEpoch({ status: "Settled", decided: 1, claimant: ZERO, sampledAt: 0 })).toBe(true);
    expect(lapsedEpoch({ status: "Settled", decided: 1, claimant: W, sampledAt: 0 })).toBe(false);
    const o = epochOutcomes([{ n: 1, status: "Settled", decided: 1, claimant: null, sampledAt: 0 }], [log("Expired", { epoch: 1n })]);
    expect(o.get(1)).toBe("lapsed");
    expect(failSafeCard("lapsed")).toMatch(/Not a harm datapoint/);
  });
  it("a Settled epoch with 0 sales is 'empty', not 'released'", () => {
    expect(epochPhase({ status: "Settled", liable: 0, decided: 0, sales: 0 }, "none")).toBe("empty");
  });
  it("a Closed epoch past holdbackEnd with no claim says claims are closed", () => {
    const p = epochPhase({ status: "Closed", liable: 0, decided: 0, sales: 6, holdbackEnd: 100 }, "pending", 200);
    expect(p).toBe("claims-closed");
    const ctx: TextCtx = { liable: 0, decided: 0, sales: 6, sampled: 0, refundedSales: 0 };
    expect(headline(p, ctx)).not.toMatch(/open to a claim/);
  });
});

describe("final audit: the ENS check leaves lapsed epochs out and compares more than the rate", () => {
  const ep = (o: Partial<{ status: "Settled" | "Open"; decided: number; liable: number; sales: number; claimant: Address | null; sampledAt: number }>) => ({
    status: "Settled" as const,
    decided: 5,
    liable: 1,
    sales: 60,
    claimant: W,
    sampledAt: 10,
    ...o,
  });
  const texts = { "eth.bellwether.harm-rate": "0.20", "eth.bellwether.harm-rate.ci95": "", "eth.bellwether.epochs": "1", "eth.bellwether.sales": "60" };
  it("a lapsed epoch does not move the vault-side rate", () => {
    const f = vaultCheckFacts({ texts }, { epochs: [ep({}), ep({ decided: 1, liable: 1, sales: 1, claimant: null, sampledAt: 0 })] });
    expect(f.L).toBe(1);
    expect(f.D).toBe(5);
    expect(f.differs).not.toContain("epochs");
  });
  it("same rate, different sales count: reported as differing", () => {
    const f = vaultCheckFacts({ texts: { ...texts, "eth.bellwether.sales": "59" } }, { epochs: [ep({})] });
    expect(f.differs).toContain("sales");
  });
});

describe("final audit: a forged Case file never gets a Case-file tx link", () => {
  it("only stranger evidence: caseFile is null (SalePanel links the tx only when caseFile is set)", () => {
    const ce = pickCaseFile([{ id: "1", party: W, evidence: JSON.stringify({ name: "Case file", fileURI: "/ipfs/x" }), txHash: `0x${"a".repeat(64)}` as Hex }], { id: "1", responseCid: "x" }, "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9");
    expect(ce?.caseFile ?? null).toBeNull();
  });
});

describe("final audit: the watchdog strip shows a refused case", () => {
  it("a purchase whose sale went to court and was refused (replaced by a spare) shows its case, not 'not in the sample'", () => {
    const nonce = `0x${"5".repeat(64)}` as Hex;
    const refused: SampledSale = { slot: 0, saleIndex: 3, primary: true, disputeId: "77", state: "refused" as SampledSale["state"], ruling: 0, disclosed: true, responseCid: null, responseHash: null, replacedBySlot: 1, replacesSlot: null, counts: false };
    const spare: SampledSale = { ...refused, slot: 1, saleIndex: 9, primary: false, disputeId: "78", ruling: 1, replacedBySlot: null, replacesSlot: 0, counts: true };
    const note = { vault: W, epoch: 1, watchdog: W, model: "m", note: "n", purchases: [{ nonce, verdict: "unsupported", questionId: "q", question: "q", citationTitle: null }] } as never;
    const st = watchdogStrip(note, W, [{ index: 3, buyer: W, nonce }], [refused, spare])!;
    expect(st.rows[0].slot?.disputeId).toBe("77");
  });
});

describe("final audit: the dashboard guard mirrors the fail-safe weighting", () => {
  it("a 1/1 fail-safe among 20 clean cases is refused at max 0.15", async () => {
    const { guardDecision } = await import("../src/lib/guard");
    const d = guardDecision({ raw: { harmRate: "0.05", cases: "20", failsafeEpochs: "1" }, payee: W, trustedResolver: true }, { maxHarmRate: 0.15 });
    expect(d.action).toBe("refuse");
  });
});
