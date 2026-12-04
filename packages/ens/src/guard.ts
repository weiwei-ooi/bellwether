// Buyer guard (docs/spec/ens-layer.md §5). A buyer agent reads the seller's ENS name live through the
// Universal Resolver before it pays, and refuses when:
//   - the name is not a direct subname of bellwether.eth, or its records do not come from the resolver
//     bellwether.eth registers for it (the Bellwether-managed one; review F1), or
//   - ENS cannot be read, or a Bellwether record is missing or malformed (fail closed; review F5), or
//   - the court-measured harm rate is above maxHarmRate (with at least minCases ruled cases, or any fail-safe
//     epoch; review F8), or
//   - the x402 PaymentRequirements.payTo is not the name's address record (ENSIP-11 coin type for the
//     requirement's chain), or
//   - the requirement's asset is not in the name's ENSIP-31 payment-preference.
// Otherwise it pays through the stock @x402/fetch client.
import { wrapFetchWithPayment, x402Client, x402HTTPClient, type PaymentRequired, type PaymentRequirements } from "@x402/fetch";
import { encodePaymentRequiredHeader, MAX_CONTROL_PLANE_RESPONSE_BYTES, readLimitedText } from "@x402/core/http";
import type { Address, Hex, PublicClient } from "viem";
import { getAddress, isAddress } from "viem";
import { normalize } from "viem/ens";
import { ensClient } from "./clients.js";
import { decodeInteropAddresses, universalResolverReader, type EnsReader, type InteropAddress } from "./resolve.js";
import { ARB_SEPOLIA_COIN_TYPE } from "./record.js";

export type SellerProfile = {
  name: string;
  /** Address record for coin type `coinType` (the vault: x402 payTo). */
  payee: Address | null;
  coinType: bigint;
  /** Parsed eth.bellwether.harm-rate; null before any ruled epoch ("n/a") or when missing. */
  harmRate: number | null;
  ci95: string | null;
  cases: number;
  epochs: number;
  /** eth.bellwether.failsafe-epochs (Expired / Equivocation / all-refused epochs, counted 1/1). */
  failsafeEpochs: number;
  /** The three records checkRecord validates, as read (null = missing). */
  raw: { harmRate: string | null; cases: string | null; failsafeEpochs: string | null };
  /** The resolver the records were read from (= the one bellwether.eth registers for this label). */
  resolver: Address | null;
  /** USDC, as written ("1.20"). */
  refunded: string | null;
  sales: number;
  lastCase: string | null;
  source: string | null;
  updated: string | null;
  vault: string | null;
  /** agent-endpoint[x402] (ENSIP-26), falling back to agent-endpoint[web]. */
  endpoint: string | null;
  context: string | null;
  paymentPreference: InteropAddress[];
};

/** ENSIP-11: EVM chain id → coin type (0x80000000 | chainId); mainnet uses 60. */
export const coinTypeForChain = (chainId: number | bigint) => (BigInt(chainId) === 1n ? 60n : 0x80000000n | BigInt(chainId));

const toInt = (s: string | null) => (s && /^\d+$/.test(s) ? Number(s) : 0);
function toRate(s: string | null): number | null {
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return null;
  const v = Number(s);
  return v >= 0 && v <= 1 ? v : null;
}

export const DEFAULT_PARENT = "bellwether.eth";

/** `name` normalized, if it is exactly `<label>.<parent>` with a plain [a-z0-9-] label; else null. */
export function sellerLabel(name: string, parent = DEFAULT_PARENT): string | null {
  let n: string;
  try {
    n = normalize(name);
  } catch {
    return null;
  }
  const p = normalize(parent);
  if (!n.endsWith(`.${p}`)) return null;
  const label = n.slice(0, -(p.length + 1));
  return /^[a-z0-9-]+$/.test(label) ? label : null;
}

/**
 * Reads a seller's Bellwether profile through the Universal Resolver. Throws GuardRefusal("untrusted-name")
 * unless `name` is a direct subname of `parent` whose records come from the resolver `parent` registers for
 * it; any read error propagates (never turned into "no record").
 */
