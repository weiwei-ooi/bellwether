// Network constants. Vault addresses are NOT here: they come from packages/ops/deployments at build time
// (src/generated/site.json, written by scripts/sync-data.ts). Kleros addresses match packages/ops/lib/config.ts.
import site from "@/generated/site.json";
import ffwdData from "@/generated/ffwd.json";

export const ARB_CHAIN_ID = 421614;
export const SEPOLIA_CHAIN_ID = 11155111;

/** Public RPCs, first is primary; the rest are fallbacks (viem `fallback` transport). */
export const ARB_RPCS = [
  "https://sepolia-rollup.arbitrum.io/rpc",
  "https://arbitrum-sepolia-rpc.publicnode.com",
  "https://arbitrum-sepolia.drpc.org",
] as const;
export const SEPOLIA_RPCS = ["https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.drpc.org"] as const;

export const KLEROS_CORE = "0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479" as const;
export const DISPUTE_KIT_CLASSIC = "0x0c38f115D001d3b5bBec5e8D44f78C7B61A27D94" as const;
export const EVIDENCE_MODULE = "0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397" as const;
export const USDC = "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d" as const;
export const KLEROS_COURT_ID = 8;

/** ENSv2 on Sepolia (from @ensdomains/ensjs 5.4.0's contract map, as packages/ens/src/clients.ts reads it). */
export const ENS_UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe" as const;
export const ENS_ETH_REGISTRY = "0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4" as const;
export const ENS_PARENT = "bellwether.eth";
/** ENSIP-11 coin type for Arbitrum Sepolia: 0x80000000 | 421614. */
export const ARB_SEPOLIA_COIN_TYPE = 0x80000000n | 421614n;

export const ARBISCAN = "https://sepolia.arbiscan.io";
export const KLEROS_UI = "https://v2-testnet.kleros.builders";
export const IPFS_GATEWAY = "https://cdn.kleros.link";

export const arbiscanTx = (h: string) => `${ARBISCAN}/tx/${h}`;
export const arbiscanAddress = (a: string) => `${ARBISCAN}/address/${a}`;
export const arbiscanEvents = (a: string) => `${ARBISCAN}/address/${a}#events`;
export const arbiscanBlock = (b: bigint | number | string) => `${ARBISCAN}/block/${b}`;
export const klerosCase = (id: bigint | number | string) => `${KLEROS_UI}/#/cases/${id}/overview`;
export const sepoliaEtherscanTx = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
export const ensAppName = (n: string) => `https://sepolia.app.ens.domains/${n}`;

/** Base path the site is served under (GitHub Pages: "/bellwether"). next/link adds it; raw fetches must too. */
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");
export const withBase = (p: string) => `${BASE_PATH}${p.startsWith("/") ? p : `/${p}`}`;

export type SiteVault = {
  key: string;
  address: `0x${string}`;
  deployBlock: string;
  deployTx: `0x${string}`;
  sellerName: string;
  k: number;
  spares: number;
  auditBps: number;
  route: string;
  /** Epoch ids that exist at build time (0..currentEpoch); routing only. */
  epochs: number[];
};

export type SiteData = { generatedAt: string; chainId: number; vaults: SiteVault[]; sellers: string[] };

export const SITE = site as SiteData;

/** The FAST-FORWARD demo vault(s) (packages/ffwd): arbitrator MockArbitrator, ruled by a Claude juror bot, NOT
 *  Kleros. Kept apart from SITE.vaults so they never enter the home counters, the class cards, /me or any ENS
 *  number; only the epoch view and the home page's separate fast-forward section read them. */
export type FfwdVault = SiteVault & { mockArbitrator: `0x${string}`; mockArbitratorTx: `0x${string}`; evidenceModule: `0x${string}` };
export type FfwdRuling = {
  vault: string;
  epoch: number;
  disputeId: string;
  ruling: number;
  justification: string;
  model: string;
  caseFile: string;
  samplePosition: string;
  evidenceTx: string;
  rulingTx: string;
  at: string;
};
export type FfwdData = { vaults: FfwdVault[]; rulings: FfwdRuling[]; labels: { responseHash: string; label: "honest" | "cheat" }[] };
export const FFWD = ffwdData as FfwdData;
export const FFWD_LABEL = "Fast-forward (not Kleros)";

export function ffwdVault(addr: string): FfwdVault | undefined {
  const a = addr.toLowerCase();
  return FFWD.vaults.find((v) => v.address.toLowerCase() === a);
}

/** A Bellwether vault this site was built with: a Kleros vault or the fast-forward demo vault. */
export function knownVault(addr: string): SiteVault | undefined {
  const a = addr.toLowerCase();
  return SITE.vaults.find((v) => v.address.toLowerCase() === a) ?? ffwdVault(addr);
}

/** A Kleros vault only (never the fast-forward demo vault). */
export function knownKlerosVault(addr: string): SiteVault | undefined {
  const a = addr.toLowerCase();
  return SITE.vaults.find((v) => v.address.toLowerCase() === a);
}

/** The static route for an epoch if it was generated at build time, else the query-string route. */
export function epochHref(vault: string, n: number): string {
  const v = knownVault(vault);
  if (v && v.epochs.includes(n)) return `/vault/${v.address}/epoch/${n}/`;
  return `/epoch/?vault=${vault}&n=${n}`;
}

export function sellerHref(name: string): string {
  return SITE.sellers.includes(name) ? `/seller/${name}/` : `/seller/?name=${encodeURIComponent(name)}`;
}
