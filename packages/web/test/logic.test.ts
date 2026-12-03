import { describe, expect, it } from "vitest";
import { badgeOf, cardText, durationText, epochPhase, headline, isOwedRefund, isPaidRefund, votedRuling, type TextCtx } from "../src/lib/epochText";
import { isEntry } from "../src/lib/cache";
import { buyerReportFrom, type VLog } from "../src/lib/chain";
import { arbiscanTxLabel, hostPath, isLocalUrl, klerosCaseLabel } from "../src/lib/safe";
import { firstParagraph, parseBlocks } from "../src/lib/miniMarkdown";

const ctx = (o: Partial<TextCtx> = {}): TextCtx => ({ liable: 2, decided: 5, sales: 150, sampled: 5, refundedSales: 0, ...o });

describe("epoch phase and words", () => {
  it("Ruled is not Settled: before the last distribute batch the page says 'will be refunded'", () => {
    const p = epochPhase({ status: "Ruled", liable: 2, decided: 5, sales: 150 }, "claim");
    expect(p).toBe("distributing");
    expect(headline(p, ctx())).toBe("Ruled: every buyer will be refunded 40% of what they paid.");
    expect(cardText(p, ctx({ refundedSales: 60 }))).toContain("60 of 150 sales so far");
    expect(badgeOf(p).text).not.toBe("Refunded");
    const s = epochPhase({ status: "Settled", liable: 2, decided: 5, sales: 150 }, "claim");
    expect(s).toBe("refunded");
    expect(headline(s, ctx())).toBe("Every buyer was refunded 40% of what they paid.");
    expect(badgeOf(s).text).toBe("Refunded");
  });
  it("Closed branches on origin: claim, audit, no court, still open to a claim", () => {
    const c = (o: "claim" | "audit" | "none" | "pending") => headline(epochPhase({ status: "Closed", liable: 0, decided: 0, sales: 60 }, o), ctx());
    expect(c("claim")).toMatch(/^Claimed/);
    expect(c("audit")).toBe("Audited: the sample goes to court.");
    expect(c("none")).toBe("No claim, not audited: the seller is paid after the holdback.");
    expect(c("pending")).toMatch(/open to a claim/);
    expect(cardText(epochPhase({ status: "Closed", liable: 0, decided: 0, sales: 60 }, "audit"), ctx())).not.toMatch(/waiting for a claim/);
  });
  it("Settled with decided 0 is a release without court; 0 liable is clean", () => {
    expect(epochPhase({ status: "Settled", liable: 0, decided: 0, sales: 10 }, "none")).toBe("released");
    expect(epochPhase({ status: "Settled", liable: 0, decided: 3, sales: 60 }, "audit")).toBe("clean");
    expect(epochPhase({ status: "Ruled", liable: 0, decided: 3, sales: 60 }, "audit")).toBe("clean");
    expect(epochPhase({ status: "Open", liable: 0, decided: 0, sales: 0 }, "pending")).toBe("open");
  });
  it("zero Refund events are not refunds and never 'owed'", () => {
    expect(isPaidRefund({ amount: 0n })).toBe(false);
    expect(isOwedRefund({ amount: 0n, pushed: false })).toBe(false);
    expect(isOwedRefund({ amount: 8000n, pushed: false })).toBe(true);
    expect(isOwedRefund({ amount: 8000n, pushed: true })).toBe(false);
  });
  it("Kleros current ruling is only shown once votes are in; 0 means refused only when ruled", () => {
    expect(votedRuling({ period: 0, ruled: false, currentRuling: 0, tied: true })).toBeNull();
    expect(votedRuling({ period: 2, ruled: false, currentRuling: 1, tied: false })).toBeNull();
    expect(votedRuling({ period: 3, ruled: false, currentRuling: 1, tied: false })).toBe(1);
    expect(votedRuling({ period: 3, ruled: false, currentRuling: 0, tied: false })).toBeNull();
    expect(votedRuling({ period: 3, ruled: false, currentRuling: 2, tied: true })).toBeNull();
    expect(votedRuling({ period: 4, ruled: true, currentRuling: 0, tied: false })).toBe(0);
  });
  it("durations", () => {
    expect(durationText(0, 30)).toBe("+30s");
    expect(durationText(0, 15 * 60)).toBe("+15m");
    expect(durationText(0, 2 * 3600 + 9 * 60)).toBe("+2h 9m");
    expect(durationText(0, 3 * 86400)).toBe("+3d");
  });
});

