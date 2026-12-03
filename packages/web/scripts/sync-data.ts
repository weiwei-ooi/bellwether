// Build-time routing data: the vault list (packages/ops/deployments/arbitrumSepolia.json), the seller ENS names
// (packages/ens/data/ens-status.json) and, read on chain, how many epochs each vault has. Nothing here is shown
// to users as data: pages read everything live in the browser. If the chain cannot be read, the epoch lists
// from the previous run (or the night-1 defaults) are kept so the build still produces every known route.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, fallback, http, getAddress } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { vaultAbi } from "../src/lib/abi";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(WEB, "..", "..");
const OUT = join(WEB, "src", "generated", "site.json");
const DEPLOYMENTS = join(REPO, "packages", "ops", "deployments", "arbitrumSepolia.json");
const ENS_STATUS = join(REPO, "packages", "ens", "data", "ens-status.json");

/** Night-1 epochs plus class C (A epoch 1), used only when neither the chain nor a previous run is available. */
const DEFAULT_EPOCHS: Record<string, number[]> = { smoke: [0, 1], A: [0, 1, 2], B: [0, 1] };
const DEFAULT_SELLERS = ["sage.bellwether.eth", "atlas.bellwether.eth"];

type Dep = { vaults: Record<string, { address: string; tx: string; block: string; config: { sellerName: string; k: number; spares: number; auditBps: number; route: string } }>; chainId: number };

async function main() {
  const dep = JSON.parse(readFileSync(DEPLOYMENTS, "utf8")) as Dep;
  const prev = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as { vaults: { key: string; epochs: number[] }[] }) : null;
  let sellers = DEFAULT_SELLERS;
  try {
    const st = JSON.parse(readFileSync(ENS_STATUS, "utf8")) as { sellers: { name: string }[] };
    const names = st.sellers.map((s) => s.name).filter((n) => /^[a-z0-9-]+\.bellwether\.eth$/.test(n));
    if (names.length) sellers = names;
  } catch {
    /* defaults */
  }

  const client = createPublicClient({
    chain: arbitrumSepolia,
    transport: fallback([http(process.env.ARB_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc"), http("https://arbitrum-sepolia-rpc.publicnode.com")]),
  });

  const vaults = [];
  for (const [key, v] of Object.entries(dep.vaults)) {
    let epochs: number[] | null = null;
    try {
      const cur = await client.readContract({ address: getAddress(v.address), abi: vaultAbi, functionName: "currentEpoch" });
      epochs = Array.from({ length: Number(cur) + 1 }, (_, i) => i);
    } catch (e) {
      console.warn(`sync-data: could not read currentEpoch of ${key} (${(e as Error).message.split("\n")[0]}); keeping known epochs`);
    }
    const known = prev?.vaults.find((p) => p.key === key)?.epochs ?? DEFAULT_EPOCHS[key] ?? [0];
    // Never drop a route that existed before: links shared earlier keep working.
    const merged = [...new Set([...(epochs ?? []), ...known])].sort((a, b) => a - b);
    vaults.push({
      key,
      address: getAddress(v.address),
      deployBlock: v.block,
      deployTx: v.tx,
      sellerName: v.config.sellerName,
      k: v.config.k,
      spares: v.config.spares,
      auditBps: v.config.auditBps,
      route: v.config.route,
      epochs: merged,
    });
  }
  const site = { generatedAt: new Date().toISOString(), chainId: dep.chainId, vaults, sellers };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(site, null, 2) + "\n");
  console.log(`sync-data: ${vaults.map((v) => `${v.key} epochs ${v.epochs.join(",")}`).join("; ")}; sellers ${sellers.join(", ")}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
