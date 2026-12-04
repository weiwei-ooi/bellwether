// Chainlink at a conversion's block without archive state: the round walk (roundAtOrBefore), the prices baked at
// build time (src/generated/site.json uniswap.prices) and how the pages use them. The bps figures must stay the ones
// in docs/uniswap-demo.md, and the browser must never send an eth_call at a past block.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";

const calls: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint; blockTag?: string }[] = [];
// A fake feed: phase 1, aggregator rounds 1..1000, round k updated at 1_000_000 + 10k with answer 1500 + k (8 dp).
const PHASE = 1n << 64n;
const round = (k: bigint) => [PHASE | k, (1500n + k) * 10n ** 8n, 1_000_000n + 10n * k, 1_000_000n + 10n * k, PHASE | k] as const;
vi.mock("../src/lib/chain", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    arbClient: () => ({
      readContract: async (a: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint; blockTag?: string }) => {
        calls.push(a);
        if (a.blockNumber !== undefined || a.blockTag !== undefined) throw new Error("historical read");
        if (a.functionName === "latestRoundData") return round(1000n);
        const k = (a.args![0] as bigint) & ((1n << 64n) - 1n);
        if (k < 1n || k > 1000n) throw new Error("No data present");
        return round(k);
      },
    }),
    blockTimes: async (blocks: bigint[]) => new Map(blocks.map((b) => [b.toString(), Number(b)])),
  };
});

import { SITE, UNISWAP } from "../src/lib/config";
import { answerToUsd, roundAtOrBefore, type Round } from "../src/lib/chainlinkRounds";
import { bakedPrice, bpsWorse, effectivePrice, priceConversions, type ConverterLog } from "../src/lib/uniswap";

beforeEach(() => {
  calls.length = 0;
});

const mk = (agg: bigint, updatedAt: number, answer = 1n): Round => ({ roundId: PHASE | agg, answer, updatedAt });

describe("roundAtOrBefore: latestRoundData + getRoundData, no archive", () => {
  // Rounds 1..N at times 100, 110, 120, ... (round k at 90 + 10k).
  const feed = (n: bigint, missing: bigint[] = []) => {
    const reads: bigint[] = [];
    const get = async (id: bigint) => {
      const k = id & ((1n << 64n) - 1n);
      reads.push(k);
      expect(id >> 64n).toBe(1n);
      return k < 1n || k > n || missing.includes(k) ? null : mk(k, 90 + 10 * Number(k), k);
    };
    return { latest: mk(n, 90 + 10 * Number(n), n), get, reads };
  };
  it("returns the latest round when it is already at or before t", async () => {
    const f = feed(50n);
    expect((await roundAtOrBefore(f.latest, 10_000, f.get))?.answer).toBe(50n);
    expect(f.reads).toEqual([]);
  });
  it("finds the round with the latest updatedAt <= t, for every t in range", async () => {
    const f = feed(1000n);
    for (const t of [100, 101, 109, 110, 555, 5000, 9989, 9990, 9991, 10_079, 10_080]) {
      const want = BigInt(Math.min(1000, Math.floor((t - 90) / 10)));
      expect((await roundAtOrBefore(f.latest, t, f.get))?.answer, `t=${t}`).toBe(want);
    }
  });
  it("an updatedAt equal to t counts (the round was written at or before that time)", async () => {
    const f = feed(10n);
    expect((await roundAtOrBefore(f.latest, 150, f.get))?.answer).toBe(6n);
  });
  it("reads O(log distance) rounds, not one per round", async () => {
    const f = feed(1_000_000n);
    await roundAtOrBefore(f.latest, 90 + 10 * 400_000, f.get);
    expect(f.reads.length).toBeLessThanOrEqual(45);
  });
  it("null before the phase's first round, or when a round in between cannot be read", async () => {
    const f = feed(100n);
    expect(await roundAtOrBefore(f.latest, 50, f.get)).toBeNull();
    const g = feed(100n, [99n]);
    expect(await roundAtOrBefore(g.latest, 500, g.get)).toBeNull();
    expect(await roundAtOrBefore(mk(5n, 0), 500, g.get)).toBeNull();
  });
  it("answerToUsd keeps the 8 decimals", () => {
    expect(answerToUsd(159681395914n)).toBe(1596.81395914);
  });
});

