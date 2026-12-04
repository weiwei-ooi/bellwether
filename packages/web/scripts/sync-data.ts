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
// FAST-FORWARD demo (NOT Kleros): its own deployments file, the Claude juror's rulings file and the planted
// honest/cheat plan of its six sales. Written to a separate file so it can never be mistaken for a Kleros vault.
const FFWD_OUT = join(WEB, "src", "generated", "ffwd.json");
const FFWD_DEPLOYMENTS = join(REPO, "packages", "ffwd", "deployments", "arbitrumSepolia.json");
const FFWD_RULINGS = join(REPO, "packages", "ffwd", "data", "ffwd-rulings.json");
const FFWD_SALES = join(REPO, "packages", "ffwd", "data", "ffwd-sales.json");
// Uniswap layer (packages/uniswap): the converter beside the vaults and our v4 pool. Addresses and tx hashes only;
// the pages read every conversion, price and balance live from the chain.
const UNISWAP_STATE = join(REPO, "packages", "uniswap", "state", "arbitrumSepolia.json");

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
  const ffwd = await ffwdData(client);

  const uniswap = uniswapData();
  const site = { generatedAt: new Date().toISOString(), chainId: dep.chainId, vaults, sellers, uniswap };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(site, null, 2) + "\n");
  writeFileSync(FFWD_OUT, JSON.stringify(ffwd, null, 2) + "\n");
  console.log(`sync-data: ${vaults.map((v) => `${v.key} epochs ${v.epochs.join(",")}`).join("; ")}; sellers ${sellers.join(", ")}; uniswap converter ${uniswap ? uniswap.converter : "none"}; fast-forward (not Kleros): ${ffwd.vaults.length ? `${ffwd.vaults[0].address} epochs ${ffwd.vaults[0].epochs.join(",")}, ${ffwd.rulings.length} Claude juror rulings` : "none"}`);
}

type FfwdDep = {
  label: string;
  mockArbitrator: { address: string; tx: string };
  evidenceModule: { address: string };
  vault: { address: string; tx: string; block: string; sellerName: string; config: { k: number; spares: number; auditBps: number; route: string } };
};
type FfwdRulingRec = { label?: string; vault: string; arbitrator: string; disputeId: string; epoch: string; ruling: number; justification: string; model: string; caseFile: string; samplePosition: string; evidenceTx: string; rulingTx: string; at: string };

/** The fast-forward vault (if deployed on Arbitrum Sepolia), the Claude juror's published rulings for it and the
 *  planted labels by response hash. Routing and published text only: the page checks each ruling against the chain. */
const TX = /^0x[0-9a-fA-F]{64}$/;

