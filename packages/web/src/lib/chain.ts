// Live reads from Arbitrum Sepolia: the Bellwether vaults, KlerosCore, DisputeKitClassic and the EvidenceModule.
// Everything the dashboard shows comes through here, in the browser, at page load. Read-only: no wallet, no
// signing, no transaction is ever built.
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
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
import { cached, isArr, isBig, isNum, isObj, pool } from "./cache";
import { ARB_RPCS, DISPUTE_KIT_CLASSIC, EVIDENCE_MODULE, KLEROS_CORE, SITE, ffwdVault, knownVault } from "./config";
import { mapSlots, type DisputeRuling, type RawSlot, type SampledSale } from "./sample";
import { parseCaseFile, parseEvidence, type CaseFile } from "./caseFile";
import { clip } from "./safe";
import { formatUsdc, harmRate, percentText } from "./stats";
import { isPaidRefund, lapsedEpoch, outcomeOf, type Court, type Outcome } from "./epochText";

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
  return cached(`deploy:${vault.toLowerCase()}`, { ttlMs: IMMUTABLE_TTL, validate: isBig }, async () => {
    const c = arbClient();
    let hi = await latestBlock();
    const code = await c.getCode({ address: vault, blockNumber: hi });
    if (!code || code === "0x") throw new NotAVault(vault);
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
  return cached(key, { ttlMs: LOG_TTL, validate: (v) => isArr(v) && v.every((l) => isObj(l) && typeof l.eventName === "string" && isObj(l.args) && isBig(l.blockNumber)) }, async () => {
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
      const t = await cached(`btime:${b}`, { ttlMs: IMMUTABLE_TTL, validate: isNum }, async () => Number((await arbClient().getBlock({ blockNumber: BigInt(b) })).timestamp));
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
  /** The vault's arbitrator(): KlerosCore for a Kleros vault, MockArbitrator for the fast-forward vault. */
  arbitrator: Address;
  /** The vault's owner(): the Bellwether deployer, which also submits each dispute's Case file (N2-M4). */
  owner: Address;
};

export async function vaultInfo(vault: Address): Promise<VaultInfo> {
  return cached(`vinfo:${vault.toLowerCase()}`, { ttlMs: TTL, validate: (v) => isObj(v) && typeof v.sellerName === "string" && isNum(v.currentEpoch) && isBig(v.price) && typeof v.arbitrator === "string" && typeof v.owner === "string" }, async () => {
    const c = arbClient();
    const r = (functionName: any) => c.readContract({ address: vault, abi: vaultAbi, functionName } as any) as Promise<any>;
    const [sellerName, k, spares, price, auditBps, currentEpoch, holdback, epochDuration, disclosureWindow, seller, signer, arbitrator, owner] = await Promise.all([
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
      r("arbitrator"),
      r("owner"),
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
      arbitrator: getAddress(arbitrator),
      owner: getAddress(owner),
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
  /** distribute() cursor: sales refunded so far (one Refund event each). */
  distributeCursor: number;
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
  return cached(`ep:${vault.toLowerCase()}:${n}`, { ttlMs: TTL, validate: (v) => isObj(v) && typeof v.status === "string" && isNum(v.sales) && isNum(v.distributeCursor) && isArr(v.slots) && isObj(v.court) && isBig(v.revenue) }, async () => {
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
      distributeCursor: Number(e.distributeCursor ?? 0),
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

/** No vault at this address (no contract code, or a contract that returns no data for the vault's getters): not a
 *  read failure either, so the page says so instead of "retry". Never thrown for an RPC or network error. */
export class NotAVault extends Error {
  constructor(public readonly vault: Address) {
    super(`There is no Bellwether vault at ${vault} on Arbitrum Sepolia`);
    this.name = "NotAVault";
  }
}

/** True for viem's "returned no data (0x)" error, which a call to an address without the function gives. */
export const isZeroDataError = (e: unknown) => e instanceof BaseError && !!e.walk((x) => x instanceof ContractFunctionZeroDataError);

/** True for viem's "reverted" error: another contract (a token, KlerosCore) refusing the vault's functions. A vault's
 *  getters never revert, and an RPC or network failure is a different error, so this is not a read failure either. */
export const isRevertError = (e: unknown) => e instanceof BaseError && !!e.walk((x) => x instanceof ContractFunctionRevertedError);

/** The Close step's detail while the epoch is open: when anyone may close it (the seller can sooner, at k sales). */
export function openEpochDetail(openedAt: number, epochDuration: number, now: number): string {
  if (!openedAt) return "epoch still open";
  const at = openedAt + epochDuration;
  const when = new Date(at * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return at * 1000 <= now ? `epoch still open; anyone could close it since ${when}, nobody has yet` : `epoch still open; anyone can close it from ${when}`;
}

/** The Sales step's detail. Night 1 (smoke, A and B epoch 0; README "Night 1") and every fast-forward epoch
 *  (packages/ffwd demo.ts) were paid by a Bellwether script: the buyers signed real x402/EIP-3009 USDC payments, but
 *  the script sent them to vault.settleX402 directly, without x402's HTTP request. Later epochs (class C on) went
 *  over HTTP with the stock @x402/fetch client. Pure (tested). */
export function salesDetail(sales: number, court: string, key: string | null, n: number): string {
  if (sales === 0) return "0 sales paid into the vault";
  const scripted = court === "ffwd" || (n === 0 && ["smoke", "A", "B"].includes(key ?? ""));
  const how = scripted
    ? "by a Bellwether test script: the buyers signed real USDC payments, and the script sent them straight to the vault instead of through x402's web checkout"
    : "(x402)";
  return `${sales} sale${sales === 1 ? "" : "s"} paid into the vault ${how}`;
}

/** The claim/audit step of an epoch with no claim and no VRF word yet. With no claim, the word that decides the audit
 *  can only be requested once the holdback ends (requestRandomness reverts TooEarly before), so an audit comes after
 *  the holdback and after the random draw; only a buyer's claim can come during the holdback. `vrfFirst`: the random
 *  draw step is listed before this one (as in the done audit case). Pure (tested). */
export function pendingOriginStep(court: string, auditBps: number, closed: boolean): { label: string; detail: string; vrfFirst: boolean } {
  if (court === "ffwd") return { label: "Audit", detail: "every fast-forward epoch is audited, once the holdback ends and the random draw arrives", vrfFirst: true };
  if (auditBps > 0) {
    const ifNone = auditBps >= 10_000 ? "the epoch is audited after the holdback" : "a random lottery after the holdback decides whether it is audited";
    return { label: "Claim or audit", detail: `${closed ? "" : "once the epoch closes, "}a buyer can claim until the holdback ends; if nobody does, ${ifNone}`, vrfFirst: false };
  }
  return { label: "Claim", detail: closed ? "open until the holdback ends" : "possible once the epoch closes, until its holdback ends", vrfFirst: false };
}

/** The done Audit step's detail. At auditBps 10000 every epoch is audited, so no lottery picked it: the random number
 *  only drew the sales. Pure (tested). */
export function auditDoneDetail(auditBps: number): string {
  return auditBps >= 10_000
    ? "this vault was set to audit every epoch, so it went to court once the random number came back (no complaint needed)"
    : "the audit lottery's random number picked this epoch for a check (no complaint needed)";
}

/** The Released step's detail. The Released event carries what the seller actually got (revenue minus refunds): it
 *  can be 0 after a full refund. A court epoch is released once its refunds are paid, which can be before its holdback
 *  ends; an epoch without a court is released after the holdback. Pure (tested). */
export function releasedDetail(released: boolean, amount: bigint | null | undefined): string {
  if (!released) return "after the refunds, or after the holdback if there is no court";
  const a = amount ?? 0n;
  return a > 0n ? `the seller was paid what was left after refunds: ${formatUsdc(a)} USDC` : "nothing was left for the seller: all of the money went back to buyers as refunds";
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

/** The ENS record is a mirror of vault state: show whether it agrees with the vault right now. Lapsed epochs
 *  (refunded by expire() with no claim and no sample) are not harm datapoints, as in the ENS writer. */
export function vaultCheckFacts(r: { texts: Record<string, string | null | undefined> }, vault: { epochs: Pick<EpochState, "status" | "decided" | "liable" | "sales" | "claimant" | "sampledAt">[] }) {
  const ruled = vault.epochs.filter((e) => isRuled(e.status) && e.decided > 0 && !lapsedEpoch(e));
  const L = ruled.reduce((a, e) => a + e.liable, 0);
  const D = ruled.reduce((a, e) => a + e.decided, 0);
  // The writer has no "n/a": before any ruled epoch it writes 0.00 and 0.00-1.00 (ens/src/record.ts toTextRecords).
  const h = harmRate(L, D);
  const want: [string, string][] = [
    ["eth.bellwether.harm-rate", D > 0 ? h.rateText : "0.00"],
    ["eth.bellwether.harm-rate.ci95", h.ciText],
    ["eth.bellwether.epochs", String(ruled.length)],
    ["eth.bellwether.sales", String(ruled.reduce((a, e) => a + e.sales, 0))],
  ];
  const differs = want.filter(([k, v]) => r.texts[k] !== v).map(([k]) => k.replace("eth.bellwether.", ""));
  return { L, D, live: D > 0 ? h.rateText : "n/a", differs };
}

/** Every Kleros vault in packages/ops/deployments (build time), with live state. Never the fast-forward demo
 *  vault (SITE.vaults does not hold it), so it never reaches the counters, the class cards or /me. */
export async function listVaults(): Promise<VaultSummary[]> {
  return Promise.all(SITE.vaults.map((v) => vaultSummary(v.address)));
}

// ---------------------------------------------------------------- one epoch, in full

export type SaleRow = { index: number; buyer: Address; amount: bigint; nonce: Hex; txHash: Hex | null; block: bigint | null };
export type RefundRow = { index: number; buyer: Address; amount: bigint; pushed: boolean; txHash: Hex; block: bigint };
export type KlerosStatus = {
  period: number;
  ruled: boolean;
  currentRuling: number;
  tied: boolean;
  courtId: number;
  /** KlerosCore.disputes(id).arbitrated: the contract that created the dispute. */
  arbitrated: string;
  lastPeriodChange: number;
  /** End of the appeal window (unix s), read from KlerosCore.appealPeriod while the period is Appeal. */
  appealEnd: number | null;
};
export type TxRef = { hash: Hex; block: bigint; label?: string };
export type TimelineStep = {
  key: string;
  label: string;
  state: "done" | "now" | "pending" | "skipped";
  detail: string;
  time: number | null;
  txs: TxRef[];
  /** Block whose time is the step's time, when it is not the first tx's (VRF: the fulfilment). */
  atBlock?: bigint;
};

export type EpochData = {
  /** "ffwd": the fast-forward demo vault (MockArbitrator ruled by a Claude juror bot, NOT Kleros). "external": an
   *  unlisted vault whose arbitrator() is not KlerosCore; nothing is read from Kleros for it (N2-L2). */
  court: Court;
  /** How liable/decided were set once finalized; anything but "court" is the vault's fail-safe 1/1 (N2-L3). */
  outcome: Outcome | null;
  info: VaultInfo;
  state: EpochState;
  sales: SaleRow[];
  /** Paid refunds only (amount > 0), by sale index. distribute() also emits zero Refunds; those are not here. */
  refunds: Map<number, RefundRow>;
  /** Sales distribute() has gone through so far (every Refund event, zero or not). */
  refundedSales: number;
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
      cached(`vdisp:${vault.toLowerCase()}:${id}`, { ttlMs: TTL, validate: (v) => isObj(v) && typeof v.ruled === "boolean" && isNum(v.ruling) }, async () => {
        const d = (await c.readContract({ address: vault, abi: vaultAbi, functionName: "disputes", args: [BigInt(id)] })) as readonly any[];
        return { ruled: Boolean(d[3]), ruling: Number(d[4]) } satisfies DisputeRuling;
      }),
    ),
  );
  return new Map(ids.map((id, i) => [id, res[i]]));
}

/** KlerosCore's view of each dispute id. With `vault`, a dispute that KlerosCore says another contract created is
 *  left out: its numbers would be an unrelated case's (N2-L2). */
export async function klerosStatus(ids: string[], vault?: Address): Promise<Map<string, KlerosStatus>> {
  const c = arbClient();
  const res = await Promise.all(
    ids.map((id) =>
      cached(`kl2:${id}`, { ttlMs: TTL, validate: (v) => isObj(v) && isNum(v.period) && isNum(v.currentRuling) && typeof v.ruled === "boolean" && typeof v.arbitrated === "string" }, async () => {
        const [d, r] = await Promise.all([
          c.readContract({ address: KLEROS_CORE, abi: klerosCoreAbi, functionName: "disputes", args: [BigInt(id)] }),
          c.readContract({ address: KLEROS_CORE, abi: klerosCoreAbi, functionName: "currentRuling", args: [BigInt(id)] }),
        ]);
        let appealEnd: number | null = null;
        if (Number(d[2]) === 3 && !d[3]) {
          try {
            const ap = await c.readContract({ address: KLEROS_CORE, abi: klerosCoreAbi, functionName: "appealPeriod", args: [BigInt(id)] });
            appealEnd = Number(ap[1]) || null;
          } catch {
            appealEnd = null;
          }
        }
        return {
          appealEnd,
          courtId: Number(d[0]),
          arbitrated: String(d[1]),
          period: Number(d[2]),
          ruled: Boolean(d[3]),
          lastPeriodChange: Number(d[4]),
          currentRuling: Number(r[0]),
          tied: Boolean(r[1]),
        } satisfies KlerosStatus;
      }),
    ),
  );
  return new Map(ids.flatMap((id, i) => (vault && res[i].arbitrated.toLowerCase() !== vault.toLowerCase() ? [] : [[id, res[i]] as const])));
}

/** Which court an epoch page reads (N2-L2): the build-time fast-forward list, else the vault's own arbitrator(). */
export function courtOf(vault: string, arbitrator: string | undefined): Court {
  if (ffwdVault(vault)) return "ffwd";
  return arbitrator && arbitrator.toLowerCase() === KLEROS_CORE.toLowerCase() ? "kleros" : "external";
}

/** Final audit: "kleros" for an unlisted vault only when every filed dispute id is one KlerosCore says it arbitrates
 *  for this vault (klerosStatus drops the others); otherwise "external". Listed vaults keep their court. */
export function verifiedCourt(court: Court, listed: boolean, ids: string[], kleros: Map<string, unknown>): Court {
  if (court !== "kleros" || listed) return court;
  return ids.every((id) => kleros.has(id)) ? "kleros" : "external";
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
  const [info, state, logs] = await Promise.all([vaultInfo(vault), epochState(vault, n), vaultLogs(vault)]).catch((e) => {
    throw isZeroDataError(e) || isRevertError(e) ? new NotAVault(vault) : e;
  });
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
  const allRefundLogs = ofEpoch(logs, n, "Refund");
  for (const l of allRefundLogs) {
    const row = { index: Number(l.args.index), buyer: l.args.buyer as Address, amount: l.args.amount as bigint, pushed: Boolean(l.args.pushed), txHash: l.txHash, block: l.blockNumber };
    if (isPaidRefund(row)) refunds.set(row.index, row);
  }

  const filedLogs = ofEpoch(logs, n, "DisputeFiled");
  const fileTxs = new Map<string, TxRef>(filedLogs.map((l) => [String(l.args.disputeId), ref(l)]));
  const ids = state.slots.filter((s) => s.filed).map((s) => s.disputeId.toString());
  // A fast-forward vault's dispute ids are MockArbitrator's (0, 1, 2, ...): KlerosCore is never asked about them,
  // since its disputes with the same numbers are unrelated real cases.
  // An unlisted vault whose arbitrator is not KlerosCore ("external") is not asked about either (N2-L2).
  const claimedCourt = courtOf(vault, info.arbitrator);
  const [rulings, kleros] = await Promise.all([disputeRulings(vault, ids), claimedCourt === "kleros" ? klerosStatus(ids, vault) : Promise.resolve(new Map<string, KlerosStatus>())]);
  // Final audit (N2-L2 follow-up): an unlisted contract that only claims arbitrator() == KlerosCore gets no Kleros
  // wording, links, votes or Case files unless KlerosCore says it created every one of its disputes.
  const court = verifiedCourt(claimedCourt, !!knownVault(vault) || !!ffwdVault(vault), ids, kleros);
  const sample = mapSlots(state.slots, state.court, rulings);

  const claim = ofEpoch(logs, n, "ClaimOpened")[0];
  const auditedLog = ofEpoch(logs, n, "Audited").find((l) => l.args.audited);
  const origin: EpochData["origin"] = state.claimant ? "claim" : state.audited ? "audit" : state.wordSet ? "none" : "pending";
  const expiredLog = ofEpoch(logs, n, "Expired")[0] ?? ofEpoch(logs, n, "Lapsed")[0];
  const equivLog = ofEpoch(logs, n, "Equivocation")[0];
  const finalized = equivLog ?? expiredLog ?? ofEpoch(logs, n, "Finalized")[0];
  const outcome = outcomeOf({
    finalized: !!ofEpoch(logs, n, "Finalized")[0],
    expired: !!expiredLog,
    equivocation: !!equivLog,
    lapsed: lapsedEpoch({ status: state.status, decided: state.decided, claimant: state.claimant, sampledAt: state.sampledAt, lapsedEvent: !!ofEpoch(logs, n, "Lapsed")[0], equivocation: !!equivLog }),
    rulings: sample.filter((s) => s.counts).map((s) => s.ruling),
  });
  const distributed = ofEpoch(logs, n, "Distributed");
  const refundLogs = ofEpoch(logs, n, "Refund");

  const timeline = buildTimeline({ state, logs, n, ids, sample, claim, auditedLog, refundLogs, info, kleros, court, outcome });
  const timeBlock = (s: TimelineStep) => s.atBlock ?? s.txs[0]?.block;
  const times = await blockTimes(timeline.flatMap((s) => (s.time === null && timeBlock(s) !== undefined ? [timeBlock(s)!] : [])));
  for (const s of timeline) if (s.time === null && timeBlock(s) !== undefined) s.time = times.get(timeBlock(s)!.toString()) ?? null;

  return {
    court,
    outcome,
    info,
    state,
    sales,
    refunds,
    refundedSales: Math.max(state.distributeCursor, allRefundLogs.length),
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
  kleros: Map<string, KlerosStatus>;
  court: EpochData["court"];
  outcome: Outcome | null;
}): TimelineStep[] {
  const { state, logs, n } = x;
  const ev = (name: string) => ofEpoch(logs, n, name);
  const steps: TimelineStep[] = [];
  const push = (key: string, label: string, done: boolean, detail: string, txs: TxRef[], time: number | null = null) =>
    steps.push({ key, label, state: done ? "done" : "pending", detail, time, txs });

  const sales = ev("Sale");
  // Once there are sales, the step's time is the first sale's block time (resolved from txs[0] in loadEpoch), not when
  // the epoch opened. With no sales yet, the open time stays: the Timeline shows it as "open since".
  push(
    "sales",
    "Sales",
    sales.length > 0,
    salesDetail(state.sales, x.court, x.info.key, n),
    sales.length ? [ref(sales[0], "first sale"), ...(sales.length > 1 ? [ref(sales[sales.length - 1], "last sale")] : [])] : [],
    sales.length ? null : state.openedAt || null,
  );
  const closed = ev("EpochClosed")[0];
  push(
    "close",
    "Close",
    !!closed,
    closed ? (state.sales === 0 ? "epoch closed with no sales" : "epoch closed; holdback starts") : state.sales === 0 ? "epoch still open; no buyer has paid into it yet, so nothing is waiting on it" : openEpochDetail(state.openedAt, x.info.epochDuration, Date.now()),
    closed ? [ref(closed)] : [],
    state.closedAt || null,
  );
  const req = ev("RandomnessRequested");
  const ful = ev("RandomnessFulfilled");
  // The VRF step's time is when the word arrived (the fulfilment), not when it was requested.
  const vrf = () => {
    push("vrf", "Random draw", ful.length > 0, ful.length ? "Chainlink VRF (a provably fair random draw) returned a random number" : req.length ? "random number requested from Chainlink VRF" : "waiting for a random number from Chainlink VRF", [...req.map((l) => ref(l, "request")), ...ful.map((l) => ref(l, "fulfil"))]);
    if (ful.length) steps[steps.length - 1].atBlock = ful[ful.length - 1].blockNumber;
  };
  // A claim comes before the VRF request; an audit (or no court) is decided by the word, so it comes after.
  if (x.claim) {
    push("origin", "Claim", true, "a buyer opened a claim and posted the court fees", [ref(x.claim)]);
    vrf();
  } else if (state.audited) {
    vrf();
    push("origin", "Audit", true, auditDoneDetail(x.info.auditBps), x.auditedLog ? [ref(x.auditedLog)] : ful.map((l) => ref(l)));
  } else if (state.wordSet) {
    vrf();
    steps.push({ key: "origin", label: "No claim, no audit", state: "skipped", detail: "nobody claimed and the audit lottery passed: no court", time: null, txs: [] });
  } else {
    const o = pendingOriginStep(x.court, x.info.auditBps, !!closed);
    if (o.vrfFirst) vrf();
    push("origin", o.label, false, o.detail, []);
    if (!o.vrfFirst) vrf();
  }
  const drawn = ev("SampleDrawn")[0];
  const goesToCourt = !!x.claim || state.audited;
  const skipCourt = state.wordSet && !goesToCourt;
  const courtStep = (key: string, label: string, done: boolean, detail: string, txs: TxRef[], time: number | null = null) =>
    skipCourt ? steps.push({ key, label, state: "skipped", detail: "no court for this epoch", time: null, txs: [] }) : push(key, label, done, detail, txs, time);
  courtStep("sample", "Sample", !!drawn, drawn ? `${state.court.primary} sale${state.court.primary === 1 ? "" : "s"} drawn for court, ${state.court.m - state.court.primary} spare${state.court.m - state.court.primary === 1 ? "" : "s"}` : "not drawn yet", drawn ? [ref(drawn)] : [], state.sampledAt || null);
  const disc = ev("Disclosed");
  courtStep("disclosure", "Disclosure", disc.length > 0, disc.length ? `the seller handed over its signed answer${disc.length === 1 ? "" : "s"} for ${disc.length} drawn sale${disc.length === 1 ? "" : "s"}` : "waiting for the seller's disclosures", uniqTx(disc));
  const filed = ev("DisputeFiled");
  courtStep("filed", "Cases opened", filed.length > 0, filed.length ? `${filed.length} ${x.court === "ffwd" ? "mock " : ""}case${filed.length === 1 ? "" : "s"} opened ${x.court === "ffwd" ? "for the Claude juror, a bot we run (fast-forward, not Kleros)" : x.court === "external" ? "with the vault's own arbitrator (not Kleros)" : "in Kleros court 8"}` : "no cases opened yet", uniqTx(filed));
  const idSet = new Set(x.ids);
  const rulingLogs = logs.filter((l) => l.eventName === "Ruling" && idSet.has(String(l.args._disputeID)));
  const fin = ev("Equivocation")[0] ?? ev("Expired")[0] ?? ev("Lapsed")[0] ?? ev("Finalized")[0];
  const finLabel = fin?.eventName === "Expired" || fin?.eventName === "Lapsed" ? "expire" : fin?.eventName === "Equivocation" ? "equivocation proof" : "finalize";
  // N2-L3: a fail-safe outcome (expire, equivocation, all refused) is 1/1 by rule, not a measurement.
  const failSafe = x.outcome && x.outcome !== "court" ? x.outcome : null;
  const rulingDetail = failSafe
    ? failSafe === "lapsed"
      ? "lapsed: nobody claimed and no random number came; every buyer refunded in full; not a harm datapoint"
      : `fail-safe (${failSafe === "expired" ? "expired after a timeout" : failSafe === "equivocation" ? "seller equivocation proven" : "every case refused"}): every buyer refunded in full; not a court measurement`
    : `${state.liable} of ${state.decided} judged not as promised: ${x.court === "ffwd" ? "Claude-juror-measured" : "court-measured"} harm rate ${percentText(state.liable, state.decided)}`;
  // A fail-safe can come before any sample (VRF timeout, equivocation): the step is shown even without a court.
  (failSafe ? push : courtStep)(
    "ruled",
    failSafe ? "Fail-safe" : "Ruled",
    !!fin,
    fin ? rulingDetail : rulingLogs.length ? `${rulingLogs.length} of ${filed.length} rulings in` : !filed.length ? "after the cases are filed" : x.court === "ffwd" ? "the Claude juror bot is reading the case files" : x.court === "external" ? "waiting for the vault's arbitrator" : courtProgress(x.ids, x.kleros),
    [...uniqTx(rulingLogs, () => "ruling"), ...(fin ? [ref(fin, finLabel)] : [])],
  );
  const dist = ev("Distributed")[0];
  const paid = x.refundLogs.filter((l) => (l.args.amount as bigint) > 0n);
  const wallets = new Set(paid.map((l) => String(l.args.buyer).toLowerCase())).size;
  // Final audit: a fail-safe (e.g. an equivocation proven after an unaudited word) still distributes; and any refund
  // or Distributed log means the step happened, court or not.
  (failSafe || dist || x.refundLogs.length ? push : courtStep)(
    "distributed",
    "Refunds",
    !!dist,
    dist
      ? state.liable > 0
        ? `${paid.length} sale${paid.length === 1 ? "" : "s"} refunded, to ${wallets} wallet${wallets === 1 ? "" : "s"}`
        : "nothing to refund: every judged sale was as promised"
      : x.refundLogs.length
        ? `refunds being paid: ${x.refundLogs.length} of ${state.sales} sales so far`
        : "after the ruling",
    x.refundLogs.length || dist ? uniqTx([...x.refundLogs, ...(dist ? [dist] : [])], (_l, i) => (i === 0 ? (paid.length ? "refunds" : "distribute") : "")) : [],
  );
  if (dist) steps[steps.length - 1].atBlock = dist.blockNumber;
  const rel = ev("Released")[0];
  push("released", "Released", !!rel, releasedDetail(!!rel, rel ? ((rel.args.amount as bigint | undefined) ?? 0n) : null), rel ? [ref(rel)] : []);
  // Final audit: a fail-safe without a sample (VRF timeout, equivocation before the draw) never had these steps.
  if (failSafe && !drawn) {
    const why = failSafe === "lapsed" ? "no sample: nobody claimed and no random number came, so the epoch lapsed" : failSafe === "equivocation" ? "no sample: an equivocation proof ended the epoch first" : "no sample: the epoch was expired by timeout";
    for (const st of steps) if (["origin", "vrf", "sample", "disclosure", "filed"].includes(st.key) && st.state === "pending") Object.assign(st, { state: "skipped", detail: why, time: null });
  }
  // Final audit: an epoch closed with 0 sales is Settled at once: nothing after the close happens (no Released event).
  if (closed && state.sales === 0)
    for (const st of steps)
      if (st.key === "sales") Object.assign(st, { state: "done", detail: "0 sales: the epoch opened at this time and no buyer paid into it before it closed" });
      else if (st.key !== "close") Object.assign(st, { state: "skipped", detail: "no sales: nothing to judge or pay", time: null, txs: [] });
  // The first pending step is "now".
  const firstPending = steps.find((s) => s.state === "pending");
  if (firstPending && state.status !== "Settled") firstPending.state = "now";
  return steps;
}

/** In court, before any Ruling event: what KlerosCore says (votes in, appeal window). Never a planted label. */
function courtProgress(ids: string[], kleros: Map<string, KlerosStatus>): string {
  const ks = ids.map((id) => kleros.get(id)).filter((k): k is KlerosStatus => !!k);
  if (!ks.length) return "jurors are deciding";
  const voted = ks.filter((k) => k.period >= 3 || k.ruled).length;
  const ends = ks.map((k) => k.appealEnd).filter((t): t is number => !!t);
  if (!voted) return `jurors are deciding (Kleros: ${["evidence", "commit", "vote", "appeal", "execution"][Math.min(...ks.map((k) => k.period))] ?? "in progress"} period)`;
  const close = ends.length ? `; appeal window closes ${new Date(Math.max(...ends) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
  return `jurors voted on ${voted} of ${ks.length}${close}`;
}

// ---------------------------------------------------------------- jurors and case files

export type Justification = { disputeId: string; juror: Address; choice: number; votes: number; justification: string; txHash: Hex; block: bigint };

export async function justifications(ids: string[], fromBlock: bigint): Promise<Map<string, Justification[]>> {
  const out = new Map<string, Justification[]>(ids.map((i) => [i, []]));
  if (!ids.length) return out;
  const key = `vote:${fromBlock}:${[...ids].sort().join(",")}`;
  const list = await cached(key, { ttlMs: LOG_TTL, validate: (v) => isArr(v) && v.every(isObj) }, async () => {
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

export type EvidenceRow = { id: string; party: Address; evidence: string; txHash: Hex };

/** Pure part of caseFiles (tested). The Case file of one dispute: the earliest Evidence from `filer` (the vault's
 *  owner, the Bellwether deployer that files the case) whose fileURI is the slot's disclosed response. Anyone can
 *  submit evidence, and the CID is public from the disclosure on, so a look-alike "Case file" from any other address
 *  is never shown as the case file (N2-M4), even when it came first. */
export function pickCaseFile(list: EvidenceRow[], d: { id: string; responseCid: string | null }, filer: string | null): CaseEvidence | null {
  const mine = list.filter((e) => e.id === d.id);
  const expected = d.responseCid ? `/ipfs/${d.responseCid}` : null;
  const pick = filer
    ? mine.find((e) => {
        if (e.party.toLowerCase() !== filer.toLowerCase()) return false;
        const doc = parseEvidence(e.evidence);
        return !!doc && doc.name.startsWith("Case file") && expected !== null && doc.fileURI === expected;
      })
    : undefined;
  if (pick) {
    const doc = parseEvidence(pick.evidence)!;
    return { disputeId: d.id, caseFile: parseCaseFile(doc), txHash: pick.txHash, party: pick.party, others: mine.length - 1 };
  }
  // Evidence exists but none is the owner's Case file: caseFile null, and callers never link this tx as one.
  if (mine[0]) return { disputeId: d.id, caseFile: null, txHash: mine[0].txHash, party: mine[0].party, others: mine.length };
  return null;
}

/** The Case file for each dispute (see pickCaseFile): only the vault owner's is shown. */
export async function caseFiles(disputes: { id: string; responseCid: string | null }[], fromBlock: bigint, module: Address = EVIDENCE_MODULE, filer: Address | null = null): Promise<Map<string, CaseEvidence>> {
  const out = new Map<string, CaseEvidence>();
  if (!disputes.length) return out;
  const ids = disputes.map((d) => d.id);
  // The module is part of the key: the fast-forward module numbers its disputes 0, 1, 2 too.
  const key = `evid:${fromBlock}:${module === EVIDENCE_MODULE ? "" : `${module.toLowerCase()}:`}${[...ids].sort().join(",")}`;
  const list = await cached(key, { ttlMs: LOG_TTL, validate: (v) => isArr(v) && v.every(isObj) }, async () => {
    const c = arbClient();
    const to = await latestBlock();
    const raw = await getLogsChunked(
      (a, b) => c.getLogs({ address: module, event: evidenceAbi[0], args: { _externalDisputeID: ids.map(BigInt) } as any, fromBlock: a, toBlock: b }) as Promise<Log[]>,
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
    const ce = pickCaseFile(list as EvidenceRow[], d, filer);
    if (ce) out.set(d.id, ce);
  }
  return out;
}

// ---------------------------------------------------------------- buyer lookup

export type BuyerRefund = { vault: Address; vaultKey: string | null; sellerName: string; epoch: number; index: number; amount: bigint; pushed: boolean; txHash: Hex };
export type BuyerReport = { refunds: BuyerRefund[]; purchases: { vault: Address; epoch: number; index: number; amount: bigint; txHash: Hex }[]; claims: { vault: Address; epoch: number; txHash: Hex }[] };

/** Every paid refund, purchase and claim of `addr` across the known vaults. Zero Refund events (distribute() emits
 *  one per sale even when nothing is owed) are not refunds and are left out. */
export async function buyerReport(addr: Address): Promise<BuyerReport> {
  const vaults = await Promise.all(SITE.vaults.map(async (v) => ({ v, info: await vaultInfo(v.address), logs: await vaultLogs(v.address) })));
  return buyerReportFrom(
    addr,
    vaults.map(({ v, info, logs }) => ({ address: v.address, key: v.key, sellerName: info.sellerName, logs })),
  );
}

/** Pure part of buyerReport (tested). */
export function buyerReportFrom(addr: string, vaults: { address: Address; key: string | null; sellerName: string; logs: VLog[] }[]): BuyerReport {
  const a = addr.toLowerCase();
  const report: BuyerReport = { refunds: [], purchases: [], claims: [] };
  for (const v of vaults) {
    for (const l of v.logs) {
      if (l.eventName === "Refund" && String(l.args.buyer).toLowerCase() === a) {
        if (!isPaidRefund({ amount: l.args.amount as bigint })) continue;
        report.refunds.push({ vault: v.address, vaultKey: v.key, sellerName: v.sellerName, epoch: Number(l.args.epoch), index: Number(l.args.index), amount: l.args.amount, pushed: Boolean(l.args.pushed), txHash: l.txHash });
      } else if (l.eventName === "Sale" && String(l.args.from).toLowerCase() === a)
        report.purchases.push({ vault: v.address, epoch: Number(l.args.epoch), index: Number(l.args.index), amount: l.args.value, txHash: l.txHash });
      else if (l.eventName === "ClaimOpened" && String(l.args.claimant).toLowerCase() === a) report.claims.push({ vault: v.address, epoch: Number(l.args.epoch), txHash: l.txHash });
    }
  }
  return report;
}

// ---------------------------------------------------------------- home counters

export type EpochRefunds = { wallets: Set<string>; total: bigint; sales: number };
export type Totals = {
  salesCovered: number;
  casesRuled: number;
  walletsRefunded: number;
  /** Refunded wallets that never opened a claim in any vault. */
  neverComplained: number;
  refunded: bigint;
  refundTxs: number;
  /** The vault that holds most of the refunds (the counters link to its events). */
  topRefundVault: Address | null;
  /** Paid refunds per epoch, key `${vault lowercase}:${n}`. */
  byEpoch: Map<string, EpochRefunds>;
  /** For epochs in court: how many of their disputes have votes in (KlerosCore period Appeal or later). */
  votes: Map<string, { voted: number; of: number }>;
  vaults: VaultSummary[];
  /** Final audit: outcome of each finalized epoch, key `${vault lowercase}:${n}` (fail-safe and lapsed included). */
  outcomes: Map<string, Outcome>;
};

export const epochKey = (vault: string, n: number) => `${vault.toLowerCase()}:${n}`;

/** Cases ruled 1 or 2 by the court: Σ decided over epochs finalized by court, as packages/ens record.ts counts them.
 *  A fail-safe epoch (Expired, Equivocation, or every case refused) adds nothing, and neither does a late Ruling
 *  that arrives after a fail-safe (N2-L3). Pure (tested). */
export function courtCases(epochs: { n: number; status: StatusName; decided: number }[], logs: VLog[]): number {
  const failSafe = new Set(logs.filter((l) => (l.eventName === "Expired" || l.eventName === "Equivocation") && l.args.epoch !== undefined).map((l) => Number(l.args.epoch)));
  const epochOfDispute = new Map(logs.filter((l) => l.eventName === "DisputeFiled").map((l) => [String(l.args.disputeId), Number(l.args.epoch)]));
  const judged = new Set(
    logs.filter((l) => l.eventName === "Ruling" && (Number(l.args._ruling) === 1 || Number(l.args._ruling) === 2)).map((l) => epochOfDispute.get(String(l.args._disputeID))).filter((e): e is number => e !== undefined),
  );
  let n = 0;
  for (const e of epochs) if (isRuled(e.status) && e.decided > 0 && !failSafe.has(e.n) && judged.has(e.n)) n += e.decided;
  return n;
}

/** Final audit: the outcome of each finalized epoch of a vault from its logs (Expired / Lapsed / Equivocation /
 *  Finalized and the court's rulings), keyed by epoch number. Same rule as loadEpoch and packages/ens record.ts,
 *  so the home page never calls a fail-safe "judged" and never counts a lapsed epoch. Pure (tested). */
export function epochOutcomes(epochs: (Pick<EpochState, "n" | "status" | "decided" | "claimant" | "sampledAt">)[], logs: VLog[]): Map<number, Outcome> {
  const has = (name: string) => new Set(logs.filter((l) => l.eventName === name && l.args.epoch !== undefined).map((l) => Number(l.args.epoch)));
  const expired = has("Expired"),
    lapsedEv = has("Lapsed"),
    equiv = has("Equivocation"),
    finalized = has("Finalized");
  const epochOfDispute = new Map(logs.filter((l) => l.eventName === "DisputeFiled").map((l) => [String(l.args.disputeId), Number(l.args.epoch)]));
  const rulingsBy = new Map<number, number[]>();
  for (const l of logs.filter((x) => x.eventName === "Ruling")) {
    const e = epochOfDispute.get(String(l.args._disputeID));
    if (e !== undefined) rulingsBy.set(e, [...(rulingsBy.get(e) ?? []), Number(l.args._ruling)]);
  }
  const out = new Map<number, Outcome>();
  for (const e of epochs) {
    if (!isRuled(e.status) || e.decided === 0) continue;
    const o = outcomeOf({
      finalized: finalized.has(e.n),
      expired: expired.has(e.n) || lapsedEv.has(e.n),
      equivocation: equiv.has(e.n),
      lapsed: lapsedEpoch({ status: e.status, decided: e.decided, claimant: e.claimant, sampledAt: e.sampledAt, lapsedEvent: lapsedEv.has(e.n), equivocation: equiv.has(e.n) }),
      rulings: rulingsBy.get(e.n) ?? [],
    });
    if (o) out.set(e.n, o);
  }
  return out;
}

export async function totals(): Promise<Totals> {
  const vaults = await listVaults();
  const logs = await Promise.all(vaults.map((v) => vaultLogs(v.address)));
  let salesCovered = 0,
    casesRuled = 0,
    refunded = 0n;
  const wallets = new Set<string>();
  const claimants = new Set<string>();
  const txs = new Set<string>();
  const byEpoch = new Map<string, EpochRefunds>();
  const perVault = new Map<Address, bigint>();
  const outcomes = new Map<string, Outcome>();
  vaults.forEach((v, i) => {
    for (const [n, o] of epochOutcomes(v.epochs, logs[i])) outcomes.set(epochKey(v.address, n), o);
    for (const e of v.epochs) {
      // Final audit: a lapsed epoch (nobody claimed, no word) covers no sale with a ruling (as ENS).
      if (isRuled(e.status) && e.decided > 0 && outcomes.get(epochKey(v.address, e.n)) !== "lapsed") salesCovered += e.sales;
      if (e.claimant) claimants.add(e.claimant.toLowerCase());
    }
    casesRuled += courtCases(v.epochs, logs[i]);
    for (const l of logs[i]) {
      if (l.eventName === "Refund" && isPaidRefund({ amount: l.args.amount as bigint })) {
        const amt = l.args.amount as bigint;
        const buyer = String(l.args.buyer).toLowerCase();
        refunded += amt;
        wallets.add(buyer);
        txs.add(l.txHash);
        perVault.set(v.address, (perVault.get(v.address) ?? 0n) + amt);
        const k = epochKey(v.address, Number(l.args.epoch));
        const cur = byEpoch.get(k) ?? { wallets: new Set<string>(), total: 0n, sales: 0 };
        cur.wallets.add(buyer);
        cur.total += amt;
        cur.sales++;
        byEpoch.set(k, cur);
      }
    }
  });
  const neverComplained = [...wallets].filter((w) => !claimants.has(w)).length;
  const topRefundVault = [...perVault.entries()].sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))[0]?.[0] ?? null;

  // Votes in for epochs in court (public KlerosCore state; never a planted label).
  const votes = new Map<string, { voted: number; of: number }>();
  await Promise.all(
    vaults.flatMap((v) =>
      v.epochs
        .filter((e) => e.status === "InCourt")
        .map(async (e) => {
          const ids = e.slots.filter((s) => s.filed).map((s) => s.disputeId.toString());
          try {
            const ks = await klerosStatus(ids);
            const counting = mapSlots(e.slots, e.court, await disputeRulings(v.address, ids)).filter((s) => s.counts && s.disputeId);
            const voted = counting.filter((s) => {
              const k = ks.get(s.disputeId!);
              return k && (k.ruled || k.period >= 3);
            }).length;
            votes.set(epochKey(v.address, e.n), { voted, of: counting.length });
          } catch {
            /* the card falls back to "In court now" */
          }
        }),
    ),
  );
  return { salesCovered, casesRuled, walletsRefunded: wallets.size, neverComplained, refunded, refundTxs: txs.size, topRefundVault, byEpoch, votes, vaults, outcomes };
}

/** Two buyers for the /me "Try" buttons, picked from the chain at runtime: in the epoch with the most refunded
 *  wallets, the first refunded wallet that is not the claimant, and the claimant (if any). */
export async function demoBuyers(): Promise<{ quiet: Address | null; claimant: Address | null }> {
  const t = await totals();
  let best: { key: string; size: number } | null = null;
  for (const [k, r] of t.byEpoch) if (!best || r.wallets.size > best.size) best = { key: k, size: r.wallets.size };
  if (!best) return { quiet: null, claimant: null };
  const [vault, n] = best.key.split(":");
  const v = t.vaults.find((x) => x.address.toLowerCase() === vault);
  const e = v?.epochs.find((x) => x.n === Number(n));
  const claimant = e?.claimant ? getAddress(e.claimant) : null;
  const quiet = [...t.byEpoch.get(best.key)!.wallets].find((w) => w !== claimant?.toLowerCase());
  return { quiet: quiet ? getAddress(quiet) : null, claimant };
}
