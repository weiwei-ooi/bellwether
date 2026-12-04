// A seller's ENS reputation record, computed from its vault(s) on Arbitrum Sepolia with read calls and
// event logs only (docs/spec/ens-layer.md §3). Two steps, so the math is testable on recorded data:
//   readVault(client, address)  -> VaultSnapshot  (chain reads, pinned to one block, JSON-serialisable)
//   computeRecord(snapshots)    -> SellerRecord   (pure)
//   toTextRecords(record)       -> the eth.bellwether.* text keys
import { formatUnits, getAddress, type Address, type Hex, type PublicClient } from "viem";
import { vaultAbi } from "@bellwether/ops/lib/chain.js";

export const ARB_SEPOLIA_CHAIN_ID = 421614;
/** ENSIP-11 coin type for Arbitrum Sepolia: 0x80000000 | 421614 = 2147905262 (the spec table says 2148905262: a typo). */
export const ARB_SEPOLIA_COIN_TYPE = 0x80000000n | 421614n;
/** URL pieces for the link records; the writer is deployed with the same three strings (setup.ts). */
export const KLEROS_CASE_PREFIX = "https://v2-testnet.kleros.builders/#/cases/";
export const KLEROS_CASE_SUFFIX = "/overview";
export const ARBISCAN_TX_PREFIX = "https://sepolia.arbiscan.io/tx/";
export const courtUrl = (id: bigint | number | string) => `${KLEROS_CASE_PREFIX}${id}${KLEROS_CASE_SUFFIX}`;
export const arbiscanTx = (h: string) => `${ARBISCAN_TX_PREFIX}${h}`;

/** Vault Status enum (BellwetherVault.sol): None, Open, Closed, InCourt, Ruled, Settled. */
export const Status = { None: 0, Open: 1, Closed: 2, InCourt: 3, Ruled: 4, Settled: 5 } as const;
export const STATUS_NAMES = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"] as const;

// ---------------------------------------------------------------- snapshot (chain reads)

/** Position of a log, for "latest" ordering. */
export type LogRef = { tx: Hex; block: string; logIndex: number };

export type VaultSnapshot = {
  chainId: number;
  vault: Address;
  readAtBlock: string;
  /** Deploy tx and block, the fallback source when nothing was filed or finalized yet. */
  deployTx?: Hex;
  deployBlock?: string;
  epochs: {
    id: number;
    status: number;
    liable: number;
    decided: number;
    sales: number;
    revenue: string;
    paidOut: string;
    /** N2-M1: epochView claimant and sampledAt (absent in older snapshots: then the epoch is never "lapsed"). */
    claimant?: Address;
    sampledAt?: string;
  }[];
  disputes: ({ disputeId: string; epoch: number; slot: number; ruled: boolean; ruling: number } & LogRef)[];
  refunds: ({ epoch: number; index: number; buyer: Address; amount: string; pushed: boolean } & LogRef)[];
  /** Finalized / Distributed / Expired / Equivocation / Lapsed logs: the txs that change the record. Lapsed is the
   *  v1 vault's own event for the same case as a lapsed epoch below. */
  outcomes: ({ event: "Finalized" | "Distributed" | "Expired" | "Equivocation" | "Lapsed"; epoch: number } & LogRef)[];
};

type Log = { transactionHash: Hex | null; blockNumber: bigint | null; logIndex: number | null; eventName?: string; args?: any };
const ref = (l: Log): LogRef => ({ tx: l.transactionHash as Hex, block: (l.blockNumber ?? 0n).toString(), logIndex: l.logIndex ?? 0 });

/** getLogs over [from, to]; on a range error, splits the range in two and retries (public RPCs cap ranges). */
async function logsChunked(client: PublicClient, address: Address, from: bigint, to: bigint): Promise<Log[]> {
  try {
    return (await client.getContractEvents({ address, abi: vaultAbi, fromBlock: from, toBlock: to, strict: true })) as Log[];
  } catch (e) {
    if (to - from < 1000n) throw e;
    const mid = (from + to) / 2n;
    return [...(await logsChunked(client, address, from, mid)), ...(await logsChunked(client, address, mid + 1n, to))];
  }
}

