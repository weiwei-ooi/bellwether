// Review finding U-2 (docs/security/uniswap-review.md): pool.ts took the seed range from the pool's slot0 and only
// warned when the pool was far from Chainlink, so a pool initialized first by someone else at 10 USDC/ETH got the
// 0.001 WETH seed at that price. The range now comes from Chainlink, and a pool off by more than 100 ticks is refused.
import { describe, expect, it } from "vitest";
import { getSqrtPriceAtTick, getTickAtSqrtPrice, isqrt, seedRange, sqrtPriceFromChainlink } from "../src/price.js";

describe("seed range", () => {
  it("getTickAtSqrtPrice inverts getSqrtPriceAtTick like v4-core TickMath", () => {
    for (const t of [-887272, -202537, -1, 0, 1, 202021, 202537, 887271]) {
      expect(getTickAtSqrtPrice(getSqrtPriceAtTick(t))).toBe(t);
      if (t < 887271) expect(getTickAtSqrtPrice(getSqrtPriceAtTick(t + 1) - 1n)).toBe(t);
    }
    // the fork test's seed on 4 Dec: Chainlink 1,600.82058045 -> TickMath.getTickAtSqrtPrice = 202,537
    expect(getTickAtSqrtPrice(sqrtPriceFromChainlink(160082058045n))).toBe(202537);
  });

  it("refuses a pool initialized first at an attacker's price (the review's 10 USDC/ETH)", () => {
    const cl = getTickAtSqrtPrice(sqrtPriceFromChainlink(160082058045n));
    const attacker = getTickAtSqrtPrice(isqrt(10n ** 11n) << 96n); // sqrt(1e12 / 10) x 2^96
    expect(attacker - cl).toBeGreaterThan(40_000);
    expect(() => seedRange(cl, attacker, 500, 100)).toThrow(/refusing to seed/);
    expect(() => seedRange(cl, cl - 101, 500, 100)).toThrow(/refusing to seed/);
  });

  it("takes the range from Chainlink, at or below the pool's price", () => {
    expect(seedRange(202537, 202537, 500, 100)).toEqual({ tickLower: 202037, tickUpper: 202537 });
    // pool a little above Chainlink (ETH a little cheaper in the pool): the range stays at Chainlink, below the price
    expect(seedRange(202537, 202600, 500, 100)).toEqual({ tickLower: 202037, tickUpper: 202537 });
    // pool a little below: the range tops out at the pool's price, so it still holds only WETH
    expect(seedRange(202537, 202480, 500, 100)).toEqual({ tickLower: 201980, tickUpper: 202480 });
  });
});
