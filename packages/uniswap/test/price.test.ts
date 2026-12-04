import { describe, expect, it } from "vitest";
import {
  bpsVsOracle,
  effectivePrice,
  getSqrtPriceAtTick,
  isqrt,
  liquidityForAmount1,
  minOutFromQuote,
  oracleOut,
  priceFromSqrt,
  quoteWithinOracle,
  sqrtPriceFromChainlink,
} from "../src/price.js";

describe("price math", () => {
  it("isqrt is the floor square root", () => {
    for (const n of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, (1n << 200n) + 12345n]) {
      const r = isqrt(n);
      expect(r * r <= n && (r + 1n) * (r + 1n) > n).toBe(true);
    }
  });
  it("sqrtPriceFromChainlink matches the Solidity/Python formula sqrt((1e20 << 128) / answer) << 32", () => {
    // python3: math.isqrt((10**20 << 128) // a) << 32
    expect(sqrtPriceFromChainlink(161081000000n)).toBe(1974046712059931985495312685858816n); // spec: ~1.974046712e33 at 1,610.81
    expect(sqrtPriceFromChainlink(160768000000n)).toBe(1975967418221989831464235636359168n); // the fork test's seed
    expect(priceFromSqrt(sqrtPriceFromChainlink(161081000000n))).toBeCloseTo(1610.81, 1);
  });
  it("getSqrtPriceAtTick equals v4-core TickMath at the edges and is monotone", () => {
    expect(getSqrtPriceAtTick(0)).toBe(1n << 96n);
    expect(getSqrtPriceAtTick(-887272)).toBe(4295128739n); // MIN_SQRT_PRICE
    expect(getSqrtPriceAtTick(887272)).toBe(1461446703485210103287273052203988822378723970342n); // MAX_SQRT_PRICE
    const p = getSqrtPriceAtTick(202494);
    expect(getSqrtPriceAtTick(202493) < p && p < getSqrtPriceAtTick(202495)).toBe(true);
    // the seeded price lies in [tick, tick + 1)
    const sp = sqrtPriceFromChainlink(160768000000n);
    expect(getSqrtPriceAtTick(202494) <= sp && sp < getSqrtPriceAtTick(202495)).toBe(true);
  });
  it("0.001 WETH over the 500 ticks below the price gives L ~ 1.62e12 (the fork test's seed L)", () => {
    const L = liquidityForAmount1(10n ** 15n, getSqrtPriceAtTick(202494 - 500), getSqrtPriceAtTick(202494));
    expect(L).toBe(1624116975478n);
  });
  it("oracle check: refuse only when the quote is more than 5% worse for the buyer", () => {
    const o = oracleOut(16_000n, 160768000000n);
    expect(o).toBe(9952229299363n);
    expect(quoteWithinOracle(o, o)).toBe(true);
    expect(quoteWithinOracle((o * 95n + 99n) / 100n, o)).toBe(true);
    expect(quoteWithinOracle((o * 95n) / 100n - 1n, o)).toBe(false);
    expect(quoteWithinOracle(o * 2n, o)).toBe(true); // more ETH than the oracle implies is fine
    expect(minOutFromQuote(10_000n)).toBe(9_900n);
    expect(effectivePrice(16_000n, 9947684870062n)).toBeCloseTo(1608.41, 2);
    expect(bpsVsOracle(9947684870062n, o)).toBeCloseTo(4.56, 1);
  });
});
