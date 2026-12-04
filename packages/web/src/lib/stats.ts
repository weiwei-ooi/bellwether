// Pure statistics and money math. Rounding mirrors packages/ens/src/record.ts (and BellwetherENSWriter), so the
// dashboard shows the same "0.40, 95% CI 0.11-0.77" that sage.bellwether.eth carries.

/** Two-sided 95% normal quantile. */
export const Z95 = 1.959963984540054;

/** Wilson score interval for x successes in n trials. n = 0 gives [0, 1]. */
export function wilson(x: number, n: number, z = Z95): { lo: number; hi: number } {
  if (!Number.isInteger(x) || !Number.isInteger(n) || x < 0 || n < 0 || x > n) throw new Error(`wilson: bad counts ${x}/${n}`);
  if (n === 0) return { lo: 0, hi: 1 };
  const p = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

/** ceil(10000 × liable / decided), 0 when decided = 0 (exact integer math, as the ENS writer). */
export const harmRateBpsOf = (liable: number, decided: number) =>
  decided === 0 ? 0 : Number((BigInt(liable) * 10000n + BigInt(decided) - 1n) / BigInt(decided));

const hundredths = (h: number) => `${Math.floor(h / 100)}.${String(h % 100).padStart(2, "0")}`;
/** 4000 -> "0.40", 3334 -> "0.34": round UP to hundredths (rate, CI upper bound). */
export const bpsCeil = (bps: number) => hundredths(Math.floor((bps + 99) / 100));
/** 1176 -> "0.11": round DOWN to hundredths (CI lower bound). */
export const bpsFloor = (bps: number) => hundredths(Math.floor(bps / 100));

export type HarmRate = {
  liable: number;
  decided: number;
  /** Exact r̂ as a float (for drawing). */
  rate: number;
  bps: number;
  /** Wilson bounds in bps, rounded outward and clamped around the rate (record.ts). */
  ciLowBps: number;
  ciHighBps: number;
  /** "0.40" */
  rateText: string;
  /** "0.11-0.77" */
  ciText: string;
  /** Exact float bounds for drawing. */
  lo: number;
  hi: number;
};

export function harmRate(liable: number, decided: number): HarmRate {
  const { lo, hi } = wilson(liable, decided);
  const bps = harmRateBpsOf(liable, decided);
  const ciLowBps = Math.min(bps, Math.max(0, Math.floor(lo * 10000 + 1e-9)));
  const ciHighBps = Math.max(bps, Math.min(10000, Math.ceil(hi * 10000 - 1e-9)));
  return {
    liable,
    decided,
    rate: decided === 0 ? 0 : liable / decided,
    bps,
    ciLowBps,
    ciHighBps,
    rateText: decided === 0 ? "n/a" : bpsCeil(bps),
    ciText: `${bpsFloor(ciLowBps)}-${bpsCeil(ciHighBps)}`,
    lo,
    hi,
  };
}

/** The vault's per-sale refund: amount × liable / decided, multiply first, floor (BellwetherVault.distribute). */
export function refundFor(amount: bigint, liable: number, decided: number): bigint {
  if (decided === 0) return 0n;
  return (amount * BigInt(liable)) / BigInt(decided);
}

/** "40%" / "33.3%" / "100%": the share of what each buyer paid that comes back. */
export function percentText(liable: number, decided: number): string {
  if (decided === 0) return "0%";
  const p = (liable * 100) / decided;
  return Number.isInteger(p) ? `${p}%` : `${p.toFixed(1)}%`;
}

/** USDC base units (6 dp) to "1.20" / "0.008" (at least two decimals, no trailing zeros beyond). */
export function formatUsdc(micro: bigint): string {
  const neg = micro < 0n;
  const m = neg ? -micro : micro;
  const i = m / 1_000_000n;
  let f = (m % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  if (f.length < 2) f = f.padEnd(2, "0");
  return `${neg ? "-" : ""}${i}.${f}`;
}

/** The harm rate as the epoch page shows it next to the refund: two decimals when they hold it exactly (2/5 ->
 *  "0.40"), else three (1/3 -> "0.333"), so it reads like the refund share (33.3%). `stored` is the record's value,
 *  rounded up to hundredths (1/3 -> "0.34"); `exact` says whether the two agree. */
export function shownRate(liable: number, decided: number): { text: string; stored: string; exact: boolean } {
  const stored = harmRate(liable, decided).rateText;
  if (decided === 0) return { text: stored, stored, exact: true };
  const exact = (liable * 100) % decided === 0;
  return { text: exact ? stored : (liable / decided).toFixed(3), stored, exact };
}

/** The vault's MAX_SAMPLE (BellwetherVault.sol): no epoch can draw more cases than this. */
export const BREAK_EVEN_MAX_K = 32;

/** Court cost as a share of an epoch's revenue: k cases x fee (ETH) x ETH price, over sales x price. And the epoch
 *  revenue (and sales) at which the court costs `targetPct` of it. Inputs as numbers (an illustration, not money). */
export function breakEven(o: { k: number; feeEth: number; ethUsd: number; pricePerSale: number; targetPct: number }): { courtUsd: number; revenueUsd: number; sales: number } | null {
  const { k, feeEth, ethUsd, pricePerSale, targetPct } = o;
  if (![k, feeEth, ethUsd, pricePerSale, targetPct].every((x) => Number.isFinite(x) && x > 0)) return null;
  // k: whole cases, at most the vault's MAX_SAMPLE (BellwetherVault.sol); a share above 100% means nothing here.
  if (!Number.isInteger(k) || k > BREAK_EVEN_MAX_K || targetPct > 100) return null;
  const courtUsd = k * feeEth * ethUsd;
  const revenueUsd = courtUsd / (targetPct / 100);
  const sales = Math.ceil(revenueUsd / pricePerSale - 1e-9);
  // Absurd inputs (1e308 ETH, a 1e-300 price) would print Infinity or a 300-digit number: refuse them instead.
  if (![courtUsd, revenueUsd, sales].every((x) => Number.isFinite(x) && x < 1e12)) return null;
  return { courtUsd, revenueUsd, sales };
}
