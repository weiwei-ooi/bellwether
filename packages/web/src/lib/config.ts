// Network constants. Vault addresses are NOT here: they come from packages/ops/deployments at build time
// (src/generated/site.json, written by scripts/sync-data.ts). Kleros addresses match packages/ops/lib/config.ts.
import site from "@/generated/site.json";
import ffwdData from "@/generated/ffwd.json";
import watchdogData from "@/generated/watchdog.json";
import type { BakedPrice } from "./chainlinkRounds";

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

/** The Uniswap layer (packages/uniswap/state/arbitrumSepolia.json): the refund converter beside the vaults and our
 *  hookless v4 USDC/WETH9 pool. Addresses, tx hashes and each conversion's Chainlink price; conversions are read live. */
export type SiteUniswap = {
  converter: `0x${string}`;
  converterTx: `0x${string}` | null;
  converterBlock: string;
  poolId: `0x${string}`;
  poolKey: { currency0: `0x${string}`; currency1: `0x${string}`; fee: number; tickSpacing: number; hooks: `0x${string}` };
  initializeTx: `0x${string}` | null;
  /** Chainlink ETH/USD the pool was initialized at. */
  seedChainlink: number | null;
  mintTx: `0x${string}` | null;
  lpTokenId: string | null;
  lpOwner: `0x${string}` | null;
  tickLower: number | null;
  tickUpper: number | null;
  /** Chainlink ETH/USD at each conversion's block, by tx hash (lowercase), baked by scripts/sync-data.ts so the pages
   *  never need a historical-block read. Conversions newer than the build are priced live from current state. */
  prices?: Record<string, BakedPrice>;
};

/** An ENS name of an agent that is not a seller (no vault behind it), e.g. the watchdog. */
export type SiteAgent = { name: string; role: "watchdog" | string; address: `0x${string}` | null };

export type SiteData = {
  generatedAt: string;
  chainId: number;
  vaults: SiteVault[];
  sellers: string[];
  agents?: SiteAgent[];
  /** Set at build time with FEATURED_EPOCH=<vault key>:<n>; otherwise the home hero is chosen by rule. */
  featured?: { vault: `0x${string}`; epoch: number } | null;
  uniswap?: SiteUniswap | null;
};

export const SITE = site as SiteData;
export const AGENTS: SiteAgent[] = SITE.agents ?? [];

/** "vault A", or "Smoke test vault" for the small first rehearsal vault (3 sales, 1 case) (its internal key is "smoke"). */
export const vaultLabel = (key: string | null | undefined) => (key === "smoke" ? "Smoke test vault" : `vault ${key ?? "?"}`);

/** The one testnet juror account that cast every vote in cases 226-244 (all three seats in each case). */
export const TESTNET_JUROR = "0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6" as const;
/** The Bellwether deployer: owner() of every listed vault and the filer of every Case file. For a vault this site
 *  does not list, the Case-file filer is this address, never the contract's own owner() (final audit). */
export const SITE_DEPLOYER = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as const;
/** Final audit: at most this many neighbouring epoch links for a vault the site does not list (its currentEpoch()
 *  is untrusted and could be 2^31). */
export const MAX_FOREIGN_EPOCH_LINKS = 20;
/** Epoch numbers to link from an epoch page: all of them for a listed vault, a window around n otherwise. */
export function otherEpochs(currentEpoch: number, n: number, known: boolean): number[] {
  const cur = Number.isSafeInteger(currentEpoch) && currentEpoch >= 0 ? currentEpoch : 0;
  const half = MAX_FOREIGN_EPOCH_LINKS / 2;
  const lo = known ? 0 : Math.max(0, n - half);
  const hi = known ? cur : Math.min(cur, Math.max(n, 0) + half);
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) if (i !== n) out.push(i);
  return out;
}

/** Disputes whose planted labels were in the public repo before their rulings were final (night 1; finding
 *  N2-M5 in docs/security/night2-review.md). Labels of later cases were published only after their rulings. */
