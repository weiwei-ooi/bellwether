// The Uniswap layer on the dashboard: the join of converter events to the vaults' paid refunds (a conversion from an
// unknown vault, of another buyer, or of a different amount is never shown), the price math against Chainlink, and
// the ETH formatting. Fixture numbers are the live class C run (docs/uniswap-demo.md).
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { SITE, UNISWAP, WETH9 } from "../src/lib/config";
import { bpsWorse, convKey, effectivePrice, formatEth, joinConversions, poolPrice, reasonName, withPrice, type ConverterLog, type RefundRef } from "../src/lib/uniswap";

const A = SITE.vaults.find((v) => v.key === "A")!.address;
const FAKE = "0x00000000000000000000000000000000000fa4e0" as Address;
const HD3000 = "0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447" as Address;
const HD3005 = "0xC148fc0Fc50AcDCd1F848326521D1c7086Bb5D31" as Address;
const ETH = "0x0000000000000000000000000000000000000000" as Address;
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const isKnown = (v: string) => v.toLowerCase() === A.toLowerCase();

const conv = (o: Partial<ConverterLog>): ConverterLog => ({
  kind: "converted",
  vault: A,
  epoch: 1,
  buyer: HD3000,
  index: 0,
  usdc: 16000n,
  assetOut: ETH,
  amountOut: 10008533109662n,
  reason: null,
  txHash: tx(1),
  block: 334842391n,
  logIndex: 7,
  ...o,
});
const refunds: RefundRef[] = [
  { vault: A, epoch: 1, index: 0, buyer: HD3000, amount: 16000n },
  { vault: A, epoch: 1, index: 5, buyer: HD3005, amount: 16000n },
];

describe("joinConversions: only conversions of a known vault's paid refund are shown", () => {
  it("keeps a conversion that matches the refund exactly", () => {
    const m = joinConversions([conv({})], refunds, isKnown);
    expect(m.get(convKey(A, 1, 0))?.amountOut).toBe(10008533109662n);
  });
  it("drops an unknown vault, even with the same epoch, index, buyer and amount", () => {
    expect(joinConversions([conv({ vault: FAKE })], [...refunds, { vault: FAKE, epoch: 1, index: 0, buyer: HD3000, amount: 16000n }], isKnown).size).toBe(0);
  });
  it("drops a usdcIn that differs from the refund", () => {
    expect(joinConversions([conv({ usdc: 15999n })], refunds, isKnown).size).toBe(0);
    expect(joinConversions([conv({ usdc: 16001n })], refunds, isKnown).size).toBe(0);
  });
  it("drops another buyer, another epoch, a sale without a paid refund", () => {
    expect(joinConversions([conv({ buyer: HD3005 })], refunds, isKnown).size).toBe(0);
    expect(joinConversions([conv({ epoch: 0 })], refunds, isKnown).size).toBe(0);
    expect(joinConversions([conv({ index: 1 })], refunds, isKnown).size).toBe(0);
    expect(joinConversions([conv({})], [{ ...refunds[0], amount: 0n }], isKnown).size).toBe(0);
  });
  it("drops an output asset that is neither ETH nor WETH9, and a zero output", () => {
    expect(joinConversions([conv({ assetOut: FAKE })], refunds, isKnown).size).toBe(0);
    expect(joinConversions([conv({ amountOut: 0n })], refunds, isKnown).size).toBe(0);
    expect(joinConversions([conv({ assetOut: WETH9 as Address })], refunds, isKnown).size).toBe(1);
  });
  it("a fallback is shown, and a later conversion of the same sale replaces it (never the reverse)", () => {
    const fb = conv({ kind: "fell-back", index: 5, buyer: HD3005, amountOut: 0n, assetOut: null, reason: "0x7c9c6e8f00" as Hex, block: 334842473n });
    expect(joinConversions([fb], refunds, isKnown).get(convKey(A, 1, 5))?.kind).toBe("fell-back");
    const later = conv({ index: 5, buyer: HD3005, block: 334842500n });
    expect(joinConversions([later, fb], refunds, isKnown).get(convKey(A, 1, 5))?.kind).toBe("converted");
    const earlier = conv({ index: 5, buyer: HD3005, block: 334842400n });
    expect(joinConversions([fb, earlier], refunds, isKnown).get(convKey(A, 1, 5))?.kind).toBe("converted");
  });
});

describe("price math", () => {
  it("effective price and bps against Chainlink match the live run (HD 3000: 1,598.64 vs 1,596.81, 11.4 bps)", () => {
    const e = effectivePrice(16000n, 10008533109662n)!;
    expect(e).toBeCloseTo(1598.6359, 3);
    expect(bpsWorse(e, 1596.81395914)).toBe(11.4);
    const c = withPrice(conv({}), 1596.81395914, 1796349990);
    expect(c.asset).toBe("ETH");
    expect(c.bpsWorse).toBe(11.4);
    expect(c.time).toBe(1796349990);
  });
  it("no price for a fallback or a missing Chainlink read; better than Chainlink is negative", () => {
    expect(effectivePrice(16000n, 0n)).toBeNull();
    expect(bpsWorse(1600, null)).toBeNull();
    expect(bpsWorse(1590, 1600)).toBe(-62.9);
    // the watchdog's first order: 36.0 bps in docs/uniswap-demo.md
    expect(bpsWorse(effectivePrice(16000n, 9983844800503n), 1596.81395914)).toBe(36);
    expect(withPrice(conv({ kind: "fell-back", amountOut: 0n, assetOut: null, reason: "0x" as Hex }), 1600).effective).toBeNull();
  });
  it("pool price from sqrtPriceX96: the seed (tick 202,555) reads Chainlink 1,597.90", () => {
    expect(poolPrice(1982003708755627530465273089884160n)!).toBeCloseTo(1597.9024, 2);
    expect(poolPrice(0n)).toBeNull();
  });
});

describe("formatting and reasons", () => {
  it("formats wei as ETH without an exponent", () => {
    expect(formatEth(10008533109662n)).toBe("0.00001001");
    expect(formatEth(49869993452448n)).toBe("0.00004987");
    expect(formatEth(10003588127272n)).toBe("0.00001000");
    expect(formatEth(9998646808778n)).toBe("0.000009999");
    expect(formatEth(10n ** 18n)).toBe("1");
    expect(formatEth(15n * 10n ** 17n)).toBe("1.5");
    expect(formatEth(0n)).toBe("0");
  });
  it("names the fallback reasons the converter can return", () => {
    expect(reasonName("0x7c9c6e8f0000000000000000000000000000000000006179a4894043a20e6a4c67dd85" as Hex)).toBe("PriceLimitAlreadyExceeded");
    expect(reasonName(null)).toBeNull();
    expect(reasonName("0xdeadbeef" as Hex)).toBe("0xdeadbeef");
  });
});

describe("build-time data", () => {
  it("site.json carries the live converter and pool from packages/uniswap/state", () => {
    expect(UNISWAP?.converter).toBe("0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3");
    expect(UNISWAP?.poolId).toBe("0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754");
    expect(UNISWAP?.poolKey.hooks).toBe(ETH);
  });
});