describe("buyer report", () => {
  const V = "0x505Dd72a254C5bD2d3375c558284b77B609b4734" as const;
  const me = "0x076953c2b0e0b4bd1e0f1a1b2c3d4e5f607173ed";
  const log = (eventName: string, args: Record<string, unknown>): VLog => ({ eventName, args, blockNumber: 1n, txHash: `0x${"ab".repeat(32)}`, logIndex: 0 });
  it("a zero Refund (0 liable epoch) is neither a refund nor a failed push", () => {
    const r = buyerReportFrom(me, [
      { address: V, key: "B", sellerName: "Atlas Data API", logs: [log("Sale", { epoch: 0n, index: 57n, from: me, value: 20000n }), log("Refund", { epoch: 0n, index: 57n, buyer: me, amount: 0n, pushed: false })] },
    ]);
    expect(r.purchases).toHaveLength(1);
    expect(r.refunds).toHaveLength(0);
  });
  it("keeps paid refunds with the vault key", () => {
    const r = buyerReportFrom(me, [{ address: V, key: "A", sellerName: "Sage", logs: [log("Refund", { epoch: 0n, index: 3n, buyer: me, amount: 8000n, pushed: true })] }]);
    expect(r.refunds[0]).toMatchObject({ vaultKey: "A", amount: 8000n, pushed: true });
  });
});

describe("cache entries from localStorage", () => {
  const now = 1_800_000_000_000;
  it("rejects malformed or future-dated entries", () => {
    expect(isEntry({ t: now - 1000, v: 1 }, now)).toBe(true);
    expect(isEntry({ t: 9e15, v: {} }, now)).toBe(false);
    expect(isEntry({ t: "x", v: 1 }, now)).toBe(false);
    expect(isEntry({ t: now }, now)).toBe(false);
    expect(isEntry(null, now)).toBe(false);
    expect(isEntry([now, 1], now)).toBe(false);
  });
});

describe("seller record link labels", () => {
  it("names a Kleros case only for the Kleros court UI", () => {
    expect(klerosCaseLabel("https://v2-testnet.kleros.builders/#/cases/231/overview")).toBe("Kleros case #231");
    expect(klerosCaseLabel("https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG?/cases/231")).toBeNull();
    expect(klerosCaseLabel("https://ipfs.io/ipfs/Qm#/cases/231")).toBeNull();
    expect(klerosCaseLabel("http://v2-testnet.kleros.builders/#/cases/231/overview")).toBeNull();
  });
  it("names a tx only for an Arbiscan tx path", () => {
    const h = `0x${"65".repeat(32)}`;
    expect(arbiscanTxLabel(`https://sepolia.arbiscan.io/tx/${h}`)).toMatch(/^tx 0x6565/);
    expect(arbiscanTxLabel(`https://ipfs.io/ipfs/cid#/tx/${h}`)).toBeNull();
    expect(arbiscanTxLabel(`https://sepolia.arbiscan.io/address/x/tx/${h}`)).toBeNull();
    expect(hostPath("https://ipfs.io/ipfs/x")).toBe("ipfs.io/ipfs/x");
  });
  it("flags local endpoints", () => {
    expect(isLocalUrl("http://127.0.0.1:4021/answer")).toBe(true);
    expect(isLocalUrl("https://api.example.com/answer")).toBe(false);
  });
});

describe("juror justification markdown", () => {
  const md = "The answer is not supported by its pinned excerpt.\n\n## Answer\n**Not as promised (refund).** Text with `to`.\n\n## Rule\n> “Answer 0x1 …”\n\n| Answer's claim | Pinned excerpt\n|---|---|\n| `decimals()` | transfer |\n\n- one\n- two";
  it("parses headings, quotes, tables and lists into blocks", () => {
    expect(parseBlocks(md).map((b) => b.kind)).toEqual(["p", "h", "p", "h", "quote", "table", "ul"]);
    const t = parseBlocks(md).find((b) => b.kind === "table");
    expect(t).toMatchObject({ head: ["Answer's claim", "Pinned excerpt"], rows: [["`decimals()`", "transfer"]] });
  });
  it("the first paragraph is the verdict", () => {
    expect(firstParagraph(md)).toBe("The answer is not supported by its pinned excerpt.");
    expect(firstParagraph("## Only a heading")).toBeNull();
  });
});