export const LABELS_PUBLIC_BEFORE_RULING = new Set(["226", "227", "228", "229", "230", "231", "232", "233", "234"]);
/** When the juror voted on each night-1 case relative to the push of the labels (commit 75f03b0, 20:04 UTC on 3 Dec),
 *  from DisputeKitClassic VoteCast times on Arbitrum Sepolia. N2-M5. */
const N1_SMOKE =
  "Our planted label for this case reached our public code repository by mistake at 20:04 UTC on 3 Dec, 4 minutes after the juror had voted (20:00 UTC) and before the ruling was final";
const N1_A = "By mistake, these planted labels were in our public code repository from 20:04 UTC on 3 Dec, 20 to 31 minutes before the juror voted on these cases (20:24 to 20:35 UTC)";
const N1_B = "By mistake, these planted labels were in our public code repository from 20:04 UTC on 3 Dec, 31 to 32 minutes before the juror voted on these cases (20:35 to 20:36 UTC)";
export const LABEL_EXPOSURE: Record<string, string> = {
  "226": N1_SMOKE,
  "227": N1_A,
  "228": N1_A,
  "229": N1_A,
  "230": N1_A,
  "231": N1_A,
  "232": N1_B,
  "233": N1_B,
  "234": N1_B,
};
export const NIGHT2_REVIEW_URL = "https://github.com/weiwei-ooi/bellwether/blob/main/docs/security/night2-review.md";
export const UNISWAP: SiteUniswap | null = SITE.uniswap ?? null;

/** Uniswap v4 on Arbitrum Sepolia (as packages/uniswap/src/config.ts) and Chainlink ETH/USD (8 decimals). */
export const V4_STATE_VIEW = "0x9D467FA9062b6e9B1a46E26007aD82db116c67cB" as const;
export const V4_POSITION_MANAGER = "0xAc631556d3d4019C95769033B5E719dD77124BAc" as const;
export const V4_POOL_MANAGER = "0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317" as const;
export const CHAINLINK_ETH_USD = "0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165" as const;
export const WETH9 = "0x980B62Da83eFf3D4576C647993b0c1D7faf17c73" as const;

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
  return SITE.sellers.includes(name) || AGENTS.some((a) => a.name === name) ? `/seller/${name}/` : `/seller/?name=${encodeURIComponent(name)}`;
}

/** A seller name as a visitor should read it: the fast-forward demo vault's on-chain name ends in " ffwd", a repo
 *  abbreviation. Use only for labels; quote the contract's name verbatim where the page says it is the contract's. */
export const displaySellerName = (name: string) => name.replace(/ ffwd$/, "");

/** True when loading an epoch failed because the address is not a Bellwether vault (src/lib/chain.ts throws an error
 *  named "NotAVault"; a raw viem "returned no data" error means the same). Retrying cannot help there. Matched by
 *  name so this does not depend on the class itself. */
export function isNotAVault(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.name === "NotAVault" || /returned no data \("0x"\)/.test(e.message);
}

/** For the 404 page: a link to the live route for a path that was not built (an epoch opened after the build, a
 *  lowercase vault address, a seller name the build did not know). `pathname` is window.location.pathname, which
 *  includes the base path; the returned href does not (next/link adds it). */
export function notFoundHint(pathname: string, basePath: string = BASE_PATH): { href: string; label: string } | null {
  const p = basePath && pathname.startsWith(basePath) ? pathname.slice(basePath.length) : pathname;
  const v = p.match(/^\/vault\/(0x[0-9a-fA-F]{40})\/epoch\/(\d+)\/?$/);
  if (v) {
    const n = Number(v[2]);
    if (!Number.isSafeInteger(n)) return null;
    return { href: epochHref(v[1], n), label: `Read epoch ${n} of this vault live from the chain` };
  }
  const s = p.match(/^\/seller\/([^/]+)\/?$/);
  if (s) {
    let name: string;
    try {
      name = decodeURIComponent(s[1]);
    } catch {
      return null;
    }
    return { href: `/seller/?name=${encodeURIComponent(name)}`, label: `Look up ${name} from its live ENS record` };
  }
  return null;
}

