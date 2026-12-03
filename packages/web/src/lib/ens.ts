// Live ENS reads on Sepolia (ENSv2), mirroring packages/ens/src/resolve.ts and guard.ts resolveSeller: every record
// goes through the Universal Resolver's resolve(dnsName, calldata), and the resolver that answered must be the one
// bellwether.eth registers for the label (otherwise the records are not Bellwether's and the guard refuses).
import {
  bytesToHex,
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  fallback,
  getAddress,
  http,
  namehash,
  stringToBytes,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { normalize } from "viem/ens";
import { sepolia } from "viem/chains";
import { registryReadAbi, resolverReadAbi, universalResolverAbi } from "./abi";
import { cached, isObj } from "./cache";
import { ARB_SEPOLIA_COIN_TYPE, ENS_ETH_REGISTRY, ENS_PARENT, ENS_UNIVERSAL_RESOLVER, SEPOLIA_RPCS } from "./config";
import { clip } from "./safe";

let _sep: PublicClient | null = null;
export function sepoliaClient(): PublicClient {
  if (!_sep)
    _sep = createPublicClient({
      chain: sepolia,
      transport: fallback(SEPOLIA_RPCS.map((u) => http(u, { timeout: 20_000, retryCount: 1, batch: { batchSize: 20, wait: 10 } }))),
    }) as PublicClient;
  return _sep;
}

export const BELLWETHER_KEYS = [
  "eth.bellwether.harm-rate",
  "eth.bellwether.harm-rate.ci95",
  "eth.bellwether.cases",
  "eth.bellwether.epochs",
  "eth.bellwether.refunded-usdc",
  "eth.bellwether.sales",
  "eth.bellwether.last-case",
  "eth.bellwether.vault",
  "eth.bellwether.source",
  "eth.bellwether.updated",
  "eth.bellwether.failsafe-epochs",
] as const;
export const SELLER_KEYS = ["agent-endpoint[x402]", "agent-endpoint[web]", "agent-context", "description"] as const;

/** DNS wire format (RFC 1035): ENSv2 resolvers key records by these bytes. */
export function dnsEncodeName(name: string): Hex {
  const labels = name === "" ? [] : normalize(name).split(".");
  const out: number[] = [];
  for (const l of labels) {
    const b = stringToBytes(l);
    if (b.length === 0 || b.length > 63) throw new Error(`bad label in ${name}`);
    out.push(b.length, ...b);
  }
  out.push(0);
  return bytesToHex(new Uint8Array(out));
}

/** `name` normalized, if exactly `<label>.bellwether.eth` with a plain [a-z0-9-] label; else null. */
export function sellerLabel(name: string, parent = ENS_PARENT): string | null {
  let n: string;
  try {
    n = normalize(name);
  } catch {
    return null;
  }
  if (!n.endsWith(`.${parent}`)) return null;
  const label = n.slice(0, -(parent.length + 1));
  return /^[a-z0-9-]+$/.test(label) ? label : null;
}

/** True only for an on-chain revert (no record); transport errors propagate (fail closed, as packages/ens). */
function isNoRecord(e: unknown): boolean {
  let cur: any = e;
  while (cur) {
    if (cur.name === "ContractFunctionRevertedError") return cur.data?.errorName !== "HttpError";
    cur = cur.cause;
  }
  return false;
}

type Fn = "text" | "addr";
async function urResolve(name: string, fn: Fn, rest: unknown[]): Promise<{ value: any; resolver: Address } | null> {
  const c = sepoliaClient();
  const calldata = encodeFunctionData({ abi: resolverReadAbi, functionName: fn, args: [namehash(name), ...rest] as any });
  try {
    const [res, resolver] = await c.readContract({ address: ENS_UNIVERSAL_RESOLVER, abi: universalResolverAbi, functionName: "resolve", args: [dnsEncodeName(name), calldata] });
    return { value: decodeFunctionResult({ abi: resolverReadAbi, functionName: fn, data: res }), resolver };
  } catch (e) {
    if (isNoRecord(e)) return null;
    throw e;
  }
}

export type EnsRecord = {
  name: string;
  label: string;
  texts: Record<string, string | null>;
  /** Address record for coin type 2147905262 (the vault on Arbitrum Sepolia). */
  payee: Address | null;
  /** Resolver(s) the Universal Resolver read from. */
  resolver: Address | null;
  /** Resolver bellwether.eth registers for the label (the Bellwether-managed one). */
  registeredResolver: Address | null;
  trusted: boolean;
  readAt: number;
};

export async function readSeller(name: string): Promise<EnsRecord> {
  const label = sellerLabel(name);
  if (!label) throw new Error(`${name} is not a direct subname of ${ENS_PARENT}`);
  const n = normalize(name);
  return cached(
    `ens:${n}`,
    {
      ttlMs: 30_000,
      validate: (v) =>
        isObj(v) &&
        isObj(v.texts) &&
        Object.values(v.texts).every((t) => t === null || typeof t === "string") &&
        (v.payee === null || (typeof v.payee === "string" && /^0x[0-9a-fA-F]{40}$/.test(v.payee))) &&
        typeof v.trusted === "boolean" &&
        typeof v.readAt === "number",
    },
    async () => {
    const resolvers = new Set<string>();
    const keys = [...BELLWETHER_KEYS, ...SELLER_KEYS];
    const texts = await Promise.all(
      keys.map(async (k) => {
        const r = await urResolve(n, "text", [k]);
        if (!r) return null;
        resolvers.add(r.resolver.toLowerCase());
        const v = r.value as string;
        return v === "" ? null : clip(v, 2000);
      }),
    );
    const a = await urResolve(n, "addr", [ARB_SEPOLIA_COIN_TYPE]);
    if (a) resolvers.add(a.resolver.toLowerCase());
    const raw = a?.value as Hex | undefined;
    const payee = raw && raw.length === 42 && !/^0x0*$/.test(raw) ? getAddress(raw) : null;

    const c = sepoliaClient();
    const sub = await c.readContract({ address: ENS_ETH_REGISTRY, abi: registryReadAbi, functionName: "getSubregistry", args: [ENS_PARENT.replace(/\.eth$/, "")] });
    const registered = sub === zeroAddress ? null : await c.readContract({ address: sub, abi: registryReadAbi, functionName: "getResolver", args: [label] });
    const registeredResolver = registered && registered !== zeroAddress ? getAddress(registered) : null;
    const used = resolvers.size === 1 ? getAddress([...resolvers][0]) : null;
    return {
      name: n,
      label,
      texts: Object.fromEntries(keys.map((k, i) => [k, texts[i]])),
      payee,
      resolver: used,
      registeredResolver,
      trusted: resolvers.size === 1 && !!registeredResolver && used!.toLowerCase() === registeredResolver.toLowerCase(),
      readAt: Date.now(),
    };
  },
  );
}

/** vault address (lowercase) -> ENS seller name, for every known seller name whose address record points at it. */
export async function namesByVault(names: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const recs = await Promise.allSettled(names.map((n) => readSeller(n)));
  recs.forEach((r) => {
    if (r.status === "fulfilled" && r.value.payee && r.value.trusted) out.set(r.value.payee.toLowerCase(), r.value.name);
  });
  return out;
}
