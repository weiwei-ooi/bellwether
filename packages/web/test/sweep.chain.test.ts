// Sweep (chain cluster): the Uniswap step keeps the epoch timeline in time order, its tx links are labelled by what
// each transaction carried, the open epoch's Close step says when it can be closed, and a non-vault address is told
// apart from a failed read.
import { describe, expect, it } from "vitest";
import { ContractFunctionExecutionError, ContractFunctionZeroDataError, HttpRequestError, type Address } from "viem";
import { withConversionStep, convTxLabel, type Conversion } from "../src/lib/uniswap";
import { NotAVault, isZeroDataError, openEpochDetail, type TimelineStep } from "../src/lib/chain";

const BUYER = "0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447" as Address;
const tx = (d: string) => `0x${d.repeat(64)}` as `0x${string}`;
const c = (o: Partial<Conversion>): Conversion => ({
  kind: "converted",
  vault: "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179",
  epoch: 1,
  buyer: BUYER,
  index: 0,
  usdc: 16000n,
  assetOut: "0x0000000000000000000000000000000000000000",
  amountOut: 9983844800503n,
  reason: null,
  txHash: tx("1"),
  block: 100n,
  logIndex: 1,
  asset: "ETH",
  chainlink: null,
  effective: null,
  bpsWorse: null,
  reasonName: null,
  time: null,
  ...o,
});
const step = (key: string, time: number | null, state: TimelineStep["state"] = "done"): TimelineStep => ({ key, label: key, state, detail: "", time, txs: [] });

// Vault A epoch 1: Distributed and Released at 22:54 on Dec 3, the first conversion at 02:06 on Dec 4.
const DIST = Date.UTC(2026, 11, 3, 22, 54) / 1000;
const CONV = Date.UTC(2026, 11, 4, 2, 6) / 1000;

describe("withConversionStep keeps the timeline in time order", () => {
  it("puts Converted after a Released that happened before it", () => {
    const steps = [step("sales", DIST - 7200), step("close", DIST - 3600), step("distributed", DIST), step("released", DIST + 10)];
    const out = withConversionStep(steps, [c({ time: CONV })]);
    expect(out.map((s) => s.key)).toEqual(["sales", "close", "distributed", "released", "converted"]);
    const times = out.map((s) => s.time as number);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
  it("stays right after Distributed when Released is still pending or later", () => {
    expect(withConversionStep([step("distributed", DIST), step("released", null, "now")], [c({ time: CONV })]).map((s) => s.key)).toEqual(["distributed", "converted", "released"]);
    expect(withConversionStep([step("distributed", DIST), step("released", CONV + 60)], [c({ time: CONV })]).map((s) => s.key)).toEqual(["distributed", "converted", "released"]);
  });
  it("stays right after Distributed when the conversion time is unknown", () => {
    expect(withConversionStep([step("distributed", DIST), step("released", DIST)], [c({ time: null })]).map((s) => s.key)).toEqual(["distributed", "converted", "released"]);
  });
});

describe("the Converted step labels each tx by what it carried", () => {
  it("a batch tx of 9 refunds reads '9 refunds', not 'sale 2'", () => {
    const rows = [
      c({ index: 0, txHash: tx("a"), block: 100n, time: CONV }),
      ...[1, 4, 6, 2, 60, 61, 62, 63, 64].map((index, i) => c({ index, txHash: tx("b"), block: 200n, logIndex: i, time: CONV + 60 })),
      c({ kind: "fell-back", index: 5, amountOut: 0n, assetOut: null, txHash: tx("c"), block: 300n, time: CONV + 120 }),
    ];
    const s = withConversionStep([step("distributed", DIST)], rows).find((x) => x.key === "converted")!;
    expect(s.txs.map((t) => t.label)).toEqual(["sale 1", "9 refunds", "sale 6 fell back"]);
    expect(s.txs.map((t) => t.hash)).toEqual([tx("a"), tx("b"), tx("c")]);
    expect(s.detail).toContain("10 refunds");
  });
  it("mixed and all-fallback batches", () => {
    expect(convTxLabel([{ kind: "converted", index: 1 }, { kind: "fell-back", index: 2 }])).toBe("1 refund, 1 fell back");
    expect(convTxLabel([{ kind: "fell-back", index: 1 }, { kind: "fell-back", index: 2 }])).toBe("2 orders fell back");
  });
});

describe("openEpochDetail: when an open epoch can be closed", () => {
  const opened = Date.UTC(2026, 11, 3, 21, 29) / 1000;
  it("says from when anyone can close it", () => {
    expect(openEpochDetail(opened, 3600, (opened + 60) * 1000)).toBe("epoch still open; anyone can close it from 2026-12-03 22:29 UTC");
  });
  it("says nobody has closed it yet once that time has passed", () => {
    expect(openEpochDetail(opened, 3600, Date.UTC(2026, 11, 4, 14, 9))).toBe("epoch still open; anyone could close it since 2026-12-03 22:29 UTC, nobody has yet");
  });
  it("falls back without an open time", () => {
    expect(openEpochDetail(0, 3600, Date.now())).toBe("epoch still open");
  });
});

describe("NotAVault", () => {
  const V = "0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6" as Address;
  it("is named so the page can tell it from a read failure", () => {
    const e = new NotAVault(V);
    expect(e.name).toBe("NotAVault");
    expect(e.message).toContain(V);
  });
  it("only viem's zero-data error counts, never a network error", () => {
    const zero = new ContractFunctionZeroDataError({ functionName: "sellerName" });
    expect(isZeroDataError(zero)).toBe(true);
    expect(isZeroDataError(new ContractFunctionExecutionError(zero, { abi: [], functionName: "sellerName" }))).toBe(true);
    expect(isZeroDataError(new HttpRequestError({ url: "https://rpc.example", status: 429 }))).toBe(false);
    expect(isZeroDataError(new Error('returned no data ("0x")'))).toBe(false);
  });
});