export async function resolveSeller(
  name: string,
  opts: { reader?: EnsReader; client?: PublicClient; coinType?: bigint; parent?: string } = {},
): Promise<SellerProfile> {
  const parent = opts.parent ?? DEFAULT_PARENT;
  const label = sellerLabel(name, parent);
  if (!label) throw new GuardRefusal(name, "untrusted-name", `not a direct subname of ${parent}`);
  const reader = opts.reader ?? universalResolverReader(opts.client ?? ensClient("sepolia"));
  const coinType = opts.coinType ?? ARB_SEPOLIA_COIN_TYPE;
  const t = (k: string) => reader.text(name, k);
  const [payeeRaw, prefRaw, harm, ci, cases, epochs, refunded, sales, lastCase, source, updated, vault, x402ep, webEp, context, failsafe] =
    await Promise.all([
      reader.addr(name, coinType),
      reader.data(name, "payment-preference"),
      t("eth.bellwether.harm-rate"),
      t("eth.bellwether.harm-rate.ci95"),
      t("eth.bellwether.cases"),
      t("eth.bellwether.epochs"),
      t("eth.bellwether.refunded-usdc"),
      t("eth.bellwether.sales"),
      t("eth.bellwether.last-case"),
      t("eth.bellwether.source"),
      t("eth.bellwether.updated"),
      t("eth.bellwether.vault"),
      t("agent-endpoint[x402]"),
      t("agent-endpoint[web]"),
      t("agent-context"),
      t("eth.bellwether.failsafe-epochs"),
    ]);
  // Who wrote these records: the resolver the UR used must be the one bellwether.eth registers for the label
  // (a seller-controlled sub-registry or resolver could otherwise serve a forged record; review F1).
  const [used, registered] = await Promise.all([reader.resolverOf(name), reader.registeredResolver(parent, label)]);
  if (!used || !registered || used.toLowerCase() !== registered.toLowerCase())
    throw new GuardRefusal(name, "untrusted-name", `records come from resolver ${used ?? "none"}, but ${parent} registers ${registered ?? "none"} for "${label}"`);
  let paymentPreference: InteropAddress[] = [];
  if (prefRaw) {
    try {
      paymentPreference = decodeInteropAddresses(prefRaw);
    } catch {
      paymentPreference = []; // malformed preference = no accepted asset: the guard refuses
    }
  }
  return {
    name,
    payee: payeeRaw && payeeRaw.length === 42 && isAddress(payeeRaw, { strict: false }) ? getAddress(payeeRaw) : null,
    coinType,
    harmRate: toRate(harm),
    ci95: ci,
    cases: toInt(cases),
    epochs: toInt(epochs),
    failsafeEpochs: toInt(failsafe),
    raw: { harmRate: harm, cases, failsafeEpochs: failsafe },
    resolver: getAddress(used),
    refunded,
    sales: toInt(sales),
    lastCase,
    source,
    updated,
    vault,
    endpoint: x402ep ?? webEp,
    context,
    paymentPreference,
  };
}

// ---------------------------------------------------------------- checks

export type GuardPolicy = {
  /** Refuse when the harm rate is above this (0..1). */
  maxHarmRate: number;
  /** The harm-rate rule applies only once the seller has at least this many ruled cases (default 1). */
  minCases?: number;
  /** Final audit: each fail-safe epoch is counted as this many liable cases (default 5, the class vaults' k), not
   *  1/1, so a seller cannot dilute a k/k liable court epoch by proving its own equivocation. */
  failsafeWeight?: number;
};

export const DEFAULT_FAILSAFE_WEIGHT = 5;
/** The rate the guard compares with its max: the published rate with each fail-safe epoch re-weighted from 1/1 to
 *  w/w. rate × decided is an upper bound on liable (the record's rate is rounded up). */
export function guardRate(rate: number, cases: number, failsafeEpochs: number, w: number = DEFAULT_FAILSAFE_WEIGHT): number {
  if (failsafeEpochs <= 0 || w <= 1) return rate;
  const decided = cases + failsafeEpochs;
  const extra = (w - 1) * failsafeEpochs;
  return Math.min(1, (Math.min(decided, rate * decided) + extra) / (decided + extra));
}

