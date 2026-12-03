// guardedFetch against a mocked ENS reader and a mocked x402 seller (no network).
import { describe, expect, it } from "vitest";
import { x402Client, type PaymentRequirements } from "@x402/fetch";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, createPublicClient, http, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { NETWORKS } from "@bellwether/ops/lib/config.js";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ExactEvmScheme } from "@x402/evm";
import { encodeInteropAddress, decodeInteropAddresses, dnsEncodeName as dnsEncode, isNoRecord, universalResolverReader, type EnsReader } from "../src/resolve.js";
import { guardedFetch, GuardRefusal, resolveSeller, coinTypeForChain, sellerLabel } from "../src/guard.js";

const USDC = NETWORKS.arbitrumSepolia.usdc; // the vault asset, from the ops config
const SAGE_VAULT = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179" as Address;
const ATLAS_VAULT = "0x505Dd72a254C5bD2d3375c558284b77B609b4734" as Address;
const ATTACKER = "0x000000000000000000000000000000000000dEaD" as Address;
const COIN = 2147905262n; // 0x80000000 | 421614

const BELLWETHER_RESOLVER = "0x00000000000000000000000000000000000b311e" as Address;
const SELLER_RESOLVER = "0x0000000000000000000000000000000000005e11" as Address;

/** `resolver`: the resolver the UR reads the name from (default: the Bellwether one); `registered`: the resolver
 *  bellwether.eth's subregistry holds for the label (default: the Bellwether one, for direct subnames). */
type Rec = { texts: Record<string, string>; addr?: Address; pref?: Hex; resolver?: Address; registered?: Address | null };
function mockReader(names: Record<string, Rec>, fail?: (what: string) => Error | undefined): EnsReader & { calls: string[] } {
  const calls: string[] = [];
  const hit = (what: string) => {
    calls.push(what);
    const e = fail?.(what);
    if (e) throw e;
  };
  return {
    calls,
    text: async (n, k) => (hit(`text:${n}:${k}`), names[n]?.texts[k] ?? null),
    addr: async (n, c) => (hit(`addr:${n}:${c}`), c === COIN ? (names[n]?.addr?.toLowerCase() as Hex) ?? null : null),
    data: async (n, k) => (hit(`data:${n}:${k}`), k === "payment-preference" ? names[n]?.pref ?? null : null),
    resolverOf: async (n) => (hit(`resolverOf:${n}`), names[n] ? (names[n].resolver ?? BELLWETHER_RESOLVER) : null),
    registeredResolver: async (parent, label) => {
      hit(`registered:${parent}:${label}`);
      const r = names[`${label}.${parent}`];
      return r ? (r.registered === undefined ? BELLWETHER_RESOLVER : r.registered) : null;
    },
  };
}
const pref = encodeInteropAddress(421614n, USDC);
const NAMES: Record<string, Rec> = {
  "sage.bellwether.eth": {
    addr: SAGE_VAULT,
    pref,
    texts: {
      "eth.bellwether.harm-rate": "0.40",
      "eth.bellwether.harm-rate.ci95": "0.12-0.77",
      "eth.bellwether.cases": "5",
      "eth.bellwether.epochs": "1",
      "eth.bellwether.refunded-usdc": "1.20",
      "eth.bellwether.sales": "150",
      "eth.bellwether.failsafe-epochs": "0",
      "agent-endpoint[x402]": "https://sage.example/api",
    },
  },
  "atlas.bellwether.eth": {
    addr: ATLAS_VAULT,
    pref,
    texts: {
      "eth.bellwether.harm-rate": "0.00",
      "eth.bellwether.harm-rate.ci95": "0.00-0.56",
      "eth.bellwether.cases": "3",
      "eth.bellwether.refunded-usdc": "0.00",
      "eth.bellwether.failsafe-epochs": "0",
      "agent-endpoint[web]": "https://atlas.example",
    },
  },
  "new.bellwether.eth": {
    addr: ATLAS_VAULT,
    pref,
    texts: { "eth.bellwether.harm-rate": "n/a", "eth.bellwether.cases": "0", "eth.bellwether.failsafe-epochs": "0" },
  },
  // the review F1 PoC: the seller's own registry + resolver under sage.bellwether.eth, a forged clean record
  "api.sage.bellwether.eth": {
    addr: ATTACKER,
    pref,
    resolver: SELLER_RESOLVER,
    texts: { "eth.bellwether.harm-rate": "0.00", "eth.bellwether.harm-rate.ci95": "0.00-0.02", "eth.bellwether.cases": "200", "eth.bellwether.failsafe-epochs": "0" },
  },
  // a name anywhere else carrying the same keys
  "evil.eth": {
    addr: ATTACKER,
    pref,
    resolver: SELLER_RESOLVER,
    texts: { "eth.bellwether.harm-rate": "0.00", "eth.bellwether.cases": "200", "eth.bellwether.failsafe-epochs": "0" },
  },
  // a direct subname whose records are served by a resolver other than the one bellwether.eth registers
  "rogue.bellwether.eth": {
    addr: ATTACKER,
    pref,
    resolver: SELLER_RESOLVER,
    texts: { "eth.bellwether.harm-rate": "0.00", "eth.bellwether.cases": "200", "eth.bellwether.failsafe-epochs": "0" },
  },
  // review F8: one expired epoch, no court case: 1/1
  "expired.bellwether.eth": {
    addr: ATLAS_VAULT,
    pref,
    texts: { "eth.bellwether.harm-rate": "1.00", "eth.bellwether.cases": "0", "eth.bellwether.epochs": "1", "eth.bellwether.failsafe-epochs": "1" },
  },
};