async function ffwdData(client: ReturnType<typeof createPublicClient>) {
  const empty = { vaults: [], rulings: [], labels: [] };
  if (!existsSync(FFWD_DEPLOYMENTS)) return empty;
  const d = JSON.parse(readFileSync(FFWD_DEPLOYMENTS, "utf8")) as FfwdDep;
  if (!/not Kleros/i.test(d.label ?? "") || !d.vault?.address || !d.mockArbitrator?.address) return empty;
  const address = getAddress(d.vault.address);
  const prev = existsSync(FFWD_OUT) ? (JSON.parse(readFileSync(FFWD_OUT, "utf8")) as { vaults: { address: string; epochs: number[] }[] }) : null;
  let epochs: number[] = prev?.vaults.find((v) => v.address.toLowerCase() === address.toLowerCase())?.epochs ?? [0];
  try {
    const cur = await client.readContract({ address, abi: vaultAbi, functionName: "currentEpoch" });
    epochs = [...new Set([...epochs, ...Array.from({ length: Number(cur) + 1 }, (_, i) => i)])].sort((a, b) => a - b);
  } catch (e) {
    console.warn(`sync-data: could not read currentEpoch of ffwd (${(e as Error).message.split("\n")[0]}); keeping known epochs`);
  }
  const vault = {
    key: "ffwd",
    address,
    deployBlock: d.vault.block,
    deployTx: d.vault.tx,
    sellerName: d.vault.sellerName,
    k: d.vault.config.k,
    spares: d.vault.config.spares,
    auditBps: d.vault.config.auditBps,
    route: d.vault.config.route,
    epochs,
    mockArbitrator: getAddress(d.mockArbitrator.address),
    mockArbitratorTx: d.mockArbitrator.tx,
    evidenceModule: getAddress(d.evidenceModule.address),
  };
  const recs = existsSync(FFWD_RULINGS) ? (JSON.parse(readFileSync(FFWD_RULINGS, "utf8")) as FfwdRulingRec[]) : [];
  const rulings = recs
    .filter((r) => r.vault?.toLowerCase() === address.toLowerCase() && r.arbitrator?.toLowerCase() === vault.mockArbitrator.toLowerCase() && (r.ruling === 1 || r.ruling === 2) && TX.test(r.rulingTx) && TX.test(r.evidenceTx))
    .map((r) => ({
      vault: address,
      epoch: Number(r.epoch),
      disputeId: String(r.disputeId),
      ruling: r.ruling,
      justification: String(r.justification).slice(0, 4000),
      model: String(r.model).slice(0, 60),
      caseFile: String(r.caseFile).slice(0, 80),
      samplePosition: String(r.samplePosition).slice(0, 80),
      evidenceTx: r.evidenceTx,
      rulingTx: r.rulingTx,
      at: r.at,
    }));
  const sales = existsSync(FFWD_SALES) ? (JSON.parse(readFileSync(FFWD_SALES, "utf8")) as { sales: { responseHash: string; cheat: boolean }[] }).sales : [];
  const labels = sales.map((s) => ({ responseHash: s.responseHash.toLowerCase(), label: s.cheat ? "cheat" : "honest" }));
  return { vaults: [vault], rulings, labels };
}

type UniState = {
  chainId: number;
  converter?: { address: string; tx: string; block: string; poolId: string };
  pool?: {
    poolId: string;
    key: { currency0: string; currency1: string; fee: number; tickSpacing: number; hooks: string };
    initialize?: { tx: string; tick: number; chainlink?: { answer: string; block: string } };
    mint?: { tx: string; tokenId: string; owner: string; tickLower: number; tickUpper: number };
  };
};

/** The converter and pool from packages/uniswap/state/arbitrumSepolia.json, or null if the layer is not deployed. */
function uniswapData() {
  if (!existsSync(UNISWAP_STATE)) return null;
  const s = JSON.parse(readFileSync(UNISWAP_STATE, "utf8")) as UniState;
  const c = s.converter;
  const p = s.pool;
  const B32 = /^0x[0-9a-fA-F]{64}$/;
  if (s.chainId !== 421614 || !c?.address || !p?.key || !B32.test(c.poolId) || c.poolId.toLowerCase() !== p.poolId?.toLowerCase()) return null;
  const tx = (h: string | undefined) => (h && TX.test(h) ? h : null);
  return {
    converter: getAddress(c.address),
    converterTx: tx(c.tx),
    converterBlock: String(BigInt(c.block)),
    poolId: c.poolId.toLowerCase(),
    poolKey: { currency0: getAddress(p.key.currency0), currency1: getAddress(p.key.currency1), fee: Number(p.key.fee), tickSpacing: Number(p.key.tickSpacing), hooks: getAddress(p.key.hooks) },
    initializeTx: tx(p.initialize?.tx),
    seedChainlink: p.initialize?.chainlink ? Number(BigInt(p.initialize.chainlink.answer)) / 1e8 : null,
    mintTx: tx(p.mint?.tx),
    lpTokenId: p.mint?.tokenId ?? null,
    lpOwner: p.mint?.owner ? getAddress(p.mint.owner) : null,
    tickLower: p.mint?.tickLower ?? null,
    tickUpper: p.mint?.tickUpper ?? null,
  };
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