export type GuardReason =
  | "untrusted-name"
  | "ens-unavailable"
  | "bad-record"
  | "harm-rate"
  | "no-payee"
  | "pay-to"
  | "asset"
  | "no-acceptable-requirement";

export class GuardRefusal extends Error {
  constructor(
    readonly seller: string,
    readonly reason: GuardReason,
    message: string,
    readonly profile?: SellerProfile,
  ) {
    super(`refused ${seller}: ${message}`);
    this.name = "GuardRefusal";
  }
}

/** A Bellwether-managed name with a payee always carries a harm rate ("n/a" only with 0 cases), an integer
 *  case count and an integer fail-safe count; anything else is refused rather than read as "no history". */
export function checkRecord(p: SellerProfile): void {
  if (!p.payee) return; // refused as no-payee
  const bad = (m: string) => new GuardRefusal(p.name, "bad-record", m, p);
  const { harmRate, cases, failsafeEpochs } = p.raw;
  if (cases === null || !/^\d+$/.test(cases)) throw bad(`eth.bellwether.cases is ${cases === null ? "missing" : `"${cases}"`}`);
  if (failsafeEpochs === null || !/^\d+$/.test(failsafeEpochs))
    throw bad(`eth.bellwether.failsafe-epochs is ${failsafeEpochs === null ? "missing" : `"${failsafeEpochs}"`}`);
  if (harmRate === "n/a") {
    if (p.cases > 0 || p.failsafeEpochs > 0) throw bad(`harm rate "n/a" with ${p.cases} cases`);
  } else if (p.harmRate === null) throw bad(`eth.bellwether.harm-rate is ${harmRate === null ? "missing" : `"${harmRate}"`}`);
}

/** The pre-request check: harm rate against policy. Applies once the seller has minCases ruled cases, or any
 *  fail-safe epoch (an expired-only seller must not slip under minCases). Throws GuardRefusal. */
export function checkHarmRate(p: SellerProfile, policy: GuardPolicy): void {
  const minCases = policy.minCases ?? 1;
  const eff = p.harmRate === null ? null : guardRate(p.harmRate, p.cases, p.failsafeEpochs, policy.failsafeWeight);
  if (eff !== null && p.harmRate !== null && (p.cases >= minCases || p.failsafeEpochs > 0) && eff > policy.maxHarmRate)
    throw new GuardRefusal(
      p.name,
      "harm-rate",
      `court-measured harm rate ${p.harmRate.toFixed(2)} (95% CI ${p.ci95 ?? "?"}, ${p.cases} cases` +
        `${p.failsafeEpochs ? `, ${p.failsafeEpochs} fail-safe epochs, ${eff.toFixed(2)} with each fail-safe counted as ${policy.failsafeWeight ?? DEFAULT_FAILSAFE_WEIGHT} not-as-promised cases` : ""}) > max ${policy.maxHarmRate}`,
      p,
    );
}

/** Network "eip155:<id>" → chain id, else null. */
const evmChainId = (network: string) => {
  const m = /^eip155:(\d+)$/.exec(network);
  return m ? BigInt(m[1]) : null;
};

/** Why one requirement is unacceptable for this seller, or null if it is fine. */
export function requirementProblem(p: SellerProfile, r: PaymentRequirements): { reason: "no-payee" | "pay-to" | "asset"; message: string } | null {
  const chainId = evmChainId(r.network);
  if (chainId === null) return { reason: "asset", message: `network ${r.network} is not an EVM chain in payment-preference` };
  if (coinTypeForChain(chainId) !== p.coinType)
    return { reason: "pay-to", message: `requirement is on ${r.network}, but the name's payee is read for coin type ${p.coinType}` };
  if (!p.payee) return { reason: "no-payee", message: `no address record (coin type ${p.coinType})` };
  if (!isAddress(r.payTo, { strict: false }) || getAddress(r.payTo) !== p.payee)
    return { reason: "pay-to", message: `payTo ${r.payTo} != ENS address record ${p.payee}` };
  const ok = p.paymentPreference.some(
    (a) => a.chainType === 0 && a.chainId === chainId && isAddress(r.asset, { strict: false }) && a.address.toLowerCase() === r.asset.toLowerCase(),
  );
  if (!ok) return { reason: "asset", message: `asset ${r.asset} on ${r.network} is not in payment-preference` };
  return null;
}