// docs/uniswap-demo.md, "Per order: effective price against Chainlink" (vault index, ETH received, bps).
const DOC_ROWS: [number, bigint, number][] = [
  [0, 10008533109662n, 11.4],
  [1, 10003588127272n, 16.3],
  [4, 9998646808778n, 21.3],
  [6, 9993709150561n, 26.2],
  [2, 9988775149006n, 31.1],
  [60, 9983844800503n, 36.0],
  [61, 9978918101448n, 41.0],
  [62, 9973995048239n, 45.9],
  [63, 9969075637280n, 50.8],
  [64, 9964159864978n, 55.7],
];
const STATE = JSON.parse(readFileSync(join(__dirname, "..", "..", "uniswap", "state", "arbitrumSepolia.json"), "utf8")) as {
  conversions: { txs: { tx: string; rows: { saleIndex: number; amountOut?: string | number; decision: string }[] }[] };
};

describe("baked prices: the build's Chainlink at each conversion's block", () => {
  it("every recorded class C conversion tx has a baked price and block time", () => {
    expect(UNISWAP?.prices).toBeTruthy();
    for (const t of STATE.conversions.txs) {
      const p = bakedPrice(t.tx);
      expect(p, t.tx).not.toBeNull();
      expect(p!.time).toBeGreaterThan(0);
    }
  });
  it("the bps vs Chainlink are exactly the figures in docs/uniswap-demo.md", () => {
    const byIndex = new Map(STATE.conversions.txs.flatMap((t) => t.rows.filter((r) => r.decision === "converted").map((r) => [r.saleIndex, t.tx] as const)));
    for (const [index, wei, bps] of DOC_ROWS) {
      const p = bakedPrice(byIndex.get(index)!)!;
      expect(p.chainlink).toBe(1596.81395914);
      expect(p.source).toBe("state");
      const got = bpsWorse(effectivePrice(16_000n, wei), p.chainlink);
      expect(got, `sale index ${index}`).toBe(bps);
      expect(Math.abs(got!).toFixed(1)).toBe(bps.toFixed(1));
    }
  });
  it("the docs' Chainlink figure is the one shown (1,596.81)", () => {
    expect(readFileSync(join(__dirname, "..", "..", "..", "docs", "uniswap-demo.md"), "utf8")).toContain("1,596.81 for all three relays");
  });
  it("bakedPrice is case-insensitive and rejects junk", () => {
    const tx = STATE.conversions.txs[0].tx;
    expect(bakedPrice(tx.toUpperCase().replace("0X", "0x"))).not.toBeNull();
    expect(bakedPrice("0x" + "0".repeat(64))).toBeNull();
    expect(bakedPrice(tx, { [tx]: { chainlink: 0, time: 1, source: "round", roundId: null } })).toBeNull();
    expect(bakedPrice(tx, {})).toBeNull();
  });
});

const A = SITE.vaults.find((v) => v.key === "A")!.address;
const row = (o: Partial<ConverterLog>): ConverterLog => ({
  kind: "converted",
  vault: A,
  epoch: 1,
  buyer: "0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447" as Address,
  index: 0,
  usdc: 16_000n,
  assetOut: "0x0000000000000000000000000000000000000000" as Address,
  amountOut: 10008533109662n,
  reason: null,
  txHash: ("0x" + "1".repeat(64)) as Hex,
  block: 1_005_000n,
  logIndex: 0,
  ...o,
});

describe("priceConversions: what the pages read", () => {
  it("uses the baked price and time, with no chain read at all", async () => {
    const tx = row({}).txHash;
    const [c] = await priceConversions([row({})], { [tx]: { chainlink: 1596.81395914, time: 1796349967, source: "state", roundId: null } });
    expect(c.chainlink).toBe(1596.81395914);
    expect(c.time).toBe(1796349967);
    expect(c.bpsWorse).toBe(11.4);
    expect(calls).toEqual([]);
  });
  it("a conversion newer than the build: the round at its block time via getRoundData, never a past-block call", async () => {
    // Block time 1_005_000 (mocked blockTimes) -> round 500 (updated at 1_005_000), answer 2000.
    const [c] = await priceConversions([row({ txHash: ("0x" + "2".repeat(64)) as Hex })], {});
    expect(c.chainlink).toBe(2000);
    expect(c.time).toBe(1_005_000);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.some((x) => x.functionName === "getRoundData")).toBe(true);
    expect(calls.every((x) => x.blockNumber === undefined && x.blockTag === undefined)).toBe(true);
  });
  it("a fell-back order shows no price, so none is read", async () => {
    const [c] = await priceConversions([row({ kind: "fell-back", assetOut: null, amountOut: 0n, reason: "0x" as Hex, txHash: ("0x" + "3".repeat(64)) as Hex })], {});
    expect(c.chainlink).toBeNull();
    expect(calls).toEqual([]);
  });
  it("the browser code has no historical-block read of Chainlink", () => {
    const src = readFileSync(join(__dirname, "..", "src", "lib", "uniswap.ts"), "utf8");
    expect(src).not.toMatch(/blockNumber:\s*(block|b\b)/);
    expect(src).not.toMatch(/blockTag/);
  });
});
