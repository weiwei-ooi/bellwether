// Price math shared by the seed script, the signer and the tests. Pure bigint, no network.
//
// The pool is USDC (currency0, 6 dp) / WETH9 (currency1, 18 dp). v4 prices are token1 per token0 in raw units, so at
// px USDC per ETH the raw price is 1e18 / (px × 1e6) = 1e12 / px, and sqrtPriceX96 = sqrt(1e12 / px) × 2^96.

export const Q96 = 1n << 96n;
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("isqrt of a negative number");
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  // Newton steps from the float estimate, then fix the last unit
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) break;
    x = y;
  }
  while (x * x > n) x -= 1n;
  while ((x + 1n) * (x + 1n) <= n) x += 1n;
  return x;
}

/** sqrtPriceX96 from a Chainlink ETH/USD answer (8 decimals): sqrt((1e20 << 128) / answer) << 32, the exact formula of
 *  the fork test's _sqrtPriceFromChainlink (OpenZeppelin Math.sqrt rounds down, as isqrt does). */
export function sqrtPriceFromChainlink(answer: bigint): bigint {
  if (answer <= 0n) throw new Error(`bad Chainlink answer ${answer}`);
  return isqrt((10n ** 20n << 128n) / answer) << 32n;
}

/** USDC per ETH (as a float) at a sqrtPriceX96 of this pool. */
export function priceFromSqrt(sqrtPriceX96: bigint): number {
  const raw = Number(sqrtPriceX96) / 2 ** 96; // sqrt(token1/token0)
  return 1e12 / (raw * raw);
}

// TickMath.getSqrtPriceAtTick from v4-core 1.0.2 (constants copied from lib/v4-core/src/libraries/TickMath.sol).
const TICK_FACTORS: [number, bigint][] = [
  [0x2, 0xfff97272373d413259a46990580e213an],
  [0x4, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
  [0x10, 0xffcb9843d60f6159c9db58835c926644n],
  [0x20, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40, 0xff2ea16466c96a3843ec78b326b52861n],
  [0x80, 0xfe5dee046a99a2a811c461f1969c3053n],
  [0x100, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200, 0xf987a7253ac413176f2b074cf7815e54n],
  [0x400, 0xf3392b0822b70005940c7a398e4b70f3n],
  [0x800, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000, 0xd097f3bdfd2022b8845ad8f792aa5825n],
  [0x2000, 0xa9f746462d870fdf8a65dc1f90e061e5n],
  [0x4000, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000, 0x31be135f97d08fd981231505542fcfa6n],
  [0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
  [0x20000, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000, 0x2216e584f5fa1ea926041bedfe98n],
  [0x80000, 0x48a170391f7dc42444e8fa2n],
];
const MAX_UINT256 = (1n << 256n) - 1n;

export function getSqrtPriceAtTick(tick: number): bigint {
  const abs = Math.abs(tick);
  if (!Number.isInteger(tick) || abs > MAX_TICK) throw new Error(`invalid tick ${tick}`);
  let price = abs & 0x1 ? 0xfffcb933bd6fad37aa2d162d1a594001n : 1n << 128n;
  for (const [bit, f] of TICK_FACTORS) if (abs & bit) price = (price * f) >> 128n;
  if (tick > 0) price = MAX_UINT256 / price;
  return (price + (1n << 32n) - 1n) >> 32n;
}

/** Liquidity for a range entirely at or below the price (it holds only token1): L = amount1 × 2^96 / (√U − √L). */
export function liquidityForAmount1(amount1: bigint, sqrtLower: bigint, sqrtUpper: bigint): bigint {
  if (sqrtUpper <= sqrtLower) throw new Error("bad range");
  return (amount1 << 96n) / (sqrtUpper - sqrtLower);
}

/** The ETH (wei) the Chainlink price implies for `usdcIn` (6 dp): usdcIn × 1e12 × 1e8 / answer. */
export function oracleOut(usdcIn: bigint, answer: bigint): bigint {
  return (usdcIn * 10n ** 20n) / answer;
}

/** True if the quote is no more than `maxWorseBps` worse for the buyer than the oracle-implied output. More ETH than
 *  the oracle implies is always fine. */
export function quoteWithinOracle(quote: bigint, oracle: bigint, maxWorseBps = 500n): boolean {
  return quote * 10_000n >= oracle * (10_000n - maxWorseBps);
}

export function minOutFromQuote(quote: bigint, slippageBps = 100n): bigint {
  return (quote * (10_000n - slippageBps)) / 10_000n;
}

/** USDC per ETH implied by swapping usdcIn (6 dp) for out (wei). */
export function effectivePrice(usdcIn: bigint, out: bigint): number {
  if (out === 0n) return Infinity;
  return Number((usdcIn * 10n ** 12n * 10n ** 8n) / out) / 1e8;
}

/** How much worse (positive) or better (negative) for the buyer an execution was than the oracle, in bps. */
export function bpsVsOracle(out: bigint, oracle: bigint): number {
  return Number(((oracle - out) * 1_000_000n) / oracle) / 100;
}

/** TickMath.getTickAtSqrtPrice: the greatest tick whose sqrt price is at or below `sqrtPriceX96`. */
export function getTickAtSqrtPrice(sqrtPriceX96: bigint): number {
  if (sqrtPriceX96 < getSqrtPriceAtTick(MIN_TICK) || sqrtPriceX96 >= getSqrtPriceAtTick(MAX_TICK)) throw new Error("sqrt price out of range");
  let lo = MIN_TICK;
  let hi = MAX_TICK;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (getSqrtPriceAtTick(mid) <= sqrtPriceX96) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The seed range, from Chainlink, never from the pool alone: the pool id is public, so anyone can initialize it
 *  first, or move the price of the still-empty pool for free, before the mint. Refuses a pool more than
 *  `maxDriftTicks` from Chainlink (100 ticks is about 1%). The top is the lower of the two ticks, so the range is at or
 *  below the pool's price and holds only WETH9 (0 USDC). With amount0Max = 0 in the mint, a price moved between this
 *  check and the mint either leaves the range below it (the WETH is still sold only at range prices, near Chainlink)
 *  or makes the mint revert (the range would need USDC). */
export function seedRange(chainlinkTick: number, poolTick: number, range: number, maxDriftTicks: number): { tickLower: number; tickUpper: number } {
  const drift = poolTick - chainlinkTick;
  if (Math.abs(drift) > maxDriftTicks)
    throw new Error(
      `the pool is at tick ${poolTick}, ${drift} ticks from Chainlink's ${chainlinkTick} (limit ${maxDriftTicks}): refusing to seed. ` +
        "Someone may have initialized it or moved its empty price; seeding here would sell the WETH at that price.",
    );
  const tickUpper = Math.min(chainlinkTick, poolTick);
  return { tickLower: tickUpper - range, tickUpper };
}
