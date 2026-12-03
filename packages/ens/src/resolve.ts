// Read side of the ENS layer, kept free of the registration plumbing in setup-lib.ts so a buyer agent can import
// the guard without key files or deploy state (ensjs is used only for its contract address map):
// Universal Resolver reads, DNS encoding, ERC-7930.
import {
  bytesToHex,
  decodeFunctionResult,
  encodeFunctionData,
  hexToBytes,
  namehash,
  parseAbi,
  stringToBytes,
  type Address,
  type Hex,
  type PublicClient,
  zeroAddress,
} from "viem";
import { normalize } from "viem/ens";
import { ETH_REGISTRY, UNIVERSAL_RESOLVER } from "./clients.js";

/** DNS wire format (RFC 1035 §3.1): length-prefixed labels, zero-terminated. ENSv2 resolvers key records by
 *  these bytes, not by namehash. */
export function dnsEncodeName(name: string): Hex {
  const labels = name === "" ? [] : normalize(name).split(".");
  const out: number[] = [];
  for (const l of labels) {
    const b = stringToBytes(l);
    if (b.length === 0 || b.length > 63) throw new Error(`dnsEncode: bad label in ${name}`);
    out.push(b.length, ...b);
  }
  out.push(0);
  return bytesToHex(new Uint8Array(out));
}

const urAbi = parseAbi([
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
  "error ResolverNotFound(bytes name)",
  "error ResolverNotContract(bytes name, address resolver)",
  "error ResolverError(bytes errorData)",
  "error UnsupportedResolverProfile(bytes4 selector)",
  "error HttpError(uint16 status, string message)",
]);
const registryReadAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
]);
export const resolverReadAbi = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
  "function data(bytes32 node, string key) view returns (bytes)",
]);

/** What the guard, sync and lookup need from ENS; mocked in tests. The record methods return null for "no
 *  record" and THROW on anything else (transport, rate limit, undecodable data): callers must fail closed. */
export interface EnsReader {
  text(name: string, key: string): Promise<string | null>;
  addr(name: string, coinType: bigint): Promise<Hex | null>;
  data(name: string, key: string): Promise<Hex | null>;
  /** The resolver the Universal Resolver actually reads `name`'s records from (null: none). */
  resolverOf(name: string): Promise<Address | null>;
  /** The resolver registered for `label` directly in the subregistry of `parent` (a second-level .eth name);
   *  null when either is unset. For a Bellwether seller this is the resolver the writer manages. */
  registeredResolver(parent: string, label: string): Promise<Address | null>;
}

/** Reads one record through the Universal Resolver (resolve(dnsName, calldata)); viem follows CCIP-Read.
 *  Every read remembers which resolver answered, so resolverOf() can tell if records came from elsewhere. */
export function universalResolverReader(client: PublicClient, ur: Address = UNIVERSAL_RESOLVER, ethRegistry: Address = ETH_REGISTRY): EnsReader {
  const seen = new Map<string, Set<string>>();
  async function resolve(n: string, fn: "text" | "addr" | "data", rest: unknown[]): Promise<{ value: any; resolver: Address } | null> {
    const calldata = encodeFunctionData({ abi: resolverReadAbi, functionName: fn, args: [namehash(n), ...rest] as any });
    try {
      const [res, resolver] = await client.readContract({ address: ur, abi: urAbi, functionName: "resolve", args: [dnsEncodeName(n), calldata] });
      return { value: decodeFunctionResult({ abi: resolverReadAbi, functionName: fn, data: res }), resolver };
    } catch (e) {
      // Unregistered name / no resolver / resolver reverted: no record. Everything else propagates (review F5).
      if (isNoRecord(e)) return null;
      throw e;
    }
  }
  async function call(name: string, fn: "text" | "addr" | "data", rest: unknown[]): Promise<any> {
    const n = normalize(name);
    const r = await resolve(n, fn, rest);
    if (!r) return null;
    if (!seen.has(n)) seen.set(n, new Set());
    seen.get(n)!.add(r.resolver.toLowerCase());
    return r.value;
  }
  return {
    text: async (name, key) => {
      const v = (await call(name, "text", [key])) as string | null;
      return v === null || v === "" ? null : v;
    },
    addr: async (name, coinType) => {
      const v = (await call(name, "addr", [coinType])) as Hex | null;
      return v === null || v === "0x" || /^0x0*$/.test(v) ? null : v;
    },
    data: async (name, key) => {
      const v = (await call(name, "data", [key])) as Hex | null;
      return v === null || v === "0x" ? null : v;
    },
    resolverOf: async (name) => {
      const n = normalize(name);
      const probe = await resolve(n, "text", ["eth.bellwether.harm-rate"]);
      const all = new Set(seen.get(n) ?? []);
      if (probe) all.add(probe.resolver.toLowerCase());
      if (all.size > 1) throw new Error(`${n}: records were read from more than one resolver (${[...all].join(", ")})`);
      return probe?.resolver ?? null;
    },
    registeredResolver: async (parent, label) => {
      const m = /^([a-z0-9-]+)\.eth$/.exec(normalize(parent));
      if (!m) throw new Error(`registeredResolver: ${parent} is not a second-level .eth name`);
      const sub = await client.readContract({ address: ethRegistry, abi: registryReadAbi, functionName: "getSubregistry", args: [m[1]] });
      if (sub === zeroAddress) return null;
      const r = await client.readContract({ address: sub, abi: registryReadAbi, functionName: "getResolver", args: [label] });
      return r === zeroAddress ? null : r;
    },
  };
}

/** True only for an on-chain revert of the Universal Resolver (unregistered name, no resolver, resolver
 *  reverted or lacks the profile). Transport errors (HTTP, timeout, 429, connection refused) are wrapped by
 *  viem in CallExecutionError WITHOUT a ContractFunctionRevertedError and must propagate; so must a CCIP-Read
 *  gateway failure (HttpError). */
export function isNoRecord(e: unknown): boolean {
  let cur: any = e;
  while (cur) {
    if (cur.name === "ContractFunctionRevertedError") return cur.data?.errorName !== "HttpError";
    cur = cur.cause;
  }
  return false;
}

// ---------------------------------------------------------------- ERC-7930 interoperable addresses

export type InteropAddress = { chainType: number; chainId: bigint; address: Address };

/** Decodes a concatenation of ERC-7930 v1 addresses (ENSIP-31 payment-preference):
 *  version(2) chainType(2) chainRefLen(1) chainRef(n) addrLen(1) addr(m). */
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
    out.push({ chainType, chainId, address: bytesToHex(b.slice(i, i + addrLen)) as Address });
    i += addrLen;
  }
  return out;
}

/** Encodes an EVM (chainType 0x0000, eip155) ERC-7930 v1 address with a minimal big-endian chain reference. */
export function encodeInteropAddress(chainId: bigint, address: Address): Hex {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const refLen = ref.length / 2;
  return `0x00010000${refLen.toString(16).padStart(2, "0")}${ref}14${address.slice(2).toLowerCase()}` as Hex;
}
