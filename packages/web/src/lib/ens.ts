// Live ENS reads on Sepolia (ENSv2), mirroring packages/ens/src/resolve.ts and guard.ts resolveSeller: every record
// goes through the Universal Resolver's resolve(dnsName, calldata), and the resolver that answered must be the one
// bellwether.eth registers for the label (otherwise the records are not Bellwether's and the guard refuses).
import {
  bytesToHex,
  hexToBytes,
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
import { ARB_CHAIN_ID, ARB_SEPOLIA_COIN_TYPE, ENS_ETH_REGISTRY, ENS_PARENT, ENS_UNIVERSAL_RESOLVER, SEPOLIA_RPCS, USDC, WETH9, knownKlerosVault } from "./config";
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

type Fn = "text" | "addr" | "data";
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
  /** ENSIP-31 `payment-preference` (ERC-7930 addresses, most preferred first), raw; null if not set. */
  preference: Hex | null;
  readAt: number;
};

/** One ERC-7930 v1 address (as packages/ens/src/resolve.ts decodeInteropAddresses). */
export type InteropAddress = { chainType: number; chainId: bigint; address: Address };

/** Decode a concatenated list of ERC-7930 v1 addresses (ENSIP-31 payment-preference). Throws on malformed data. */
export function decodeInteropAddresses(data: Hex): InteropAddress[] {
  const b = hexToBytes(data);
  const out: InteropAddress[] = [];
  let i = 0;
  while (i < b.length) {
    if (i + 6 > b.length) throw new Error("ERC-7930: truncated header");
    const version = (b[i] << 8) | b[i + 1];
    if (version !== 1) throw new Error(`ERC-7930: unsupported version ${version}`);
    const chainType = (b[i + 2] << 8) | b[i + 3];
    const refLen = b[i + 4];
    i += 5;
    if (i + refLen + 1 > b.length) throw new Error("ERC-7930: truncated chain reference");
    const chainId = refLen === 0 ? 0n : BigInt(bytesToHex(b.slice(i, i + refLen)));
    i += refLen;
    const addrLen = b[i];
    i += 1;
    if (i + addrLen > b.length) throw new Error("ERC-7930: truncated address");
    if (addrLen !== 20) throw new Error(`ERC-7930: expected a 20-byte address, got ${addrLen}`);
    out.push({ chainType, chainId, address: getAddress(bytesToHex(b.slice(i, i + addrLen))) });
    i += addrLen;
  }
  return out;
}

const NATIVE_SENTINEL = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

/** ENSIP-31 preference in words, most preferred first: "native ETH on Arbitrum Sepolia", "USDC on Arbitrum
 *  Sepolia", or the raw chain and address for anything else. null if the data does not decode. */
export function describePreference(data: Hex | null): { text: string; address: Address; chainId: bigint }[] | null {
  if (!data) return [];
  let list: InteropAddress[];
  try {
    list = decodeInteropAddresses(data);
  } catch {
    return null;
  }
  const chain = (id: bigint) => (id === BigInt(ARB_CHAIN_ID) ? "Arbitrum Sepolia" : `chain ${id}`);
  return list.map((e) => {
    const a = e.address;
    const what =
      e.chainType !== 0
        ? `${a} (chain type ${e.chainType})`
        : a === NATIVE_SENTINEL || a === zeroAddress
          ? "native ETH"
          : e.chainId === BigInt(ARB_CHAIN_ID) && a === getAddress(USDC)
            ? "USDC"
            : e.chainId === BigInt(ARB_CHAIN_ID) && a === getAddress(WETH9)
              ? "WETH"
              : a;
    return { text: `${what} on ${chain(e.chainId)}`, address: a, chainId: e.chainId };
  });
}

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
        (v.preference === null || (typeof v.preference === "string" && /^0x[0-9a-fA-F]*$/.test(v.preference))) &&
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
    const pref = await urResolve(n, "data", ["payment-preference"]);
    if (pref && pref.value !== "0x") resolvers.add(pref.resolver.toLowerCase());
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
      preference: pref && typeof pref.value === "string" && pref.value !== "0x" ? (pref.value.length <= 4002 ? (pref.value as Hex) : null) : null,
      readAt: Date.now(),
    };
  },
  );
}

/** A name with no eth.bellwether.* record whose address is not a Bellwether vault: an agent (a buyer), not a seller. */
export function isAgentRecord(r: Pick<EnsRecord, "texts" | "payee" | "preference">): boolean {
  if (BELLWETHER_KEYS.some((k) => r.texts[k] !== null && r.texts[k] !== undefined)) return false;
  if (r.payee && knownKlerosVault(r.payee)) return false;
  return !!r.payee || !!r.preference || !!r.texts["description"];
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
