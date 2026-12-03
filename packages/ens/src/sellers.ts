// Seller ⇄ vault map, read from the ops deployments file (no hand-typed addresses).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Address, Hex } from "viem";
import { REPO_DIR } from "@bellwether/ops/lib/config.js";

export type SellerVault = { cls: string; address: Address; block: bigint; deployTx: Hex };
export type SellerDef = { label: string; vaults: SellerVault[] };

/** Spec §1: sage = vault A (Sage Research API), atlas = vault B (Atlas Data API). Several vault classes per
 *  label are allowed (a redeployed vault keeps the name's history); the last one is the current vault. */
export const SELLER_CLASSES: Record<string, string[]> = { sage: ["A"], atlas: ["B"] };

export const ARB_DEPLOYMENTS = join(REPO_DIR, "packages", "ops", "deployments", "arbitrumSepolia.json");

export function loadSellers(file = ARB_DEPLOYMENTS, classes = SELLER_CLASSES): SellerDef[] {
  const d = JSON.parse(readFileSync(file, "utf8")) as { vaults: Record<string, { address: Address; block: string; tx: Hex }> };
  return Object.entries(classes).map(([label, cls]) => ({
    label,
    vaults: cls.map((c) => {
      const v = d.vaults[c];
      if (!v) throw new Error(`no vault class ${c} in ${file}`);
      return { cls: c, address: v.address, block: BigInt(v.block), deployTx: v.tx };
    }),
  }));
}