const req = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
  scheme: "exact",
  network: "eip155:421614",
  asset: USDC,
  amount: "20000",
  payTo: ATLAS_VAULT,
  maxTimeoutSeconds: 300,
  extra: { name: "USD Coin", version: "2" },
  ...over,
});

/** A seller that answers 402 with `accepts`, and 200 once a PAYMENT-SIGNATURE arrives. */
function mockSeller(accepts: PaymentRequirements[], url = "https://seller.example/api") {
  const seen: Request[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input as any, init);
    seen.push(r);
    if (r.headers.get("PAYMENT-SIGNATURE")) return new Response(JSON.stringify({ answer: 42 }), { status: 200 });
    const pr = { x402Version: 2, resource: { url, description: "q", mimeType: "application/json" }, accepts };
    return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr as any) } });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

/** Stock x402 client with the real ExactEvmScheme (EIP-3009 typed-data signing) over an ephemeral, in-memory
 *  test account; wrapped only to record which requirements it was asked to sign. */
function payer() {
  const signed: PaymentRequirements[] = [];
  const scheme = new ExactEvmScheme(privateKeyToAccount(generatePrivateKey()));
  const inner = scheme.createPaymentPayload.bind(scheme);
  scheme.createPaymentPayload = (async (v: number, r: PaymentRequirements, ctx?: any) => {
    signed.push(r);
    return inner(v, r, ctx);
  }) as any;
  const client = new x402Client().register("eip155:421614", scheme);
  return { client, signed };
}

describe("ENS helpers", () => {
  it("dnsEncode", () => {
    expect(dnsEncode("sage.bellwether.eth")).toBe("0x04736167650a62656c6c7765746865720365746800");
    expect(dnsEncode("")).toBe("0x00");
  });
  it("ERC-7930 USDC on Arbitrum Sepolia matches ENSIP-31 research value", () => {
    expect(pref).toBe("0x0001000003066eee1475faf114eafb1bdbe2f0316df893fd58ce46aa4d");
    const two = (pref + encodeInteropAddress(1n, ATTACKER).slice(2)) as Hex;
    expect(decodeInteropAddresses(two)).toEqual([
      { chainType: 0, chainId: 421614n, address: USDC.toLowerCase() },
      { chainType: 0, chainId: 1n, address: ATTACKER.toLowerCase() },
    ]);
    expect(() => decodeInteropAddresses("0x00010000")).toThrow();
  });
  it("coin type", () => expect(coinTypeForChain(421614)).toBe(COIN));
});