export async function readVault(
  client: PublicClient,
  vault: Address,
  opts: { fromBlock?: bigint; blockNumber?: bigint; deployTx?: Hex; deployBlock?: bigint } = {},
): Promise<VaultSnapshot> {
  // The chain id comes from the RPC, not the static chain config, so a mislabelled RPC is caught (review F6).
  const chainId = await client.getChainId();
  const blockNumber = opts.blockNumber ?? (await client.getBlockNumber());
  const read = (functionName: string, args: unknown[] = []) =>
    client.readContract({ address: vault, abi: vaultAbi, functionName, args, blockNumber } as any) as Promise<any>;

  const current = Number(await read("currentEpoch"));
  const epochs: VaultSnapshot["epochs"] = [];
  for (let id = 0; id <= current; id++) {
    const [ep, sales] = await Promise.all([read("epochView", [BigInt(id)]), read("salesCount", [BigInt(id)])]);
    epochs.push({
      id,
      status: Number(ep.status),
      liable: Number(ep.liable),
      decided: Number(ep.decided),
      sales: Number(sales),
      revenue: ep.revenue.toString(),
      paidOut: ep.paidOut.toString(),
      claimant: getAddress(ep.claimant),
      sampledAt: ep.sampledAt.toString(),
    });
  }

  const logs = await logsChunked(client, vault, opts.fromBlock ?? 0n, blockNumber);
  const disputes: VaultSnapshot["disputes"] = [];
  const refunds: VaultSnapshot["refunds"] = [];
  const outcomes: VaultSnapshot["outcomes"] = [];
  for (const l of logs) {
    const a = l.args ?? {};
    if (l.eventName === "DisputeFiled") {
      const info = await read("disputeInfo", [a.disputeId]);
      disputes.push({
        disputeId: a.disputeId.toString(),
        epoch: Number(a.epoch),
        slot: Number(a.slot),
        ruled: Boolean(info.ruled),
        ruling: Number(info.ruling),
        ...ref(l),
      });
    } else if (l.eventName === "Refund") {
      refunds.push({ epoch: Number(a.epoch), index: Number(a.index), buyer: a.buyer, amount: a.amount.toString(), pushed: a.pushed, ...ref(l) });
    } else if (l.eventName === "Finalized" || l.eventName === "Distributed" || l.eventName === "Expired" || l.eventName === "Equivocation" || l.eventName === "Lapsed") {
      outcomes.push({ event: l.eventName, epoch: Number(a.epoch), ...ref(l) });
    }
  }
  return {
    chainId,
    vault,
    readAtBlock: blockNumber.toString(),
    deployTx: opts.deployTx,
    deployBlock: (opts.deployBlock ?? opts.fromBlock)?.toString(),
    epochs,
    disputes,
    refunds,
    outcomes,
  };
}

// ---------------------------------------------------------------- statistics

/** Two-sided 95% normal quantile. */
export const Z95 = 1.959963984540054;