/** Keeps the acceptable requirements; throws GuardRefusal (with the first problem) when none is left. */
export function filterRequirements(p: SellerProfile, pr: PaymentRequired): PaymentRequired {
  const problems: { reason: "no-payee" | "pay-to" | "asset"; message: string }[] = [];
  const accepts = pr.accepts.filter((r) => {
    const why = requirementProblem(p, r);
    if (why) problems.push(why);
    return !why;
  });
  if (accepts.length === 0) {
    const first = problems[0];
    throw new GuardRefusal(p.name, first?.reason ?? "no-acceptable-requirement", first?.message ?? "no payment requirements offered", p);
  }
  return { ...pr, accepts };
}

// ---------------------------------------------------------------- guarded fetch

export type GuardedFetchOptions = GuardPolicy & {
  /** Configured x402 client (schemes registered), as for wrapFetchWithPayment. */
  client: x402Client | x402HTTPClient;
  fetch?: typeof globalThis.fetch;
  reader?: EnsReader;
  ensClient?: PublicClient;
  /** The only parent whose direct subnames are trusted (default bellwether.eth). */
  parent?: string;
  /** Receives the resolved profile before anything is requested (logging, UI). */
  onProfile?: (p: SellerProfile) => void;
  init?: RequestInit;
};

/**
 * fetch(url) paying through the stock @x402/fetch wrapper, guarded by the seller's ENS record:
 * 1. resolves `name` (Universal Resolver), checks it is a Bellwether-managed name with a complete record, and
 *    refuses on harm rate before any request; if ENS cannot be read it refuses (fails closed);
 * 2. on the 402, drops every PaymentRequirements whose payTo/asset the name does not vouch for, and refuses
 *    if none is left, so the x402 client can only ever sign a payment to the ENS payee in a preferred asset.
 * Throws GuardRefusal on refusal; nothing is signed in that case.
 */
export async function guardedFetch(name: string, url: string | URL, opts: GuardedFetchOptions): Promise<Response> {
  let profile: SellerProfile;
  try {
    profile = await resolveSeller(name, { reader: opts.reader, client: opts.ensClient, parent: opts.parent });
  } catch (e) {
    if (e instanceof GuardRefusal) throw e;
    throw new GuardRefusal(name, "ens-unavailable", `could not read the ENS record: ${(e as Error).message?.split("\n")[0]}`);
  }
  opts.onProfile?.(profile);
  checkRecord(profile);
  checkHarmRate(profile, opts);
  if (!profile.payee) throw new GuardRefusal(name, "no-payee", `no address record (coin type ${profile.coinType})`, profile);

  const base = opts.fetch ?? globalThis.fetch;
  const http = opts.client instanceof x402HTTPClient ? opts.client : new x402HTTPClient(opts.client);
  // Inner fetch: passes everything through, except that a 402 is re-issued with only the acceptable
  // requirements (PAYMENT-REQUIRED header, v2) — or turned into a refusal.
  const filtering: typeof globalThis.fetch = async (input, init) => {
    const res = await base(input as any, init);
    if (res.status !== 402) return res;
    const text = await readLimitedText(res, MAX_CONTROL_PLANE_RESPONSE_BYTES);
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON */
    }
    let pr: PaymentRequired;
    try {
      pr = http.getPaymentRequiredResponse((h) => res.headers.get(h), body);
    } catch {
      return new Response(text, { status: 402, statusText: res.statusText, headers: res.headers }); // let x402 report it
    }
    const allowed = filterRequirements(profile, pr);
    const headers = new Headers(res.headers);
    if (headers.has("PAYMENT-REQUIRED")) headers.set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(allowed));
    const outBody = !headers.has("PAYMENT-REQUIRED") && body && typeof body === "object" ? JSON.stringify(allowed) : text;
    return new Response(outBody, { status: 402, statusText: res.statusText, headers });
  };
  return wrapFetchWithPayment(filtering, opts.client)(url, opts.init);
}
