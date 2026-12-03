// Live reads from Arbitrum Sepolia: the Bellwether vaults, KlerosCore, DisputeKitClassic and the EvidenceModule.
// Everything the dashboard shows comes through here, in the browser, at page load. Read-only: no wallet, no
// signing, no transaction is ever built.
import {
  createPublicClient,
  fallback,
  getAddress,
  http,
  parseEventLogs,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import { arbitrumSepolia } from "viem/chains";
import { disputeKitAbi, evidenceAbi, klerosCoreAbi, vaultAbi } from "./abi";
import { cached, pool } from "./cache";
import { ARB_RPCS, DISPUTE_KIT_CLASSIC, EVIDENCE_MODULE, KLEROS_CORE, SITE, knownVault } from "./config";
import { mapSlots, type DisputeRuling, type RawSlot, type SampledSale } from "./sample";
import { parseCaseFile, parseEvidence, type CaseFile } from "./caseFile";
import { clip } from "./safe";

// ---------------------------------------------------------------- client

let _arb: PublicClient | null = null;
export function arbClient(): PublicClient {
  if (!_arb)
    _arb = createPublicClient({
      chain: arbitrumSepolia,
      transport: fallback(ARB_RPCS.map((u) => http(u, { timeout: 25_000, retryCount: 1, retryDelay: 400 }))),
      batch: { multicall: { wait: 8 } },
    }) as PublicClient;
  return _arb;
}

const TTL = 20_000; // state reads
const LOG_TTL = 30_000;
const IMMUTABLE_TTL = 24 * 3600_000; // block timestamps, evidence of a filed case

// ---------------------------------------------------------------- logs

/** Public RPCs cap getLogs ranges (publicnode: 50k blocks). Try the whole range first; on error, chunk. */
const CHUNK = 50_000n;

export async function getLogsChunked(fetchRange: (from: bigint, to: bigint) => Promise<Log[]>, from: bigint, to: bigint): Promise<Log[]> {
  if (from > to) return [];
  try {
    return await fetchRange(from, to);
  } catch (e) {
    if (to - from < CHUNK) throw e;
    const ranges: [bigint, bigint][] = [];
    for (let s = from; s <= to; s += CHUNK) ranges.push([s, s + CHUNK - 1n > to ? to : s + CHUNK - 1n]);
    const parts = await pool(
      ranges.map(([a, b]) => () => fetchRange(a, b)),
      3,
    );
    return parts.flat();
  }
}

export async function latestBlock(): Promise<bigint> {
  return cached("latest", { ttlMs: 8_000, persist: false }, () => arbClient().getBlockNumber());
}

/** Deploy block of a vault: from the deployments file, else found by binary search on getCode (unknown vaults). */
export async function deployBlockOf(vault: Address): Promise<bigint> {
  const k = knownVault(vault);
  if (k) return BigInt(k.deployBlock);
  return cached(`deploy:${vault.toLowerCase()}`, { ttlMs: IMMUTABLE_TTL }, async () => {
    const c = arbClient();
    let hi = await latestBlock();
    const code = await c.getCode({ address: vault, blockNumber: hi });
    if (!code || code === "0x") throw new Error(`no contract at ${vault} on Arbitrum Sepolia`);
    let lo = 0n;
    while (lo < hi) {
      const mid = (lo + hi) / 2n;
      const c2 = await c.getCode({ address: vault, blockNumber: mid }).catch(() => "0x" as Hex);
      if (c2 && c2 !== "0x") hi = mid;
      else lo = mid + 1n;
    }
    return lo;
  });
}

export type VLog = {
  eventName: string;
  args: Record<string, any>;
  blockNumber: bigint;
  txHash: Hex;
  logIndex: number;
};

/** Every event a vault ever emitted, decoded, oldest first. */
export async function vaultLogs(vault: Address): Promise<VLog[]> {
  const key = `vlogs:${vault.toLowerCase()}`;
  return cached(key, { ttlMs: LOG_TTL }, async () => {
    const c = arbClient();
    const [from, to] = await Promise.all([deployBlockOf(vault), latestBlock()]);
    const raw = await getLogsChunked((a, b) => c.getLogs({ address: vault, fromBlock: a, toBlock: b }), from, to);
    const parsed = parseEventLogs({ abi: vaultAbi, logs: raw, strict: true });
    return parsed
      .map((l) => ({
        eventName: l.eventName as string,
        args: l.args as Record<string, any>,
        blockNumber: l.blockNumber as bigint,
        txHash: l.transactionHash as Hex,
        logIndex: l.logIndex as number,
      }))
      .sort((x, y) => (x.blockNumber === y.blockNumber ? x.logIndex - y.logIndex : x.blockNumber < y.blockNumber ? -1 : 1));
  });
}

export async function blockTimes(blocks: bigint[]): Promise<Map<string, number>> {
  const uniq = [...new Set(blocks.map((b) => b.toString()))];
  const out = new Map<string, number>();
  await pool(
    uniq.map((b) => async () => {
      const t = await cached(`btime:${b}`, { ttlMs: IMMUTABLE_TTL }, async () => Number((await arbClient().getBlock({ blockNumber: BigInt(b) })).timestamp));
      out.set(b, t);
    }),
    4,
  );
  return out;
}

// ---------------------------------------------------------------- vault state

export const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"] as const;
export type StatusName = (typeof STATUS)[number];

export type VaultInfo = {
  address: Address;
  key: string | null;
  sellerName: string;
  k: number;
  spares: number;
  price: bigint;
  auditBps: number;
  currentEpoch: number;
  holdback: number;
  epochDuration: number;
  disclosureWindow: number;
  seller: Address;
  signer: Address;
};

export async function vaultInfo(vault: Address): Promise<VaultInfo> {
  return cached(`vinfo:${vault.toLowerCase()}`, { ttlMs: TTL }, async () => {
    const c = arbClient();
    const r = (functionName: any) => c.readContract({ address: vault, abi: vaultAbi, functionName } as any) as Promise<any>;
    const [sellerName, k, spares, price, auditBps, currentEpoch, holdback, epochDuration, disclosureWindow, seller, signer] = await Promise.all([
      r("sellerName"),
      r("k"),
      r("spares"),
      r("price"),
      r("auditBps"),
      r("currentEpoch"),
      r("holdback"),
      r("epochDuration"),
      r("disclosureWindow"),
      r("seller"),
      r("signer"),
    ]);
    return {
      address: getAddress(vault),
      key: knownVault(vault)?.key ?? null,
      sellerName: clip(sellerName, 60),
      k: Number(k),
      spares: Number(spares),
      price: price as bigint,
      auditBps: Number(auditBps),
      currentEpoch: Number(currentEpoch),
      holdback: Number(holdback),
      epochDuration: Number(epochDuration),
      disclosureWindow: Number(disclosureWindow),
      seller,
      signer,
    };
  });
}

export type EpochState = {
  n: number;
  status: StatusName;
  openedAt: number;
  closedAt: number;
  holdbackEnd: number;
  sampledAt: number;
  revenue: bigint;
  paidOut: bigint;
  liable: number;
  decided: number;
  audited: boolean;
  wordSet: boolean;
  released: boolean;
  claimant: Address | null;
  sales: number;
  court: { primary: number; m: number; nextSpare: number };
  slots: RawSlot[];
};

const ZERO = "0x0000000000000000000000000000000000000000";

export async function epochState(vault: Address, n: number): Promise<EpochState> {
  return cached(`ep:${vault.toLowerCase()}:${n}`, { ttlMs: TTL }, async () => {
    const c = arbClient();
    const id = BigInt(n);
    const [ep, sales, court, slots] = await Promise.all([
      c.readContract({ address: vault, abi: vaultAbi, functionName: "epochView", args: [id] }),
      c.readContract({ address: vault, abi: vaultAbi, functionName: "salesCount", args: [id] }),
      c.readContract({ address: vault, abi: vaultAbi, functionName: "courts", args: [id] }),
      c.readContract({ address: vault, abi: vaultAbi, functionName: "slotsOf", args: [id] }),
    ]);
    const e = ep as any;
    const ct = court as readonly [number, number, number];
    return {
      n,
      status: STATUS[Number(e.status)] ?? "None",
      openedAt: Number(e.openedAt),
      closedAt: Number(e.closedAt),
      holdbackEnd: Number(e.holdbackEnd),
      sampledAt: Number(e.sampledAt),
      revenue: e.revenue as bigint,
      paidOut: e.paidOut as bigint,
      liable: Number(e.liable),
      decided: Number(e.decided),
      audited: Boolean(e.audited),
      wordSet: Boolean(e.wordSet),
      released: Boolean(e.released),
      claimant: e.claimant && e.claimant !== ZERO ? (e.claimant as Address) : null,
      sales: Number(sales),
      court: { primary: Number(ct[0]), m: Number(ct[1]), nextSpare: Number(ct[2]) },
      slots: (slots as readonly any[]).map((s) => ({
        saleIndex: Number(s.saleIndex),
        disclosed: Boolean(s.disclosed),
        filed: Boolean(s.filed),
        replacedByPlus1: Number(s.replacedByPlus1),
        disputeId: s.disputeId as bigint,
        responseHash: s.responseHash as `0x${string}`,
        responseCid: String(s.responseCid ?? ""),
      })),
    };
  });
}

export const isRuled = (s: StatusName) => s === "Ruled" || s === "Settled";

/** Human label for an epoch status ("InCourt" -> "In court"). */
export const statusText = (s: StatusName) => (s === "InCourt" ? "In court" : s === "None" ? "Not opened" : s);

/** The epoch id is past the vault's current epoch: not a read failure, so the page says so instead of "retry". */
export class EpochNotFound extends Error {
  constructor(
    public readonly n: number,
    public readonly current: number,
  ) {
    super(`The vault is at epoch ${current}; epoch ${n} has not been opened`);
    this.name = "EpochNotFound";
  }
}

// ---------------------------------------------------------------- vault list (home, seller)

export type EpochSummary = EpochState & { vault: Address };
export type VaultSummary = VaultInfo & { epochs: EpochSummary[]; deployBlock: bigint };

export async function vaultSummary(vault: Address): Promise<VaultSummary> {
  const info = await vaultInfo(vault);
  const ids = Array.from({ length: info.currentEpoch + 1 }, (_, i) => i);
  const epochs = await Promise.all(ids.map(async (n) => ({ ...(await epochState(vault, n)), vault: info.address })));
  return { ...info, epochs, deployBlock: await deployBlockOf(vault) };
}

/** Every vault in packages/ops/deployments (build time), with live state. */
export async function listVaults(): Promise<VaultSummary[]> {
  return Promise.all(SITE.vaults.map((v) => vaultSummary(v.address)));
}

// ---------------------------------------------------------------- one epoch, in full

export type SaleRow = { index: number; buyer: Address; amount: bigint; nonce: Hex; txHash: Hex | null; block: bigint | null };
export type RefundRow = { index: number; buyer: Address; amount: bigint; pushed: boolean; txHash: Hex; block: bigint };
export type KlerosStatus = { period: number; ruled: boolean; currentRuling: number; tied: boolean; courtId: number; lastPeriodChange: number };
export type TxRef = { hash: Hex; block: bigint; label?: string };
export type TimelineStep = {
  key: string;
  label: string;
  state: "done" | "now" | "pending" | "skipped";
  detail: string;
  time: number | null;
  txs: TxRef[];
};

export type EpochData = {
  info: VaultInfo;
  state: EpochState;
  sales: SaleRow[];
  refunds: Map<number, RefundRow>;
  sample: SampledSale[];
  kleros: Map<string, KlerosStatus>;
  origin: "claim" | "audit" | "none" | "pending";
  claimTx: TxRef | null;
  finalizeTx: TxRef | null;
  distributeTxs: TxRef[];
  fileTxs: Map<string, TxRef>;
  timeline: TimelineStep[];
  fromBlock: bigint;
  readAt: number;
};

export async function disputeRulings(vault: Address, ids: string[]): Promise<Map<string, DisputeRuling>> {
  const c = arbClient();
  const res = await Promise.all(
    ids.map((id) =>
      cached(`vdisp:${vault.toLowerCase()}:${id}`, { ttlMs: TTL }, async () => {
        const d = (await c.readContract({ address: vault, abi: vaultAbi, functionName: "disputes", args: [BigInt(id)] })) as readonly any[];
        return { ruled: Boolean(d[3]), ruling: Number(d[4]) } satisfies DisputeRuling;
      }),
    ),
  );
  return new Map(ids.map((id, i) => [id, res[i]]));
}

export async function klerosStatus(ids: string[]): Promise<Map<string, KlerosStatus>> {
  const c = arbClient();
  const res = await Promise.all(
    ids.map((id) =>
      cached(`kl:${id}`, { ttlMs: TTL }, async () => {
        const [d, r] = await Promise.all([
          c.readContract({ address: KLEROS_CORE, abi: klerosCoreAbi, functionName: "disputes", args: [BigInt(id)] }),
          c.readContract({ address: KLEROS_CORE, abi: klerosCoreAbi, functionName: "currentRuling", args: [BigInt(id)] }),
        ]);
        return {
          courtId: Number(d[0]),
          period: Number(d[2]),
          ruled: Boolean(d[3]),
          lastPeriodChange: Number(d[4]),
          currentRuling: Number(r[0]),
          tied: Boolean(r[1]),
        } satisfies KlerosStatus;
      }),
    ),
  );
  return new Map(ids.map((id, i) => [id, res[i]]));
}

const ofEpoch = (logs: VLog[], n: number, name: string) => logs.filter((l) => l.eventName === name && l.args.epoch !== undefined && Number(l.args.epoch) === n);
const ref = (l: VLog, label?: string): TxRef => ({ hash: l.txHash, block: l.blockNumber, label });
function uniqTx(ls: VLog[], label?: (l: VLog, i: number) => string): TxRef[] {
  const seen = new Set<string>();
  const out: TxRef[] = [];
  ls.forEach((l, i) => {
    if (seen.has(l.txHash)) return;
    seen.add(l.txHash);
    out.push(ref(l, label?.(l, i)));
  });
  return out;
}

export async function loadEpoch(vault: Address, n: number): Promise<EpochData> {
  const [info, state, logs] = await Promise.all([vaultInfo(vault), epochState(vault, n), vaultLogs(vault)]);
  if (n > info.currentEpoch) throw new EpochNotFound(n, info.currentEpoch);

  // Sales: the Sale events carry the tx hash; amounts and buyers are cross-checked by count with salesCount.
  const saleLogs = ofEpoch(logs, n, "Sale");
  const sales: SaleRow[] = saleLogs
    .map((l) => ({ index: Number(l.args.index), buyer: l.args.from as Address, amount: l.args.value as bigint, nonce: l.args.nonce as Hex, txHash: l.txHash, block: l.blockNumber }))
    .sort((a, b) => a.index - b.index);
  if (sales.length !== state.sales) {
    // Logs lag the state read (new sales since): fill gaps from salesPage so every dot exists.
    const c = arbClient();
    const page = (await c.readContract({ address: vault, abi: vaultAbi, functionName: "salesPage", args: [BigInt(n), 0n, BigInt(state.sales)] })) as readonly any[];
    const byIndex = new Map(sales.map((s) => [s.index, s]));
    for (let i = 0; i < page.length; i++)
      if (!byIndex.has(i)) byIndex.set(i, { index: i, buyer: page[i].buyer, amount: page[i].amount as bigint, nonce: page[i].nonce, txHash: null, block: null });
    sales.splice(0, sales.length, ...[...byIndex.values()].sort((a, b) => a.index - b.index));
  }

  const refunds = new Map<number, RefundRow>();
  for (const l of ofEpoch(logs, n, "Refund"))
    refunds.set(Number(l.args.index), { index: Number(l.args.index), buyer: l.args.buyer, amount: l.args.amount, pushed: Boolean(l.args.pushed), txHash: l.txHash, block: l.blockNumber });

  const filedLogs = ofEpoch(logs, n, "DisputeFiled");
  const fileTxs = new Map<string, TxRef>(filedLogs.map((l) => [String(l.args.disputeId), ref(l)]));
  const ids = state.slots.filter((s) => s.filed).map((s) => s.disputeId.toString());
  const [rulings, kleros] = await Promise.all([disputeRulings(vault, ids), klerosStatus(ids)]);
  const sample = mapSlots(state.slots, state.court, rulings);

  const claim = ofEpoch(logs, n, "ClaimOpened")[0];
  const auditedLog = ofEpoch(logs, n, "Audited").find((l) => l.args.audited);
  const origin: EpochData["origin"] = state.claimant ? "claim" : state.audited ? "audit" : state.wordSet ? "none" : "pending";
  const finalized = ofEpoch(logs, n, "Finalized")[0] ?? ofEpoch(logs, n, "Expired")[0] ?? ofEpoch(logs, n, "Equivocation")[0];
  const distributed = ofEpoch(logs, n, "Distributed");
  const refundLogs = ofEpoch(logs, n, "Refund");

  const timeline = buildTimeline({ state, logs, n, ids, sample, claim, auditedLog, refundLogs, info });
  const times = await blockTimes(timeline.flatMap((s) => s.txs.slice(0, 1).map((t) => t.block)));
  for (const s of timeline) if (s.time === null && s.txs[0]) s.time = times.get(s.txs[0].block.toString()) ?? null;

  return {
    info,
    state,
    sales,
    refunds,
    sample,
    kleros,
    origin,
    claimTx: claim ? ref(claim) : null,
    finalizeTx: finalized ? ref(finalized) : null,
    distributeTxs: uniqTx([...refundLogs, ...distributed]),
    fileTxs,
    timeline,
    fromBlock: await deployBlockOf(vault),
    readAt: Date.now(),
  };
}

function buildTimeline(x: {
  state: EpochState;
  logs: VLog[];
  n: number;
  ids: string[];
  sample: SampledSale[];
  claim: VLog | undefined;
  auditedLog: VLog | undefined;
  refundLogs: VLog[];
  info: VaultInfo;
}): TimelineStep[] {
  const { state, logs, n } = x;
  const ev = (name: string) => ofEpoch(logs, n, name);
  const steps: TimelineStep[] = [];
  const push = (key: string, label: string, done: boolean, detail: string, txs: TxRef[], time: number | null = null) =>
    steps.push({ key, label, state: done ? "done" : "pending", detail, time, txs });

  const sales = ev("Sale");
  push("sales", "Sales", sales.length > 0, `${state.sales} sale${state.sales === 1 ? "" : "s"} paid into the vault (x402)`, sales.length ? [ref(sales[0], "first sale"), ...(sales.length > 1 ? [ref(sales[sales.length - 1], "last sale")] : [])] : [], state.openedAt || null);
  const closed = ev("EpochClosed")[0];
  push("close", "Close", !!closed, closed ? "epoch closed; holdback starts" : "epoch still open", closed ? [ref(closed)] : [], state.closedAt || null);
  if (x.claim) push("origin", "Claim", true, "a buyer opened a claim and posted the court fees", [ref(x.claim)]);
  else if (state.audited) push("origin", "Audit", true, "the VRF word selected this epoch for audit", x.auditedLog ? [ref(x.auditedLog)] : ev("RandomnessFulfilled").map((l) => ref(l)));
  else if (state.wordSet) steps.push({ key: "origin", label: "No claim, no audit", state: "skipped", detail: "nobody claimed and the audit lottery passed: no court", time: null, txs: [] });
  else push("origin", "Claim or audit", false, "open until the holdback ends", []);
  const req = ev("RandomnessRequested");
  const ful = ev("RandomnessFulfilled");
  push("vrf", "VRF", ful.length > 0, ful.length ? "Chainlink VRF returned the random word" : req.length ? "randomness requested" : "waiting for randomness", [...req.map((l) => ref(l, "request")), ...ful.map((l) => ref(l, "fulfil"))]);
  const drawn = ev("SampleDrawn")[0];
  const goesToCourt = !!x.claim || state.audited;
  const skipCourt = state.wordSet && !goesToCourt;
  const courtStep = (key: string, label: string, done: boolean, detail: string, txs: TxRef[], time: number | null = null) =>
    skipCourt ? steps.push({ key, label, state: "skipped", detail: "no court for this epoch", time: null, txs: [] }) : push(key, label, done, detail, txs, time);
  courtStep("sample", "Sample", !!drawn, drawn ? `${state.court.primary} sales drawn for court, ${state.court.m - state.court.primary} spare${state.court.m - state.court.primary === 1 ? "" : "s"}` : "not drawn yet", drawn ? [ref(drawn)] : [], state.sampledAt || null);
  const disc = ev("Disclosed");
  courtStep("disclosure", "Disclosure", disc.length > 0, disc.length ? `the seller disclosed ${disc.length} signed response${disc.length === 1 ? "" : "s"}` : "waiting for the seller's disclosures", uniqTx(disc));
  const filed = ev("DisputeFiled");
  courtStep("filed", "Filed", filed.length > 0, filed.length ? `${filed.length} dispute${filed.length === 1 ? "" : "s"} filed in Kleros court 8` : "not filed yet", uniqTx(filed));
  const idSet = new Set(x.ids);
  const rulingLogs = logs.filter((l) => l.eventName === "Ruling" && idSet.has(String(l.args._disputeID)));
  const fin = ev("Finalized")[0] ?? ev("Expired")[0] ?? ev("Equivocation")[0];
  courtStep(
    "ruled",
    "Ruled",
    !!fin,
    fin ? `court-measured harm rate ${state.liable}/${state.decided}` : rulingLogs.length ? `${rulingLogs.length} of ${filed.length} rulings in` : "jurors are deciding",
    [...uniqTx(rulingLogs, () => "ruling"), ...(fin ? [ref(fin, "finalize")] : [])],
  );
  const dist = ev("Distributed")[0];
  courtStep("distributed", "Distributed", !!dist, dist ? (state.liable > 0 ? `${x.refundLogs.length} buyers refunded` : "nothing to refund (0 liable)") : "after the ruling", dist ? uniqTx([...x.refundLogs, dist], (_l, i) => (i === 0 ? "refunds" : "")) : []);
  const rel = ev("Released")[0];
  push("released", "Released", !!rel, rel ? "the seller's remainder was released" : "after the holdback (and the court, if any)", rel ? [ref(rel)] : []);
  // The first pending step is "now".
  const firstPending = steps.find((s) => s.state === "pending");
  if (firstPending && state.status !== "Settled") firstPending.state = "now";
  return steps;
}

// ---------------------------------------------------------------- jurors and case files

export type Justification = { disputeId: string; juror: Address; choice: number; votes: number; justification: string; txHash: Hex; block: bigint };

export async function justifications(ids: string[], fromBlock: bigint): Promise<Map<string, Justification[]>> {
  const out = new Map<string, Justification[]>(ids.map((i) => [i, []]));
  if (!ids.length) return out;
  const key = `vote:${[...ids].sort().join(",")}`;
  const list = await cached(key, { ttlMs: LOG_TTL }, async () => {
    const c = arbClient();
    const to = await latestBlock();
    const raw = await getLogsChunked(
      (a, b) => c.getLogs({ address: DISPUTE_KIT_CLASSIC, event: disputeKitAbi[0], args: { _coreDisputeID: ids.map(BigInt) } as any, fromBlock: a, toBlock: b }) as Promise<Log[]>,
      fromBlock,
      to,
    );
    return parseEventLogs({ abi: disputeKitAbi, logs: raw }).map((l) => ({
      disputeId: String(l.args._coreDisputeID),
      juror: l.args._juror,
      choice: Number(l.args._choice),
      votes: l.args._voteIDs.length,
      justification: clip(l.args._justification, 6000),
      txHash: l.transactionHash as Hex,
      block: l.blockNumber as bigint,
    }));
  });
  for (const j of list) out.get(j.disputeId)?.push(j);
  return out;
}

export type CaseEvidence = { disputeId: string; caseFile: CaseFile | null; txHash: Hex; party: Address; others: number };

/** The Case file for each dispute: the earliest Evidence whose fileURI is the slot's disclosed response (anyone can
 *  submit evidence, so a look-alike "Case file" from someone else is ignored). */
export async function caseFiles(disputes: { id: string; responseCid: string | null }[], fromBlock: bigint): Promise<Map<string, CaseEvidence>> {
  const out = new Map<string, CaseEvidence>();
  if (!disputes.length) return out;
  const ids = disputes.map((d) => d.id);
  const key = `evid:${[...ids].sort().join(",")}`;
  const list = await cached(key, { ttlMs: LOG_TTL }, async () => {
    const c = arbClient();
    const to = await latestBlock();
    const raw = await getLogsChunked(
      (a, b) => c.getLogs({ address: EVIDENCE_MODULE, event: evidenceAbi[0], args: { _externalDisputeID: ids.map(BigInt) } as any, fromBlock: a, toBlock: b }) as Promise<Log[]>,
      fromBlock,
      to,
    );
    return parseEventLogs({ abi: evidenceAbi, logs: raw }).map((l) => ({
      id: String(l.args._externalDisputeID),
      party: l.args._party,
      evidence: clip(l.args._evidence, 40000),
      txHash: l.transactionHash as Hex,
    }));
  });
  for (const d of disputes) {
    const mine = list.filter((e) => e.id === d.id);
    const expected = d.responseCid ? `/ipfs/${d.responseCid}` : null;
    const pick = mine.find((e) => {
      const doc = parseEvidence(e.evidence);
      return doc && doc.name.startsWith("Case file") && expected !== null && doc.fileURI === expected;
    });
    if (pick) {
      const doc = parseEvidence(pick.evidence)!;
      out.set(d.id, { disputeId: d.id, caseFile: parseCaseFile(doc), txHash: pick.txHash, party: pick.party, others: mine.length - 1 });
    } else if (mine[0]) out.set(d.id, { disputeId: d.id, caseFile: null, txHash: mine[0].txHash, party: mine[0].party, others: mine.length });
  }
  return out;
}

// ---------------------------------------------------------------- buyer lookup

export type BuyerRefund = { vault: Address; sellerName: string; epoch: number; index: number; amount: bigint; pushed: boolean; txHash: Hex };
export type BuyerReport = { refunds: BuyerRefund[]; purchases: { vault: Address; epoch: number; index: number; amount: bigint; txHash: Hex }[]; claims: { vault: Address; epoch: number; txHash: Hex }[] };

export async function buyerReport(addr: Address): Promise<BuyerReport> {
  const a = addr.toLowerCase();
  const report: BuyerReport = { refunds: [], purchases: [], claims: [] };
  const vaults = await Promise.all(SITE.vaults.map(async (v) => ({ v, info: await vaultInfo(v.address), logs: await vaultLogs(v.address) })));
  for (const { v, info, logs } of vaults) {
    for (const l of logs) {
      if (l.eventName === "Refund" && String(l.args.buyer).toLowerCase() === a)
        report.refunds.push({ vault: v.address, sellerName: info.sellerName, epoch: Number(l.args.epoch), index: Number(l.args.index), amount: l.args.amount, pushed: Boolean(l.args.pushed), txHash: l.txHash });
      else if (l.eventName === "Sale" && String(l.args.from).toLowerCase() === a)
        report.purchases.push({ vault: v.address, epoch: Number(l.args.epoch), index: Number(l.args.index), amount: l.args.value, txHash: l.txHash });
      else if (l.eventName === "ClaimOpened" && String(l.args.claimant).toLowerCase() === a) report.claims.push({ vault: v.address, epoch: Number(l.args.epoch), txHash: l.txHash });
    }
  }
  return report;
}

// ---------------------------------------------------------------- home counters

export type Totals = {
  salesCovered: number;
  casesRuled: number;
  walletsRefunded: number;
  refunded: bigint;
  refundTxs: number;
  vaults: VaultSummary[];
};

export async function totals(): Promise<Totals> {
  const vaults = await listVaults();
  const logs = await Promise.all(vaults.map((v) => vaultLogs(v.address)));
  let salesCovered = 0,
    casesRuled = 0,
    refunded = 0n;
  const wallets = new Set<string>();
  const txs = new Set<string>();
  vaults.forEach((v, i) => {
    for (const e of v.epochs) if (isRuled(e.status) && e.decided > 0) salesCovered += e.sales;
    for (const l of logs[i]) {
      if (l.eventName === "Ruling" && (Number(l.args._ruling) === 1 || Number(l.args._ruling) === 2)) casesRuled++;
      if (l.eventName === "Refund" && (l.args.amount as bigint) > 0n) {
        refunded += l.args.amount as bigint;
        wallets.add(String(l.args.buyer).toLowerCase());
        txs.add(l.txHash);
      }
    }
  });
  return { salesCovered, casesRuled, walletsRefunded: wallets.size, refunded, refundTxs: txs.size, vaults };
}
