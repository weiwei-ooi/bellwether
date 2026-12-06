// Build-time routing data: the vault list (packages/ops/deployments/arbitrumSepolia.json), the seller ENS names
// (packages/ens/data/ens-status.json) and, read on chain, how many epochs each vault has. Pages read everything
// else live in the browser, except one baked figure: Chainlink ETH/USD at each Uniswap conversion's block (keyed by
// tx hash), because a read at a past block needs archive state that the primary RPC does not keep. If the chain
// cannot be read, the epoch lists and prices from the previous run (or the night-1 defaults) are kept so the build
// still produces every known route.
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, fallback, http, getAddress, type Hex } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { vaultAbi } from "../src/lib/abi";
import { answerToUsd, roundAtOrBefore, type BakedPrice, type Round } from "../src/lib/chainlinkRounds";
import { chainlinkAbi, converterEventsAbi } from "../src/lib/uniswapAbi";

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
const REFUNDER_STATUS = join(REPO, "packages", "uniswap", "state", "refunder-status-arbitrumSepolia.json");
const CHAINLINK_ETH_USD = "0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165" as const;
// The watchdog agent (packages/watchdog): its published notes (one per epoch it audited: its verdict on each of its
// purchases and the claim it opened) joined to its saved receipts (the question and the section each answer cited).
// Copied into src/generated/watchdog.json; the epoch page shows a verdict only next to live chain data.
const WATCHDOG_NOTES = join(REPO, "packages", "watchdog", "data", "notes");
const WATCHDOG_RECEIPTS = join(REPO, "packages", "watchdog", "data", "receipts");
const WATCHDOG_OUT = join(WEB, "src", "generated", "watchdog.json");
const ENS_WATCHDOG = join(REPO, "packages", "uniswap", "state", "ens-watchdog-sepolia.json");

/** Night-1 epochs plus class C (A epoch 1), used only when neither the chain nor a previous run is available. */
const DEFAULT_EPOCHS: Record<string, number[]> = { smoke: [0, 1], A: [0, 1, 2], B: [0, 1] };
const DEFAULT_SELLERS = ["sage.bellwether.eth", "atlas.bellwether.eth"];

type Dep = { vaults: Record<string, { address: string; tx: string; block: string; config: { sellerName: string; k: number; spares: number; auditBps: number; route: string } }>; chainId: number };

async function main() {
  const dep = JSON.parse(readFileSync(DEPLOYMENTS, "utf8")) as Dep;
  const prev = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as { vaults: { key: string; epochs: number[] }[]; uniswap?: { prices?: Record<string, BakedPrice> } | null; featured?: { vault: string; epoch: number } | null }) : null;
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

  const uni = uniswapData();
  const uniswap = uni ? { ...uni, prices: await conversionPrices(client, uni.converter, BigInt(uni.converterBlock), prev?.uniswap?.prices ?? {}) } : null;
  const watchdog = watchdogData(dep.chainId);
  const agents = agentNames(watchdog.address);
  // A fresh clone has no watchdog data folder (it is not in git): keep the committed hero epoch, like the notes.
  const featured = featuredFromEnv(vaults) ?? (existsSync(WATCHDOG_NOTES) ? null : prev?.featured ?? null);
  const site = { generatedAt: new Date().toISOString(), chainId: dep.chainId, vaults, sellers, agents, featured, uniswap };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(site, null, 2) + "\n");
  writeFileSync(FFWD_OUT, JSON.stringify(ffwd, null, 2) + "\n");
  writeFileSync(WATCHDOG_OUT, JSON.stringify(watchdog, null, 2) + "\n");
  console.log(`sync-data: watchdog ${watchdog.address ?? "none"}, ${watchdog.notes.length} note(s); agents ${agents.map((a) => a.name).join(", ") || "none"}; featured ${featured ? `${featured.vault} epoch ${featured.epoch}` : "by rule"}`);
  console.log(`sync-data: ${vaults.map((v) => `${v.key} epochs ${v.epochs.join(",")}`).join("; ")}; sellers ${sellers.join(", ")}; uniswap converter ${uniswap ? `${uniswap.converter}, ${Object.keys(uniswap.prices).length} conversion tx(s) priced` : "none"}; fast-forward (not Kleros): ${ffwd.vaults.length ? `${ffwd.vaults[0].address} epochs ${ffwd.vaults[0].epochs.join(",")}, ${ffwd.rulings.length} Claude juror rulings` : "none"}`);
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