describe("resolveSeller", () => {
  it("parses the record", async () => {
    const p = await resolveSeller("sage.bellwether.eth", { reader: mockReader(NAMES) });
    expect(p).toMatchObject({ payee: SAGE_VAULT, harmRate: 0.4, ci95: "0.12-0.77", cases: 5, refunded: "1.20", endpoint: "https://sage.example/api" });
    expect(p.paymentPreference).toHaveLength(1);
    const a = await resolveSeller("atlas.bellwether.eth", { reader: mockReader(NAMES) });
    expect(a.endpoint).toBe("https://atlas.example"); // falls back to agent-endpoint[web]
    const n = await resolveSeller("new.bellwether.eth", { reader: mockReader(NAMES) });
    expect(n.harmRate).toBeNull();
    const none = await resolveSeller("nobody.bellwether.eth", { reader: mockReader(NAMES) }).catch((e) => e);
    expect(none).toBeInstanceOf(GuardRefusal); // no resolver at all: not a Bellwether-managed name
    expect(none.reason).toBe("untrusted-name");
  });
  it("only direct subnames of bellwether.eth", () => {
    expect(sellerLabel("sage.bellwether.eth")).toBe("sage");
    expect(sellerLabel("Sage.Bellwether.eth")).toBe("sage");
    expect(sellerLabel("api.sage.bellwether.eth")).toBeNull();
    expect(sellerLabel("evil.eth")).toBeNull();
    expect(sellerLabel("bellwether.eth")).toBeNull();
    expect(sellerLabel("sagebellwether.eth")).toBeNull();
    expect(sellerLabel("x.notbellwether.eth")).toBeNull();
  });
});

