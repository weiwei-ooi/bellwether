// CLI plumbing shared by the buyer scripts and the watchdog: which vault/seller to buy from, which HD indices.
import { getAddress, type Address } from "viem";
import { arg, CLASS_CONFIG, loadDeployments, NETWORKS, PRICE, type ClassName, type Network, type NetworkName } from "../../ops/lib/config.js";
import type { SellerTarget } from "./client.js";

/** HD index ranges already used by earlier classes (packages/ops CLASS_CONFIG buyerBase, 1000 apart). */
export const USED_RANGES: [number, number][] = Object.values(CLASS_CONFIG).map((c) => [c.buyerBase, c.buyerBase + 999]);
export const CLASS_C_RANGE = "3000-3059";

export function parseRange(s: string): number[] {
  const m = /^(\d+)-(\d+)$/.exec(s.trim());
  if (!m) throw new Error(`--index-range must look like 3000-3059, got ${s}`);
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (!(a <= b) || b - a > 999) throw new Error(`bad --index-range ${s}`);
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

/** Refuses an index that an earlier class already used (no buyer address reused across classes). */
export function assertFreshRange(indices: number[], allowReuse = false) {
  if (allowReuse) return;
  const clash = indices.find((i) => USED_RANGES.some(([a, b]) => i >= a && i <= b));
  if (clash !== undefined) throw new Error(`HD index ${clash} is inside a range used by an earlier class (${JSON.stringify(USED_RANGES)}); pass --allow-reuse to override`);
}

/** --deployments <name> (default: the network's own): a fork rehearsal against the live vaults passes
 *  `--network fork --deployments arbitrumSepolia`, like the facilitator, seller and keeper. */
export function deploymentsFromArgs(net: Network): Network {
  const name = (arg("deployments") ?? net.name) as NetworkName;
  const dnet = NETWORKS[name];
  if (!dnet) throw new Error(`unknown --deployments ${name}`);
  if (dnet.chainId !== net.chainId) throw new Error(`deployments ${name} are for chain ${dnet.chainId}, not ${net.chainId}`);
  if (!net.isFork && name !== net.name) throw new Error("a real network uses its own deployments");
  return dnet;
}

export function targetFromArgs(net: Network): SellerTarget {
  const cls = (arg("vault") ?? "A") as ClassName;
  const dnet = deploymentsFromArgs(net);
  const d = loadDeployments(dnet);
  const v = d.vaults[cls];
  if (!v) throw new Error(`no vault ${cls} in deployments/${dnet.name}.json`);
  return {
    sellerUrl: arg("seller") ?? process.env.SELLER_URL ?? "http://127.0.0.1:4021",
    chainId: net.chainId,
    vault: getAddress(v.address),
    signer: getAddress(v.signer) as Address,
    usdc: getAddress(net.usdc),
    price: PRICE,
    network: net.name,
  };
}