type StateRow = { tx?: string; chainlink?: number | null; decision?: string };

/** Chainlink as the relayer recorded it at each conversion's block (packages/uniswap/state), by tx hash. */
function recordedPrices(): Map<string, number> {
  const out = new Map<string, number>();
  const add = (tx: string | undefined, cl: unknown) => {
    if (tx && TX.test(tx) && typeof cl === "number" && cl > 0) out.set(tx.toLowerCase(), cl);
  };
  try {
    const s = JSON.parse(readFileSync(UNISWAP_STATE, "utf8")) as { conversions?: { txs?: { tx?: string; rows?: StateRow[] }[] } };
    for (const t of s.conversions?.txs ?? []) for (const r of t.rows ?? []) add(r.tx ?? t.tx, r.chainlink);
  } catch {
    /* none */
  }
  try {
    if (existsSync(REFUNDER_STATUS)) {
      const s = JSON.parse(readFileSync(REFUNDER_STATUS, "utf8")) as { runs?: { rows?: StateRow[] }[] };
      for (const run of s.runs ?? []) for (const r of run.rows ?? []) add(r.tx, r.chainlink);
    }
  } catch {
    /* none */
  }
  return out;
}

/** Chainlink ETH/USD at the block of every converter event (RefundConverted or ConversionFellBack), keyed by tx hash:
 *  the price the relayer recorded at that block if the state files have it, else the Chainlink round in force at the
 *  block's time (latestRoundData + getRoundData on current state; never a historical-block eth_call). Entries from
 *  the previous run are kept when the chain cannot be read. */