/** Wilson score interval for x successes in n trials. n = 0 gives [0, 1]. */
export function wilson(x: number, n: number, z = Z95): { lo: number; hi: number } {
  if (!Number.isInteger(x) || !Number.isInteger(n) || x < 0 || n < 0 || x > n) throw new Error(`wilson: bad counts ${x}/${n}`);
  if (n === 0) return { lo: 0, hi: 1 };
  const p = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  // Clamp float noise at the edges (x = 0 gives lo = 0 exactly in theory).
  return { lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

/** USDC base units (6 dp) to a string with at least 2 decimals and no trailing zeros beyond that: 1.8 -> "1.80", 0.008 -> "0.008". */
export function formatUsdc(micro: bigint): string {
  const s = formatUnits(micro, 6);
  const [i, f = ""] = s.split(".");
  return `${i}.${f.padEnd(2, "0")}`;
}

// ---------------------------------------------------------------- record

export type SellerRecord = {
  liable: number;
  decided: number;
  /** "0.40" (rounded up to hundredths, as the writer does), or "n/a" before any ruled epoch. */
  harmRate: string;
  /** ceil(10000 × liable / decided); 0 when decided = 0 (BellwetherENSWriter.harmRateBps). */
  harmRateBps: number;
  /** Wilson 95% bounds in bps, rounded outward (floor / ceil) so ciLow <= harmRate <= ciHigh holds in bps. */
  ciLowBps: number;
  ciHighBps: number;
  /** "0.11-0.77": the bps bounds formatted like the writer (low rounded down, high up, to hundredths). */
  ci95: string;
  /** Cases ruled 1 or 2 in court-ruled epochs: Σ epoch.decided over them (the vault's own count, so late
   *  rulings in a fail-safe epoch never count). decided == casesRuled + failsafeEpochs. */
  casesRuled: number;
  /** Epochs that went to court (or a fail-safe) and were ruled: status Ruled or Settled with decided > 0. */
  epochsRuled: number;
  /** Ruled epochs whose outcome is a fail-safe (Expired, Equivocation, or every case refused): liable =
   *  decided = 1, counted in the rate but not in casesRuled. The guard applies the harm rule to these
   *  sellers regardless of minCases (review F8). */
  failsafeEpochs: number;
  /** Sales in ruled epochs. */
  salesCovered: number;
  /** N2-M1: epochs refunded in full by expire() at VRF_TIMEOUT with no claim and no sample (nobody asked for a
   *  court, the word never came). Not a harm outcome: left out of the rate, the cases and failsafe-epochs. */
  lapsedEpochs: number;
  /** Σ Refund.amount (pushed or credited to owed), USDC base units. */
  refundedMicroUSDC: bigint;
  refundedUsdc: string;
  lastCaseId: bigint | null;
  lastCase: string;
  /** The seller's current vault (the last one listed). */
  vaultAddress: Address;
  vault: string;
  /** Source: the latest Finalized/Distributed/Expired/Equivocation tx; before any, the latest DisputeFiled tx;
   *  before any, the vault deploy tx. */
  sourceTx: Hex | null;
  source: string;
  /** Arbitrum block of the newest log this record reflects (source or last case); its timestamp is `updated`. */
  asOfBlock: bigint | null;
};

const after = (a: LogRef, b: LogRef) => BigInt(a.block) > BigInt(b.block) || (a.block === b.block && a.logIndex > b.logIndex);
function latest<T extends LogRef>(xs: T[]): T | undefined {
  return xs.reduce<T | undefined>((m, x) => (!m || after(x, m) ? x : m), undefined);
}

/** Aggregates one seller's vault snapshots (oldest first; the last one is the current vault). Pure. */
export function computeRecord(snaps: VaultSnapshot[]): SellerRecord {
  if (snaps.length === 0) throw new Error("computeRecord: no vaults");
  let liable = 0,
    decided = 0,
    epochsRuled = 0,
    salesCovered = 0,
    casesRuled = 0,
    failsafeEpochs = 0,
    lapsedEpochs = 0;
  let refunded = 0n,
    paidOutSum = 0n;
  const outcomes: LogRef[] = [];
  const filed: (LogRef & { disputeId: string })[] = [];
  for (const s of snaps) {
    const failsafeByEvent = new Set(s.outcomes.filter((o) => o.event === "Expired" || o.event === "Equivocation").map((o) => o.epoch));
    const equivocated = new Set(s.outcomes.filter((o) => o.event === "Equivocation").map((o) => o.epoch));
    const lapsedByEvent = new Set(s.outcomes.filter((o) => o.event === "Lapsed").map((o) => o.epoch));
    const judged = new Set(s.disputes.filter((d) => d.ruled && (d.ruling === 1 || d.ruling === 2)).map((d) => d.epoch));
    for (const e of s.epochs) {
      // N2-M1: an unclaimed epoch that expired at VRF_TIMEOUT without a sample (anyone can make one sale straight
      // into the vault and let it lapse) measured nothing: refunded, but not a harm datapoint.
      // Ruled with no claim and no sample can only be expire() at VRF_TIMEOUT (Lapsed on a v1 vault, Expired on the
      // deployed ones) or an equivocation proof (which stays a fail-safe).
      const lapsed = lapsedByEvent.has(e.id) || (!equivocated.has(e.id) && e.claimant !== undefined && /^0x0{40}$/i.test(e.claimant) && e.sampledAt === "0");
      if ((e.status === Status.Ruled || e.status === Status.Settled) && e.decided > 0 && lapsed) {
        lapsedEpochs++;
        paidOutSum += BigInt(e.paidOut);
        continue;
      }
      if ((e.status === Status.Ruled || e.status === Status.Settled) && e.decided > 0) {
        liable += e.liable;
        decided += e.decided;
        epochsRuled++;
        salesCovered += e.sales;
        // Fail-safe: expire(), proveEquivocation(), or finalize() with every case refused (no ruling 1/2).
        if (failsafeByEvent.has(e.id) || !judged.has(e.id)) {
          if (e.liable !== 1 || e.decided !== 1) throw new Error(`computeRecord: fail-safe epoch ${e.id} is ${e.liable}/${e.decided}, not 1/1`);
          failsafeEpochs++;
        } else casesRuled += e.decided;
      }
      paidOutSum += BigInt(e.paidOut);
    }
    for (const d of s.disputes) filed.push(d);
    for (const r of s.refunds) refunded += BigInt(r.amount);
    outcomes.push(...s.outcomes);
  }
  // Refund events and the epochs' paidOut are two views of the same money; they must agree.
  if (refunded !== paidOutSum) throw new Error(`computeRecord: Σ Refund (${refunded}) != Σ paidOut (${paidOutSum})`);

  const cur = snaps[snaps.length - 1];
  const { lo, hi } = wilson(liable, decided);
  const lastCase = latest(filed);
  const srcLog: LogRef | undefined =
    latest(outcomes) ?? lastCase ?? (cur.deployTx ? { tx: cur.deployTx, block: cur.deployBlock ?? "0", logIndex: 0 } : undefined);
  const src = srcLog?.tx ?? null;
  const asOf = [srcLog, lastCase].filter((x): x is LogRef => !!x).map((x) => BigInt(x.block));
  const harmRateBps = harmRateBpsOf(liable, decided);
  const ciLowBps = Math.min(harmRateBps, Math.max(0, Math.floor(lo * 10000 + 1e-9)));
  const ciHighBps = Math.max(harmRateBps, Math.min(10000, Math.ceil(hi * 10000 - 1e-9)));
  return {
    liable,
    decided,
    harmRate: decided === 0 ? "n/a" : bpsCeil(harmRateBps),
    harmRateBps,
    ciLowBps,
    ciHighBps,
    ci95: `${bpsFloor(ciLowBps)}-${bpsCeil(ciHighBps)}`,
    casesRuled,
    epochsRuled,
    failsafeEpochs,
    salesCovered,
    lapsedEpochs,
    refundedMicroUSDC: refunded,
    refundedUsdc: formatUsdc(refunded),
    lastCaseId: lastCase ? BigInt(lastCase.disputeId) : null,
    lastCase: lastCase ? courtUrl(lastCase.disputeId) : "",
    vaultAddress: cur.vault,
    vault: `eip155:${cur.chainId}:${cur.vault}`,
    sourceTx: src,
    source: src ? arbiscanTx(src) : "",
    asOfBlock: asOf.length ? asOf.reduce((a, b) => (a > b ? a : b)) : null,
  };
}

// ---------------------------------------------------------------- writer mirror (BellwetherENSWriter.formatRecord)

/** ceil(10000 × liable / decided), 0 when decided = 0: BellwetherENSWriter.harmRateBps (exact integer math). */
export const harmRateBpsOf = (liable: number, decided: number) =>
  decided === 0 ? 0 : Number((BigInt(liable) * 10000n + BigInt(decided) - 1n) / BigInt(decided));
/** 4000 -> "0.40", 3334 -> "0.34", 2001 -> "0.21": round UP to hundredths (harm rate, CI upper bound), as the writer. */
export const bpsCeil = (bps: number) => hundredths(Math.floor((bps + 99) / 100));
/** 1176 -> "0.11": round DOWN to hundredths (CI lower bound), as the writer. */
export const bpsFloor = (bps: number) => hundredths(Math.floor(bps / 100));
/** 1_800_000 -> "1.80", 5_000 -> "0.01": round half up to cents, as the writer does on chain. */
export const microToDecimal = (micro: bigint) => hundredths(Number((micro + 5_000n) / 10_000n));
const hundredths = (h: number) => `${Math.floor(h / 100)}.${String(h % 100).padStart(2, "0")}`;

/** BellwetherENSWriter.Record (packages/contracts/src/ens/BellwetherENSWriter.sol). */
export type WriterRecord = {
  epochsRuled: bigint;
  casesRuled: bigint;
  salesCovered: bigint;
  refundedMicroUSDC: bigint;
  liable: bigint;
  decided: bigint;
  failsafeEpochs: bigint;
  ciLowBps: number;
  ciHighBps: number;
  vault: Address;
  lastCaseId: bigint;
  sourceTx: Hex;
  updated: string;
};

export const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

export function toWriterRecord(r: SellerRecord, updated: Date): WriterRecord {
  if (!r.sourceTx) throw new Error("toWriterRecord: no source tx (the writer requires one)");
  return {
    epochsRuled: BigInt(r.epochsRuled),
    casesRuled: BigInt(r.casesRuled),
    salesCovered: BigInt(r.salesCovered),
    refundedMicroUSDC: r.refundedMicroUSDC,
    liable: BigInt(r.liable),
    decided: BigInt(r.decided),
    failsafeEpochs: BigInt(r.failsafeEpochs),
    ciLowBps: r.ciLowBps,
    ciHighBps: r.ciHighBps,
    vault: r.vaultAddress,
    lastCaseId: r.lastCaseId ?? 0n,
    sourceTx: r.sourceTx,
    updated: isoSeconds(updated),
  };
}

/** Bellwether text keys (ENSIP-5 reverse-dot). `updated` is excluded from change detection. */
export const TEXT_KEYS = [
  "eth.bellwether.harm-rate",
  "eth.bellwether.harm-rate.ci95",
  "eth.bellwether.cases",
  "eth.bellwether.epochs",
  "eth.bellwether.refunded-usdc",
  "eth.bellwether.sales",
  "eth.bellwether.last-case",
  "eth.bellwether.vault",
  "eth.bellwether.source",
  "eth.bellwether.updated",
  "eth.bellwether.failsafe-epochs",
] as const;
export type TextKey = (typeof TEXT_KEYS)[number];

/** The text values the writer would set, in TEXT_KEYS order: a TS mirror of BellwetherENSWriter.formatRecord
 *  (sync prefers the on-chain view when a writer is deployed and checks the two agree). Note the writer has
 *  no "n/a": before any ruled epoch it writes harm-rate "0.00" with cases "0" and ci "0.00-1.00". */
export function toTextRecords(r: SellerRecord, updated: Date = new Date()): Record<TextKey, string> {
  const w = toWriterRecord({ ...r, sourceTx: r.sourceTx ?? (`0x${"0".repeat(64)}` as Hex) }, updated);
  return {
    "eth.bellwether.harm-rate": bpsCeil(harmRateBpsOf(Number(w.liable), Number(w.decided))),
    "eth.bellwether.harm-rate.ci95": `${bpsFloor(w.ciLowBps)}-${bpsCeil(w.ciHighBps)}`,
    "eth.bellwether.cases": w.casesRuled.toString(),
    "eth.bellwether.epochs": w.epochsRuled.toString(),
    "eth.bellwether.refunded-usdc": microToDecimal(w.refundedMicroUSDC),
    "eth.bellwether.sales": w.salesCovered.toString(),
    "eth.bellwether.last-case": w.lastCaseId === 0n ? "" : courtUrl(w.lastCaseId),
    "eth.bellwether.vault": `eip155:${ARB_SEPOLIA_CHAIN_ID}:${getAddress(w.vault)}`,
    "eth.bellwether.source": arbiscanTx(w.sourceTx),
    "eth.bellwether.updated": w.updated,
    "eth.bellwether.failsafe-epochs": w.failsafeEpochs.toString(),
  };
}

/** JSON-safe copy (bigint → string) for status files and fixtures. */
export function recordJson(r: SellerRecord) {
  return {
    ...r,
    refundedMicroUSDC: r.refundedMicroUSDC.toString(),
    lastCaseId: r.lastCaseId?.toString() ?? null,
    asOfBlock: r.asOfBlock?.toString() ?? null,
  };
}