/** The watchdog agent's published notes (packages/watchdog/data/notes, copied at build time by sync-data.ts): its
 *  verdict on each of its own purchases and the claim it opened. Published text, not chain data. */
export type WatchdogPurchase = {
  questionId: string;
  nonce: string;
  responseHash: string | null;
  citation: string | null;
  citationTitle: string | null;
  question: string | null;
  verdict: "supported" | "unsupported";
  settlementTx: string | null;
};
export type WatchdogNote = {
  vault: string;
  epoch: number;
  watchdog: string;
  model: string;
  claimTx: string | null;
  bondWei: string | null;
  note: string;
  purchases: WatchdogPurchase[];
};
export type WatchdogData = { address: string | null; notes: WatchdogNote[] };
export const WATCHDOG = watchdogData as WatchdogData;
export const WATCHDOG_NOTES_URL = "https://github.com/weiwei-ooi/bellwether/blob/main/packages/web/src/generated/watchdog.json";

export function watchdogNoteFor(vault: string, epoch: number, data: WatchdogData = WATCHDOG): WatchdogNote | null {
  const v = vault.toLowerCase();
  return data.notes.find((n) => n.vault.toLowerCase() === v && n.epoch === epoch) ?? null;
}

/** Vaults retired on 5 Dec by packages/ops/scripts/harden.ts --send (final audit F1/F20): taken off the shared Chainlink
 *  VRF subscription and their fee pools withdrawn, so requestRandomness reverts and no epoch of theirs can reach court;
 *  an unruled one is refunded in full by expire() 7 days after its holdback. Lowercase addresses. Empty until the class D
 *  runbook (section 6 item 4) fills it after a successful harden send. */
export const RETIRED_VAULTS = new Set<string>(["0x9d3e6724d53e875c08b9383958b5f6f05e97b7f9", "0x505dd72a254c5bd2d3375c558284b77b609b4734"]);
export const isRetiredVault = (addr: string | null | undefined): boolean => !!addr && RETIRED_VAULTS.has(addr.toLowerCase());

/** A note under a seller's own ENS agent-context when it mentions a "random audit" its vault does not run (r6 #4). The
 *  sellers' record (written 5 Dec, packages/ens sellerAgentContext) says "if a buyer complains or a random audit picks
 *  the batch", but auditBps is fixed at deploy: 0 = never audited (vault A, Sage), 10000 = every epoch audited (vault B,
 *  Atlas; smoke), so no lottery decides it. Null when the wording does not mention a random audit, or the vault really
 *  audits a random share of epochs (0 < auditBps < 10000). Rewriting the record itself needs an owner-approved Sepolia
 *  transaction, so the site explains it instead. */
export function agentContextAuditNote(text: string | null | undefined, auditBps: number | null | undefined, retired = false): string | null {
  const own = "The seller’s own wording (its “batch” is what this site calls an epoch).";
  if (text && retired)
    return `${own} This vault was retired on 5 Dec: it was taken off the shared Chainlink VRF subscription (the random draw) and its court-fee pool was withdrawn, so none of its epochs can go to court any more, by a complaint or by its audit. A sale paid into it now would be refunded in full, 7 days after its holdback ends. Its earlier court results are unchanged.`;
  if (!text || auditBps === null || auditBps === undefined || !/random audit/i.test(text)) return null;
  if (auditBps <= 0)
    return `${own} This vault is never audited: only a buyer’s claim (a formal complaint) sends an epoch to court, so no random audit applies here.`;
  if (auditBps >= 10000)
    return `${own} This vault audits every epoch, so no random draw decides whether an epoch goes to court; only the sales sent there are picked at random.`;
  return null;
}
