// "What a buyer agent sees": a pure mirror of the pre-payment checks in packages/ens/src/guard.ts
// (checkRecord + checkHarmRate + no-payee). The payTo/asset checks happen on the 402 and are not simulated here.

export type GuardInput = {
  /** Raw text records as read (null = missing). */
  raw: { harmRate: string | null; cases: string | null; failsafeEpochs: string | null };
  payee: string | null;
  /** True when the records come from the resolver bellwether.eth registers for the label. */
  trustedResolver: boolean;
};

export type GuardPolicy = { maxHarmRate: number; minCases?: number; failsafeWeight?: number };

/** Mirror of packages/ens guardRate (final audit): each fail-safe epoch counts as w liable cases (default 5). */
export function guardRate(rate: number, cases: number, failsafeEpochs: number, w = 5): number {
  if (failsafeEpochs <= 0 || w <= 1) return rate;
  const decided = cases + failsafeEpochs;
  const extra = (w - 1) * failsafeEpochs;
  return Math.min(1, (Math.min(decided, rate * decided) + extra) / (decided + extra));
}

export type GuardDecision =
  | { action: "pay"; reason: "ok" | "below-min-cases" | "no-history"; message: string }
  | { action: "refuse"; reason: "untrusted-name" | "bad-record" | "harm-rate" | "no-payee"; message: string };

const toInt = (s: string | null) => (s && /^\d+$/.test(s) ? Number(s) : 0);
export function toRate(s: string | null): number | null {
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return null;
  const v = Number(s);
  return v >= 0 && v <= 1 ? v : null;
}

export function guardDecision(g: GuardInput, policy: GuardPolicy): GuardDecision {
  const minCases = policy.minCases ?? 1;
  if (!g.trustedResolver) return { action: "refuse", reason: "untrusted-name", message: "records do not come from the resolver bellwether.eth registers for this name" };
  const { harmRate, cases, failsafeEpochs } = g.raw;
  if (g.payee) {
    if (cases === null || !/^\d+$/.test(cases)) return { action: "refuse", reason: "bad-record", message: `eth.bellwether.cases is ${cases === null ? "missing" : `"${cases}"`}` };
    if (failsafeEpochs === null || !/^\d+$/.test(failsafeEpochs))
      return { action: "refuse", reason: "bad-record", message: `eth.bellwether.failsafe-epochs is ${failsafeEpochs === null ? "missing" : `"${failsafeEpochs}"`}` };
    if (harmRate === "n/a") {
      if (toInt(cases) > 0 || toInt(failsafeEpochs) > 0) return { action: "refuse", reason: "bad-record", message: `harm rate "n/a" with ${toInt(cases)} cases` };
    } else if (toRate(harmRate) === null)
      return { action: "refuse", reason: "bad-record", message: `eth.bellwether.harm-rate is ${harmRate === null ? "missing" : `"${harmRate}"`}` };
  }
  const rate = toRate(harmRate);
  const n = toInt(cases);
  const fs = toInt(failsafeEpochs);
  const eff = rate === null ? null : guardRate(rate, n, fs, policy.failsafeWeight);
  if (eff !== null && rate !== null && (n >= minCases || fs > 0) && eff > policy.maxHarmRate)
    return {
      action: "refuse",
      reason: "harm-rate",
      message: `court-measured harm rate ${rate.toFixed(2)} (${n} ${n === 1 ? "case" : "cases"}${fs ? `, ${fs} fail-safe epochs; ${eff.toFixed(2)} with each fail-safe counted as ${policy.failsafeWeight ?? 5} not-as-promised cases` : ""}) is above the maximum of ${policy.maxHarmRate.toFixed(2)} it is set to`,
    };
  if (!g.payee) return { action: "refuse", reason: "no-payee", message: "no address record for Arbitrum Sepolia (coin type 2147905262)" };
  if (rate === null) return { action: "pay", reason: "no-history", message: "no court cases ruled yet, so there is no harm rate to check; it pays, but only to the seller's vault, the address on its ENS record" };
  if (n < minCases && fs === 0)
    return { action: "pay", reason: "below-min-cases", message: `only ${n} ruled ${n === 1 ? "case" : "cases"}, fewer than the minimum of ${minCases} it is set to require, so the harm-rate limit does not apply yet` };
  return { action: "pay", reason: "ok", message: `harm rate ${(eff ?? rate).toFixed(2)} is at or below the maximum of ${policy.maxHarmRate.toFixed(2)} it is set to, so it pays the seller's vault, the address on its ENS record` };
}