async function conversionPrices(client: ReturnType<typeof createPublicClient>, converter: string, fromBlock: bigint, prev: Record<string, BakedPrice>): Promise<Record<string, BakedPrice>> {
  const out: Record<string, BakedPrice> = { ...prev };
  const recorded = recordedPrices();
  let blocks = new Map<string, bigint>();
  try {
    const to = await client.getBlockNumber();
    const CHUNK = 500_000n;
    for (let a = fromBlock; a <= to; a += CHUNK) {
      const b = a + CHUNK - 1n > to ? to : a + CHUNK - 1n;
      const logs = await client.getLogs({ address: getAddress(converter), events: converterEventsAbi, fromBlock: a, toBlock: b });
      for (const l of logs) if (l.transactionHash && l.blockNumber !== null) blocks.set(l.transactionHash.toLowerCase(), l.blockNumber);
    }
  } catch (e) {
    console.warn(`sync-data: could not read converter events (${(e as Error).message.split("\n")[0]}); keeping known prices`);
    blocks = new Map();
  }
  // Recorded conversions the log read missed still get their block (receipt), so their time is baked too.
  for (const tx of recorded.keys())
    if (!blocks.has(tx) && !out[tx])
      try {
        const r = await client.getTransactionReceipt({ hash: tx as Hex });
        blocks.set(tx, r.blockNumber);
      } catch {
        /* skip */
      }
  let latest: Round | null = null;
  const getRound = async (roundId: bigint): Promise<Round | null> => {
    try {
      const r = await client.readContract({ address: CHAINLINK_ETH_USD, abi: chainlinkAbi, functionName: "getRoundData", args: [roundId] });
      return { roundId: r[0], answer: r[1], updatedAt: Number(r[3]) };
    } catch {
      return null;
    }
  };
  for (const [tx, block] of blocks) {
    try {
      const time = Number((await client.getBlock({ blockNumber: block })).timestamp);
      if (!latest) {
        const r = await client.readContract({ address: CHAINLINK_ETH_USD, abi: chainlinkAbi, functionName: "latestRoundData" });
        latest = { roundId: r[0], answer: r[1], updatedAt: Number(r[3]) };
      }
      const round = await roundAtOrBefore(latest, time, getRound);
      const rec = recorded.get(tx);
      if (rec !== undefined) {
        if (round && Math.abs(answerToUsd(round.answer) - rec) > 1e-8) console.warn(`sync-data: ${tx}: recorded Chainlink ${rec} differs from the round at its time (${answerToUsd(round.answer)}); using the recorded price`);
        out[tx] = { chainlink: rec, time, source: "state", roundId: round && answerToUsd(round.answer) === rec ? round.roundId.toString() : null };
      } else if (round) out[tx] = { chainlink: answerToUsd(round.answer), time, source: "round", roundId: round.roundId.toString() };
      else console.warn(`sync-data: ${tx}: no Chainlink round found at block ${block}`);
    } catch (e) {
      console.warn(`sync-data: could not price ${tx} (${(e as Error).message.split("\n")[0]})`);
      const rec = recorded.get(tx);
      if (rec !== undefined && !out[tx]) out[tx] = { chainlink: rec, time: null, source: "state", roundId: null };
    }
  }
  // A recorded price is never lost because the chain was unreachable.
  for (const [tx, cl] of recorded) if (!out[tx]) out[tx] = { chainlink: cl, time: null, source: "state", roundId: null };
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;

/** FEATURED_EPOCH=<vault key>:<n> pins the home hero to one epoch; otherwise the page picks it by rule. */
function featuredFromEnv(vaults: { key: string; address: string; epochs: number[] }[]) {
  const raw = process.env.FEATURED_EPOCH;
  if (!raw) return null;
  const m = /^([A-Za-z0-9_-]+):(\d+)$/.exec(raw.trim());
  const v = m ? vaults.find((x) => x.key === m[1]) : undefined;
  if (!m || !v) throw new Error(`FEATURED_EPOCH must be <vault key>:<epoch>, one of ${vaults.map((x) => x.key).join(", ")}`);
  return { vault: v.address, epoch: Number(m[2]) };
}

type NoteRec = {
  schema?: string;
  network?: string;
  chainId?: number;
  vault?: string;
  epoch?: string;
  watchdog?: string;
  model?: string;
  checked?: { question?: string; nonce?: string; responseHash?: string; citation?: string; verdict?: string }[];
  claim?: { tx?: string; bondWei?: string } | null;
  note?: string;
};
type ReceiptRec = { network?: string; vault?: string; buyer?: string; nonce?: string; questionId?: string; responseHash?: string; body?: string; settlementTx?: string };

/** The live network's watchdog notes, each purchase joined to its receipt by nonce and response hash. Text is
 *  clipped; addresses, hashes and verdicts are validated. A note that does not parse is skipped. */
function watchdogData(chainId: number) {
  const empty = { address: null as string | null, notes: [] as unknown[] };
  if (!existsSync(WATCHDOG_NOTES)) return committedWatchdog() ?? empty;
  const receipts = new Map<string, ReceiptRec>();
  if (existsSync(WATCHDOG_RECEIPTS))
    for (const f of readdirSync(WATCHDOG_RECEIPTS).filter((x) => x.endsWith(".json"))) {
      try {
        const j = JSON.parse(readFileSync(join(WATCHDOG_RECEIPTS, f), "utf8")) as { receipts?: ReceiptRec[] };
        for (const r of j.receipts ?? []) if (r.nonce && r.network === "arbitrumSepolia") receipts.set(r.nonce.toLowerCase(), r);
      } catch {
        /* skip */
      }
    }
  const notes = [];
  let address: string | null = null;
  for (const f of readdirSync(WATCHDOG_NOTES).filter((x) => x.startsWith("arbitrumSepolia-") && x.endsWith(".json")).sort()) {
    let n: NoteRec;
    try {
      n = JSON.parse(readFileSync(join(WATCHDOG_NOTES, f), "utf8")) as NoteRec;
    } catch {
      continue;
    }
    if (n.schema !== "bellwether.watchdog-note.v1" || n.chainId !== chainId || !n.vault || !ADDR.test(n.vault) || !n.watchdog || !ADDR.test(n.watchdog) || !Array.isArray(n.checked)) continue;
    address = getAddress(n.watchdog);
    const purchases = n.checked
      .filter((c) => c.nonce && TX.test(c.nonce) && (c.verdict === "supported" || c.verdict === "unsupported"))
      .map((c) => {
        const r = receipts.get(c.nonce!.toLowerCase());
        const okReceipt = r && r.vault?.toLowerCase() === n.vault!.toLowerCase() && r.buyer?.toLowerCase() === n.watchdog!.toLowerCase() && r.responseHash?.toLowerCase() === c.responseHash?.toLowerCase();
        let question: string | null = null;
        let citationTitle: string | null = null;
        if (okReceipt && r!.body) {
          try {
            const b = JSON.parse(r!.body) as { question?: string; citation?: { title?: string } };
            question = typeof b.question === "string" ? b.question.slice(0, 300) : null;
            citationTitle = typeof b.citation?.title === "string" ? b.citation.title.slice(0, 200) : null;
          } catch {
            /* keep nulls */
          }
        }
        return {
          questionId: String(c.question ?? "").slice(0, 60),
          nonce: c.nonce!.toLowerCase(),
          responseHash: TX.test(c.responseHash ?? "") ? c.responseHash!.toLowerCase() : null,
          citation: typeof c.citation === "string" && /^https:\/\/github\.com\//.test(c.citation) ? c.citation.slice(0, 300) : null,
          citationTitle,
          question,
          verdict: c.verdict as "supported" | "unsupported",
          settlementTx: okReceipt && TX.test(r!.settlementTx ?? "") ? r!.settlementTx! : null,
        };
      });
    notes.push({
      vault: getAddress(n.vault),
      epoch: Number(n.epoch),
      watchdog: address,
      model: String(n.model ?? "").slice(0, 60),
      claimTx: n.claim?.tx && TX.test(n.claim.tx) ? n.claim.tx : null,
      bondWei: n.claim?.bondWei && /^\d+$/.test(n.claim.bondWei) ? n.claim.bondWei : null,
      note: String(n.note ?? "").slice(0, 3000),
      purchases,
    });
  }
  return { address, notes };
}

/** The watchdog data committed in src/generated, for a fresh clone that has no packages/watchdog/data (kept out of
 *  git): the build then shows the same watchdog story as the published site instead of dropping it. */
function committedWatchdog(): { address: string | null; notes: unknown[] } | null {
  if (!existsSync(WATCHDOG_OUT)) return null;
  try {
    const j = JSON.parse(readFileSync(WATCHDOG_OUT, "utf8")) as { address?: unknown; notes?: unknown };
    if (!Array.isArray(j.notes) || !(j.address === null || (typeof j.address === "string" && ADDR.test(j.address)))) return null;
    console.log(`sync-data: no ${WATCHDOG_NOTES}; keeping the committed watchdog notes (${j.notes.length})`);
    return { address: j.address === null ? null : getAddress(j.address as string), notes: j.notes };
  } catch {
    return null;
  }
}

/** Agent names that are not sellers (no vault behind them): the watchdog's ENS name, if it was registered on Sepolia. */
function agentNames(watchdog: string | null) {
  if (!existsSync(ENS_WATCHDOG)) return [];
  try {
    const s = JSON.parse(readFileSync(ENS_WATCHDOG, "utf8")) as { network?: string; steps?: Record<string, { done?: boolean }> };
    const done = s.network === "sepolia" && s.steps?.["subname:watchdog"]?.done && s.steps?.["records:watchdog"]?.done;
    return done ? [{ name: "watchdog.bellwether.eth", role: "watchdog", address: watchdog }] : [];
  } catch {
    return [];
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