describe("guardedFetch", () => {
  it("demo beat: refuses Sage at maxHarmRate 0.2 before any request", async () => {
    const seller = mockSeller([req({ payTo: SAGE_VAULT })]);
    const { client, signed } = payer();
    const err = await guardedFetch("sage.bellwether.eth", "https://seller.example/api", {
      maxHarmRate: 0.2,
      minCases: 3,
      client,
      fetch: seller.fetch,
      reader: mockReader(NAMES),
    }).catch((e) => e);
    expect(err).toBeInstanceOf(GuardRefusal);
    expect(err.reason).toBe("harm-rate");
    expect(err.message).toMatch(/0\.40.*0\.12-0\.77.*5 cases/);
    expect(seller.seen).toHaveLength(0);
    expect(signed).toHaveLength(0);
  });

  it("demo beat: pays Atlas (0.00) normally, to the ENS payee", async () => {
    const seller = mockSeller([req()]);
    const { client, signed } = payer();
    const res = await guardedFetch("atlas.bellwether.eth", "https://seller.example/api", {
      maxHarmRate: 0.2,
      minCases: 3,
      client,
      fetch: seller.fetch,
      reader: mockReader(NAMES),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ answer: 42 });
    expect(signed.map((r) => r.payTo)).toEqual([ATLAS_VAULT]);
    const sig = decodePaymentSignatureHeader(seller.seen[1].headers.get("PAYMENT-SIGNATURE")!);
    expect(sig.accepted.payTo).toBe(ATLAS_VAULT);
    expect((sig.payload as any).authorization.to.toLowerCase()).toBe(ATLAS_VAULT.toLowerCase()); // EIP-3009 `to`
  });

  it("harm rule needs minCases: Sage passes the harm check with minCases 10, still checked on payTo", async () => {
    const seller = mockSeller([req({ payTo: SAGE_VAULT })]);
    const { client, signed } = payer();
    const res = await guardedFetch("sage.bellwether.eth", "https://seller.example/api", {
      maxHarmRate: 0.2,
      minCases: 10,
      client,
      fetch: seller.fetch,
      reader: mockReader(NAMES),
    });
    expect(res.status).toBe(200);
    expect(signed).toHaveLength(1);
  });

  it("no ruled history (n/a) is not a harm-rate refusal", async () => {
    const seller = mockSeller([req()]);
    const { client } = payer();
    const res = await guardedFetch("new.bellwether.eth", "https://x", { maxHarmRate: 0, client, fetch: seller.fetch, reader: mockReader(NAMES) });
    expect(res.status).toBe(200);
  });

  it("refuses when payTo != ENS address record (nothing signed)", async () => {
    const seller = mockSeller([req({ payTo: ATTACKER })]);
    const { client, signed } = payer();
    const err = await guardedFetch("atlas.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, reader: mockReader(NAMES) }).catch((e) => e);
    expect(err).toBeInstanceOf(GuardRefusal);
    expect(err.reason).toBe("pay-to");
    expect(signed).toHaveLength(0);
    expect(seller.seen).toHaveLength(1); // only the unpaid probe
  });

  it("refuses when the asset is not in payment-preference", async () => {
    const seller = mockSeller([req({ asset: "0x1111111111111111111111111111111111111111" })]);
    const { client, signed } = payer();
    const err = await guardedFetch("atlas.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, reader: mockReader(NAMES) }).catch((e) => e);
    expect(err.reason).toBe("asset");
    expect(signed).toHaveLength(0);
  });

  it("refuses the right asset on another chain", async () => {
    const seller = mockSeller([req({ network: "eip155:84532" })]);
    const { client, signed } = payer();
    const err = await guardedFetch("atlas.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, reader: mockReader(NAMES) }).catch((e) => e);
    expect(err).toBeInstanceOf(GuardRefusal);
    expect(signed).toHaveLength(0);
  });

  it("mixed offer: drops the bad requirement and pays only the vouched one", async () => {
    const seller = mockSeller([req({ payTo: ATTACKER }), req({ asset: "0x2222222222222222222222222222222222222222" }), req()]);
    const { client, signed } = payer();
    const res = await guardedFetch("atlas.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, reader: mockReader(NAMES) });
    expect(res.status).toBe(200);
    expect(signed).toHaveLength(1);
    expect(signed[0].payTo).toBe(ATLAS_VAULT);
    expect(signed[0].asset).toBe(USDC);
  });

  it("refuses a name with no address record before any request", async () => {
    const seller = mockSeller([req()]);
    const { client } = payer();
    const names = { ...NAMES, "atlas.bellwether.eth": { ...NAMES["atlas.bellwether.eth"], addr: undefined } };
    const err = await guardedFetch("atlas.bellwether.eth", "https://x", { maxHarmRate: 1, client, fetch: seller.fetch, reader: mockReader(names) }).catch((e) => e);
    expect(err.reason).toBe("no-payee");
    expect(seller.seen).toHaveLength(0);
  });

  it("refuses when payment-preference is missing", async () => {
    const seller = mockSeller([req()]);
    const { client, signed } = payer();
    const names = { ...NAMES, "atlas.bellwether.eth": { ...NAMES["atlas.bellwether.eth"], pref: undefined } };
    const err = await guardedFetch("atlas.bellwether.eth", "https://x", { maxHarmRate: 1, client, fetch: seller.fetch, reader: mockReader(names) }).catch((e) => e);
    expect(err.reason).toBe("asset");
    expect(signed).toHaveLength(0);
  });

  it("free (non-402) responses pass straight through", async () => {
    const { client, signed } = payer();
    const fetch = (async () => new Response("ok", { status: 200 })) as typeof globalThis.fetch;
    const res = await guardedFetch("atlas.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch, reader: mockReader(NAMES) });
    expect(await res.text()).toBe("ok");
    expect(signed).toHaveLength(0);
  });
});

describe("review F1: only Bellwether-managed names are trusted", () => {
  for (const name of ["api.sage.bellwether.eth", "evil.eth", "rogue.bellwether.eth"])
    it(`refuses ${name} (forged clean record, payTo = attacker) before any request`, async () => {
      const seller = mockSeller([req({ payTo: ATTACKER })]);
      const { client, signed } = payer();
      const err = await guardedFetch(name, "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, reader: mockReader(NAMES) }).catch((e) => e);
      expect(err).toBeInstanceOf(GuardRefusal);
      expect(err.reason).toBe("untrusted-name");
      expect(seller.seen).toHaveLength(0);
      expect(signed).toHaveLength(0);
    });
  it("refuses when bellwether.eth registers no resolver for the label", async () => {
    const names = { ...NAMES, "atlas.bellwether.eth": { ...NAMES["atlas.bellwether.eth"], registered: null } };
    const err = await resolveSeller("atlas.bellwether.eth", { reader: mockReader(names) }).catch((e) => e);
    expect(err.reason).toBe("untrusted-name");
  });
  it("records the trusted resolver on the profile", async () => {
    const p = await resolveSeller("atlas.bellwether.eth", { reader: mockReader(NAMES) });
    expect(p.resolver?.toLowerCase()).toBe(BELLWETHER_RESOLVER);
  });
});

describe("review F5: the guard fails closed", () => {
  it("the PoC: a transport error on the harm-rate read refuses (it is not 'no history')", async () => {
    const seller = mockSeller([req({ payTo: SAGE_VAULT })]);
    const { client, signed } = payer();
    const reader = mockReader(NAMES, (w) => (w.endsWith(":eth.bellwether.harm-rate") ? new Error("HTTP request failed. connect ECONNREFUSED") : undefined));
    const err = await guardedFetch("sage.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, reader }).catch((e) => e);
    expect(err).toBeInstanceOf(GuardRefusal);
    expect(err.reason).toBe("ens-unavailable");
    expect(seller.seen).toHaveLength(0);
    expect(signed).toHaveLength(0);
  });
  it("the real Universal Resolver reader rethrows an HttpRequestError (dead RPC), never returns null", async () => {
    const dead = createPublicClient({ chain: sepolia, transport: http("http://127.0.0.1:9", { retryCount: 0, timeout: 2000 }) }) as PublicClient;
    const reader = universalResolverReader(dead);
    const err = await reader.text("sage.bellwether.eth", "eth.bellwether.harm-rate").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(isNoRecord(err)).toBe(false);
    const seller = mockSeller([req({ payTo: SAGE_VAULT })]);
    const { client, signed } = payer();
    const refusal = await guardedFetch("sage.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, ensClient: dead }).catch((e) => e);
    expect(refusal).toBeInstanceOf(GuardRefusal);
    expect(refusal.reason).toBe("ens-unavailable");
    expect(signed).toHaveLength(0);
  });
  it("only an on-chain revert counts as 'no record'", () => {
    const abi = parseAbi(["function resolve(bytes, bytes) view returns (bytes, address)", "error ResolverNotFound(bytes name)", "error HttpError(uint16 status, string message)"]);
    const revert = (data: Hex) =>
      new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi, data, functionName: "resolve" }), { abi, functionName: "resolve", args: ["0x", "0x"] });
    expect(isNoRecord(revert("0x77209fe800000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000"))).toBe(true);
    expect(isNoRecord(new Error("fetch failed"))).toBe(false);
    const callErr = Object.assign(new Error("call failed"), { name: "CallExecutionError", cause: Object.assign(new Error("429"), { name: "HttpRequestError" }) });
    expect(isNoRecord(callErr)).toBe(false);
  });
  for (const [what, texts] of [
    ["missing harm-rate", { "eth.bellwether.harm-rate": undefined }],
    ["malformed harm-rate", { "eth.bellwether.harm-rate": "low" }],
    ["missing cases", { "eth.bellwether.cases": undefined }],
    ["non-integer cases", { "eth.bellwether.cases": "5.5" }],
    ["missing failsafe-epochs", { "eth.bellwether.failsafe-epochs": undefined }],
  ] as const)
    it(`refuses a payee-bearing name with ${what}`, async () => {
      const t: Record<string, string> = { ...NAMES["sage.bellwether.eth"].texts };
      for (const [k, v] of Object.entries(texts)) v === undefined ? delete t[k] : (t[k] = v);
      const names = { ...NAMES, "sage.bellwether.eth": { ...NAMES["sage.bellwether.eth"], texts: t } };
      const seller = mockSeller([req({ payTo: SAGE_VAULT })]);
      const { client, signed } = payer();
      const err = await guardedFetch("sage.bellwether.eth", "https://x", { maxHarmRate: 0.2, client, fetch: seller.fetch, reader: mockReader(names) }).catch((e) => e);
      expect(err.reason).toBe("bad-record");
      expect(seller.seen).toHaveLength(0);
      expect(signed).toHaveLength(0);
    });
  it("refuses n/a with ruled cases", async () => {
    const names = { ...NAMES, "new.bellwether.eth": { ...NAMES["new.bellwether.eth"], texts: { ...NAMES["new.bellwether.eth"].texts, "eth.bellwether.cases": "4" } } };
    const { client } = payer();
    const err = await guardedFetch("new.bellwether.eth", "https://x", { maxHarmRate: 1, client, fetch: mockSeller([req()]).fetch, reader: mockReader(names) }).catch((e) => e);
    expect(err.reason).toBe("bad-record");
  });
});

describe("review F8: fail-safe epochs", () => {
  it("an expired-only seller does not slip under minCases", async () => {
    const seller = mockSeller([req()]);
    const { client, signed } = payer();
    const err = await guardedFetch("expired.bellwether.eth", "https://x", { maxHarmRate: 0.2, minCases: 3, client, fetch: seller.fetch, reader: mockReader(NAMES) }).catch((e) => e);
    expect(err.reason).toBe("harm-rate");
    expect(err.message).toMatch(/1 fail-safe epochs/);
    expect(signed).toHaveLength(0);
  });
});
