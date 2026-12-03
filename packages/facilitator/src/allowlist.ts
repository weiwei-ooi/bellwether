// The payTo allowlist: every BellwetherVault in packages/ops/deployments/<deployments>.json. A payTo that is
// not listed is refused at verify and at settle (never a plain transferWithAuthorization).
import { getAddress, type Address } from "viem";
import { loadDeployments, NETWORKS, type NetworkName } from "../../ops/lib/config.js";

export type VaultEntry = { name: string; address: Address; seller: Address; signer: Address; sellerName: string };
export type Allowlist = { deployments: NetworkName; chainId: number; vaults: Map<string, VaultEntry> };

export function allowlistFromDeployments(deployments: NetworkName): Allowlist {
  const d = loadDeployments(NETWORKS[deployments]);
  const vaults = new Map<string, VaultEntry>();
  for (const [name, v] of Object.entries(d.vaults)) {
    if (!v) continue;
    vaults.set(v.address.toLowerCase(), {
      name,
      address: getAddress(v.address),
      seller: getAddress(v.seller),
      signer: getAddress(v.signer),
      sellerName: v.config.sellerName,
    });
  }
  return { deployments, chainId: d.chainId, vaults };
}

export function lookupVault(a: Allowlist, payTo: string): VaultEntry | undefined {
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) return undefined;
  return a.vaults.get(payTo.toLowerCase());
}
