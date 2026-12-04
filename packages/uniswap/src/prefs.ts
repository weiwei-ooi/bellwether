// A buyer's refund preference: its ENSIP-31 `payment-preference` if it has an ENS name, else the config file, else
// USDC (keep the refund, do nothing).
import { readFileSync, existsSync } from "node:fs";
import { getAddress, type Address, type Hex } from "viem";
import { decodeInteropAddresses } from "@bellwether/ens/src/resolve.js";
import type { Asset } from "./plan.js";

/** The ERC-7930 address that stands for native ETH in a payment-preference list (the common 0xEeee… sentinel). */
export const NATIVE_SENTINEL: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

/** ENSIP-31 list -> refund asset. Only entries on `chainId` count. USDC entries are skipped; the first non-USDC entry
 *  decides: WETH9 -> "weth", the native sentinel (or the zero address) -> "eth", anything else -> "usdc" (an asset
 *  the converter cannot pay). A list of only USDC -> "usdc". Spec §2.4 step 2. */
export function preferenceFromEnsip31(data: Hex, chainId: number, usdc: Address, weth: Address): Asset {
  for (const e of decodeInteropAddresses(data)) {
    if (e.chainType !== 0 || e.chainId !== BigInt(chainId)) continue;
    const a = getAddress(e.address);
    if (a === getAddress(usdc)) continue;
    if (a === getAddress(weth)) return "weth";
    if (a === NATIVE_SENTINEL || a === "0x0000000000000000000000000000000000000000") return "eth";
    return "usdc";
  }
  return "usdc";
}

/** config/refund-prefs.json: HD index ranges of BUYER_MNEMONIC with an asset, and named keys with an ENS name. */
export type PrefsFile = {
  default: Asset;
  hd: { from: number; to: number; asset: Asset; note?: string }[];
  named: { key: string; ens?: string; asset?: Asset; note?: string }[];
};

export function loadPrefsFile(path: string): PrefsFile {
  if (!existsSync(path)) return { default: "usdc", hd: [], named: [] };
  const j = JSON.parse(readFileSync(path, "utf8")) as Partial<PrefsFile>;
  const ok = (a: unknown): a is Asset => a === "eth" || a === "weth" || a === "usdc";
  const out: PrefsFile = { default: ok(j.default) ? j.default : "usdc", hd: [], named: [] };
  for (const r of j.hd ?? []) {
    if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.to < r.from || !ok(r.asset)) throw new Error(`bad hd entry ${JSON.stringify(r)}`);
    out.hd.push(r);
  }
  for (const n of j.named ?? []) {
    if (typeof n.key !== "string" || (n.asset !== undefined && !ok(n.asset))) throw new Error(`bad named entry ${JSON.stringify(n)}`);
    out.named.push(n);
  }
  return out;
}

export function hdPref(p: PrefsFile, index: number): Asset {
  for (const r of p.hd) if (index >= r.from && index <= r.to) return r.asset;
  return p.default;
}
