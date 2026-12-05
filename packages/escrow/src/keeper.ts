// Escrow keeper (spec §5.5): drives each BellwetherEscrowVault epoch through the court with the exact rail's own
// state machine (packages/keeper/src/plan.ts nextStep, imported read-only), and turns final outcomes into money
// movements with BellwetherEscrowOperator.settleBatch: capture the seller's share and void the refund straight
// from the escrow's TokenStore back to each buyer. Keys: 9100 (keeper: permissionless calls, fees, settlement) and
// 9102 (signer: commit, close early, disclose). It never sends from DEPLOYER or any exact-rail key, and writes only
// the escrow state directory.
import { decodeEventLog, getAddress, type Address, type Hex, type TransactionReceipt } from "viem";
import { needsDisputeSync, unrecordedDisputes } from "../../keeper/src/disputes.js";
import { nextStep, type Facts, type Step } from "../../keeper/src/plan.js";
import { caseFileSource, committedFor, committedOf, indexCommitted, indexEpoch, proofFor, recordCommit, type CommittedTree } from "../../keeper/src/store.js";
import { DEFAULT_DEFENCE_CAP_WEI, disputeKitAbi, planAppealDefence, readAppealState } from "../../ops/lib/appeal.js";
import { buildCaseFile, pickCaseFileLog } from "../../ops/lib/flow.js";
import { NETWORKS } from "../../ops/lib/config.js";
import type { EpochView, SaleView, SlotView } from "../../ops/lib/lifecycle.js";
import { pin } from "../../ops/lib/pin.js";
import type { PoolItem } from "../../seller/src/pool.js";
import type { SellerStore, StoreRecord } from "../../seller/src/store.js";
import { coreAbi, escrowAbi, evidenceAbi, operatorAbi, vaultAbi } from "./abi.js";
import { asImpersonated, clients, installArbSysStub, revertReason, sender, type Call, type Sender } from "./chain.js";
import { ARBITRATOR_EXTRA_DATA, ESCROW, EVIDENCE_MODULE, KLEROS_CORE, readJson, statePath, VRF_COORDINATOR, writeJson, type EscrowDeployment, type EscrowNet } from "./config.js";
import type { EscrowAccount } from "./keys.js";
import { fromJson, paymentHash, PAYMENT_INFO_COMPONENTS, toJson, type PaymentInfo, type PaymentInfoJson } from "./paymentInfo.js";

/** settleBatch chunk: about 62k gas per payment on the fork, so 40 is about 2.5M gas (spec §5.5). */
export const SETTLE_CHUNK = 40;
/** Alert when a Held payment is this close to its authorizationExpiry (after it, only a full void is possible). */
export const EXPIRY_ALERT_SECONDS = 3n * 86_400n;
/** Alert when a final outcome has Held payments this long after the keeper first saw it final. */
export const UNSETTLED_ALERT_SECONDS = 86_400n;
export const PAY_STATE = ["None", "Held", "VoidPending", "Done"] as const;

// ---------------------------------------------------------------- pure helpers (unit-tested)

export function chunks<T>(xs: readonly T[], size = SETTLE_CHUNK): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error(`bad chunk size ${size}`);
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

export type SettleOutcome<T> = { sent: { items: T[]; tx: Hex }[]; skipped: { item: T; reason: string }[] };

/**
 * Settles `items` in chunks: each chunk is simulated as one batch; a chunk that would revert is retried entry by
 * entry (each simulated alone), and the entries that still revert are reported, never sent. One bad entry (an
 * already-settled payment, a blacklisted seller) therefore costs one skipped entry, not the batch.
 */
export async function settleInChunks<T>(
  items: readonly T[],
  io: { simulateBatch: (xs: T[]) => Promise<void>; sendBatch: (xs: T[]) => Promise<Hex>; simulateOne: (x: T) => Promise<void>; sendOne: (x: T) => Promise<Hex> },
  size = SETTLE_CHUNK,
): Promise<SettleOutcome<T>> {
  const out: SettleOutcome<T> = { sent: [], skipped: [] };
  for (const c of chunks(items, size)) {
    let batchOk = true;
    try {
      await io.simulateBatch(c);
    } catch {
      batchOk = false;
    }
    if (batchOk) {
      // Escrow review R4: a send that fails (RPC error, receipt timeout, a front-run settle between simulate and
      // send) never aborts settlement. The chunk falls back to entry by entry: each entry is simulated again, so
      // one the failed batch did settle (mined, receipt lost) is skipped as already settled, never sent twice.
      try {
        out.sent.push({ items: c, tx: await io.sendBatch(c) });
        continue;
      } catch {
        /* fall through to entry by entry */
      }
    }
    for (const x of c) {
      try {
        await io.simulateOne(x);
      } catch (e) {
        out.skipped.push({ item: x, reason: revertReason(e) });
        continue;
      }
      try {
        out.sent.push({ items: [x], tx: await io.sendOne(x) });
      } catch (e) {
        out.skipped.push({ item: x, reason: `send failed: ${revertReason(e)}` });
      }
    }
  }
  return out;
}

/** The refund/capture split of one payment, as the operator computes it (floor on the refund). */
export function split(amount: bigint, liable: bigint, decided: bigint): { capture: bigint; refund: bigint } {
  if (decided === 0n) throw new Error("decided = 0");
  const refund = (amount * liable) / decided;
  return { capture: amount - refund, refund };
}

/** The daemon loop (escrow review R4): a failed tick is logged and the loop goes on, as packages/keeper/src/main.ts. */
export async function keeperLoop(o: { tick: () => Promise<string>; once: boolean; intervalMs: number; log?: (m: string) => void; sleep?: (ms: number) => Promise<void>; maxTicks?: number }) {
  const log = o.log ?? console.log;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
  for (let i = 0; o.maxTicks === undefined || i < o.maxTicks; i++) {
    try {
      log(await o.tick());
    } catch (err) {
      log(`[escrow-keeper] ${new Date().toISOString()} tick failed: ${revertReason(err)}`);
    }
    if (o.once) return;
    await sleep(o.intervalMs);
  }
}

// ---------------------------------------------------------------- state

export type KnownPayment = { hash: Hex; epoch: string; index: string; payer: Address; info: PaymentInfoJson; authorizeTx: Hex; state: (typeof PAY_STATE)[number]; settleTx?: Hex; captured?: string; voided?: string; voidOk?: boolean; retryTx?: Hex };
export type FiledDispute = {
  disputeId: string;
  slot: number;
  saleIndex: number;
  buyer: Address;
  nonce: Hex;
  fileTx: Hex;
  evidenceTx?: Hex;
  evidenceNote?: string;
  ruling?: number;
  ruledBy?: "kleros" | "fork-simulated";
  /** Audit round 2 (appeal override): defence txs sent, and whether the executed ruling was an override. */
  appealDefence?: { tx: Hex; value: string; choice: string }[];
  overridden?: boolean;
};
export type EpochRec = {
  committed?: CommittedTree;
  /** Audit round 2 (final-audit F4, ported): every tree sent, one per root, so the on-chain root always has its tree. */
  committedTrees?: CommittedTree[];
  /** Audit round 2: vault sale indices of an Open epoch that no seller-store record covers (cannot be disclosed). */
  foreign?: number[];
  /** Audit round 2: appeal-override alerts. */
  appealAlerts?: string[];
  pins: Record<number, { cid: string; stub: boolean }>;
  disputes: FiledDispute[];
  txs: { what: string; tx: Hex }[];
  finalSeenAt?: string;
  outcome?: { liable: string; decided: string };
  lastStep?: string;
  lastError?: string;
};
export type KeeperState = { v: 1; vault: Address; operator: Address; scannedTo: string; payments: Record<string, KnownPayment>; epochs: Record<string, EpochRec>; alerts: string[]; updatedAt: string };

export type EscrowKeeperOpts = {
  net: EscrowNet;
  d: EscrowDeployment;
  keeper: EscrowAccount;
  signer: EscrowAccount;
  store: SellerStore;
  pool: Map<string, PoolItem>;
  log?: (m: string) => void;
  /** Close as soon as the signer may (n >= k) instead of waiting for epochDuration. */
  closeEarly?: boolean;
  minSales?: number;
  commitLead?: bigint;
  /** Fork only: play the VRF coordinator with this word. */
  forkWord?: (epoch: bigint) => bigint;
  /** Fork only: play KlerosCore with these rulings (fast-forward; labelled fork-simulated in the state). */
  forkRuling?: (r: { epoch: bigint; slot: number; record?: StoreRecord }) => bigint;
  /** Stub CIDs (fork only; buildCaseFile refuses them on a real network). */
  stubPins: boolean;
  /** Cap on any single fee-pool top-up (wei). */
  maxTopUpWei: bigint;
  chunk?: number;
  statePath?: string;
  /** Only drive these epochs through the court (default: all). Settlement always covers every ready payment. */
  epochs?: (e: bigint) => boolean;
  /** Audit round 2 (F21 ported): close an Open epoch even though some of its sales are in no seller-store record
   *  (--allow-foreign). Default false: such an epoch is held and logged, as the exact keeper does. */
  allowForeign?: boolean;
  /** Audit round 2: cap on one appeal defence (wei); 0 disables the defence (alerts stay). */
  appealDefenceCapWei?: bigint;
};

const empty = (): EpochRec => ({ pins: {}, disputes: [], txs: [] });

export class EscrowKeeper {
  readonly state: KeeperState;
  private readonly send: Sender;
  private readonly pub;
  private readonly log: (m: string) => void;
  private readonly V: { address: Address; abi: typeof vaultAbi };
  private readonly O: { address: Address; abi: typeof operatorAbi };
  private readonly file: string;
  private records: StoreRecord[] = [];

  constructor(readonly o: EscrowKeeperOpts) {
    this.log = o.log ?? console.log;
    this.send = sender(o.net, this.log);
    this.pub = clients(o.net).pub;
    this.V = { address: o.d.vault, abi: vaultAbi };
    this.O = { address: o.d.operator, abi: operatorAbi };
    this.file = o.statePath ?? statePath(o.net);
    const s = readJson<KeeperState | null>(this.file, null);
    if (s && (s.vault !== o.d.vault || s.operator !== o.d.operator)) throw new Error(`${this.file} belongs to vault ${s.vault}, not ${o.d.vault}`);
    this.state = s ?? { v: 1, vault: o.d.vault, operator: o.d.operator, scannedTo: (BigInt(o.d.deployBlock) - 1n).toString(), payments: {}, epochs: {}, alerts: [], updatedAt: "" };
    if (o.forkWord || o.forkRuling) if (!o.net.isFork) throw new Error("fork-simulated VRF/rulings on a real network");
  }

  save() {
    this.state.updatedAt = new Date().toISOString();
    writeJson(this.file, this.state);
  }
  private rec(e: bigint): EpochRec {
    return (this.state.epochs[e.toString()] ??= empty());
  }
  private tx(rec: EpochRec, what: string, r: TransactionReceipt | Hex) {
    rec.txs.push({ what, tx: typeof r === "string" ? r : r.transactionHash });
  }
  private read<T>(functionName: string, args: readonly unknown[] = []): Promise<T> {
    return this.pub.readContract({ ...this.V, functionName, args } as never) as Promise<T>;
  }
  private readOp<T>(functionName: string, args: readonly unknown[] = []): Promise<T> {
    return this.pub.readContract({ ...this.O, functionName, args } as never) as Promise<T>;
  }
  private vcall(functionName: string, args: readonly unknown[] = [], value?: bigint): Call {
    return { ...this.V, functionName, args, value };
  }
  private async now() {
    return (await this.pub.getBlock()).timestamp;
  }

  // ------------------------------------------------------------ one pass

  /** One keeper pass: discover new payments, move every epoch as far as it can go now, settle, retry voids.
   *  Escrow review R4: every part is fault-isolated, as the exact keeper (packages/keeper/src/keeper.ts tick): a
   *  failing step of one epoch (or a failing scan) never stops the other epochs, settlement or the void retries. */
  async tick(): Promise<{ steps: string[]; settled: number; skipped: { hash: Hex; reason: string }[]; retried: number; alerts: string[]; errors: string[] }> {
    const errors: string[] = [];
    const guard = async <T>(what: string, f: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await f();
      } catch (err) {
        const msg = `${what}: ${revertReason(err)}`;
        errors.push(msg);
        this.log(`  ! ${msg}`);
        return fallback;
      }
    };
    try {
      this.records = this.o.store.records();
    } catch (err) {
      errors.push(`seller store: ${(err as Error).message}`);
      this.log(`  ! seller store read failed, using the previous ${this.records.length} record(s): ${(err as Error).message}`);
    }
    const steps: string[] = [];
    await guard("scan payments", () => this.scanPayments(), undefined);
    const cur = await guard("currentEpoch", () => this.read<bigint>("currentEpoch"), -1n);
    for (let e = 0n; e <= cur; e++) if (!this.o.epochs || this.o.epochs(e)) steps.push(...(await guard(`epoch ${e}`, () => this.driveEpoch(e), [] as string[])));
    const s = await guard("settle", () => this.settleReady(), { settled: 0, skipped: [] as { hash: Hex; reason: string }[] });
    const retried = await guard("retry voids", () => this.retryVoids(), 0);
    const alerts = await guard("alerts", () => this.alerts(), this.state.alerts);
    this.save();
    return { steps, settled: s.settled, skipped: s.skipped, retried, alerts, errors };
  }

  // ------------------------------------------------------------ payments

  /** New EscrowSale events of our operator, each joined with the escrow's PaymentAuthorized of the same tx. */
  async scanPayments(range = 50_000n) {
    const latest = await this.pub.getBlockNumber();
    for (let from = BigInt(this.state.scannedTo) + 1n; from <= latest; from += range) {
      const to = from + range - 1n > latest ? latest : from + range - 1n;
      const sales = await this.pub.getContractEvents({ ...this.O, eventName: "EscrowSale", fromBlock: from, toBlock: to } as never);
      for (const ev of sales as unknown as { args: { paymentHash: Hex; epoch: bigint; index: bigint; payer: Address }; transactionHash: Hex }[]) {
        const h = ev.args.paymentHash;
        if (this.state.payments[h]) continue;
        const r = await this.pub.getTransactionReceipt({ hash: ev.transactionHash });
        const info = paymentInfoFromReceipt(r, h, this.o.d.operator, this.o.net.chainId);
        if (!info) throw new Error(`EscrowSale ${h} in ${ev.transactionHash} has no matching PaymentAuthorized`);
        this.state.payments[h] = { hash: h, epoch: ev.args.epoch.toString(), index: ev.args.index.toString(), payer: getAddress(ev.args.payer), info: toJson(info), authorizeTx: ev.transactionHash, state: "Held" };
      }
      this.state.scannedTo = to.toString();
    }
    this.save();
  }

  private async payState(h: Hex) {
    const [, st] = await this.readOp<readonly [bigint, number]>("pays", [h]);
    return PAY_STATE[st] ?? "None";
  }

  /** Every Held payment whose `preview` says ready, settled in simulated chunks (`settleBatch`). */
  async settleReady(): Promise<{ settled: number; skipped: { hash: Hex; reason: string }[] }> {
    const ready: KnownPayment[] = [];
    for (const p of Object.values(this.state.payments)) {
      if (p.state === "Done" && p.settleTx) continue;
      p.state = await this.payState(p.hash);
      // Audit round 2: settled by someone else (settle is permissionless), or by the keeper's own batch whose
      // receipt was lost: take the settlement facts from the operator's EscrowSettled log.
      if ((p.state === "Done" || p.state === "VoidPending") && !p.settleTx)
        await this.recoverSettlement(p).catch((err) => this.log(`  ! payment ${p.hash.slice(0, 10)}: ${revertReason(err)} (retried next tick)`));
      if (p.state !== "Held") continue;
      const [, , ok] = await this.readOp<readonly [bigint, bigint, boolean]>("preview", [fromJson(p.info)]);
      if (ok) ready.push(p);
    }
    if (!ready.length) return { settled: 0, skipped: [] };
    const asArg = (xs: KnownPayment[]) => xs.map((x) => fromJson(x.info));
    const sim = async (functionName: string, args: unknown[]) => {
      await this.pub.simulateContract({ ...this.O, functionName, args, account: this.o.keeper } as never);
    };
    const res = await settleInChunks(
      ready,
      {
        simulateBatch: (xs) => sim("settleBatch", [asArg(xs)]),
        sendBatch: async (xs) => (await this.send(this.o.keeper, { ...this.O, functionName: "settleBatch", args: [asArg(xs)] }, "settle", `settleBatch ${xs.length}`)).transactionHash,
        simulateOne: (x) => sim("settle", [fromJson(x.info)]),
        sendOne: async (x) => (await this.send(this.o.keeper, { ...this.O, functionName: "settle", args: [fromJson(x.info)] }, "settle", `settle ${x.hash.slice(0, 10)}`)).transactionHash,
      },
      this.o.chunk ?? SETTLE_CHUNK,
    );
    for (const s of res.sent) {
      const r = await this.pub.getTransactionReceipt({ hash: s.tx });
      for (const l of r.logs) {
        if (l.address.toLowerCase() !== this.o.d.operator.toLowerCase()) continue;
        try {
          const ev = decodeEventLog({ abi: operatorAbi, data: l.data, topics: l.topics }) as unknown as { eventName: string; args: { paymentHash: Hex; captured: bigint; voided: bigint; voidOk: boolean } };
          if (ev.eventName !== "EscrowSettled") continue;
          const p = this.state.payments[ev.args.paymentHash];
          if (!p) continue;
          Object.assign(p, { state: ev.args.voidOk ? "Done" : "VoidPending", settleTx: s.tx, captured: ev.args.captured.toString(), voided: ev.args.voided.toString(), voidOk: ev.args.voidOk });
          this.rec(BigInt(p.epoch)).txs.push({ what: `settle ${p.hash.slice(0, 10)}`, tx: s.tx });
        } catch {
          /* other operator events */
        }
      }
    }
    for (const k of res.skipped) this.log(`  settle ${k.item.hash}: skipped (${k.reason})`);
    // Audit round 2: an entry skipped as already settled (a lost batch receipt, a front-run settle) is recorded now.
    for (const k of res.skipped) {
      try {
        const st = await this.payState(k.item.hash);
        if (st !== "Held" && !k.item.settleTx) {
          k.item.state = st;
          await this.recoverSettlement(k.item);
        }
      } catch (err) {
        this.log(`  settle ${k.item.hash}: recovery failed, retried next tick (${revertReason(err)})`);
      }
    }
    this.save();
    return { settled: res.sent.reduce((a, s) => a + s.items.length, 0), skipped: res.skipped.map((k) => ({ hash: k.item.hash, reason: k.reason })) };
  }

  /** Audit round 2: fills settleTx, captured, voided and voidOk of a payment that is no longer Held from the
   *  operator's EscrowSettled log (and retryTx from VoidRetried), scanning from the authorize block. Throws when no
   *  log is found (retried next tick). */
  async recoverSettlement(p: KnownPayment): Promise<void> {
    let from = BigInt(this.o.d.deployBlock);
    try {
      from = (await this.pub.getTransactionReceipt({ hash: p.authorizeTx })).blockNumber;
    } catch {
      /* fall back to the deploy block */
    }
    const latest = await this.pub.getBlockNumber({ cacheTime: 0 });
    let settled: { args: { captured: bigint; voided: bigint; voidOk: boolean }; transactionHash: Hex } | undefined;
    let retried: Hex | undefined;
    for (let b = from; b <= latest && !(settled && retried); b += 100_000n) {
      const to = b + 99_999n > latest ? latest : b + 99_999n;
      if (!settled) {
        const logs = (await this.pub.getContractEvents({ ...this.O, eventName: "EscrowSettled", args: { paymentHash: p.hash }, fromBlock: b, toBlock: to } as never)) as unknown as { args: { paymentHash: Hex; captured: bigint; voided: bigint; voidOk: boolean }; transactionHash: Hex }[];
        settled = logs.find((l) => l.args.paymentHash.toLowerCase() === p.hash.toLowerCase());
      }
      if (!retried) {
        const logs = (await this.pub.getContractEvents({ ...this.O, eventName: "VoidRetried", args: { paymentHash: p.hash }, fromBlock: b, toBlock: to } as never)) as unknown as { args: { paymentHash: Hex }; transactionHash: Hex }[];
        retried = logs.find((l) => l.args.paymentHash.toLowerCase() === p.hash.toLowerCase())?.transactionHash;
      }
    }
    if (!settled) throw new Error(`payment ${p.hash} is ${p.state} on the operator but no EscrowSettled log was found`);
    Object.assign(p, { settleTx: settled.transactionHash, captured: settled.args.captured.toString(), voided: settled.args.voided.toString(), voidOk: settled.args.voidOk, ...(retried ? { retryTx: retried } : {}) });
    const rec = this.rec(BigInt(p.epoch));
    if (!rec.txs.some((t) => t.tx === settled!.transactionHash && t.what === `settle ${p.hash.slice(0, 10)}`)) rec.txs.push({ what: `settle ${p.hash.slice(0, 10)} (recovered from EscrowSettled)`, tx: settled.transactionHash });
    this.log(`  payment ${p.hash.slice(0, 10)}: settled outside this keeper's record in ${settled.transactionHash} (captured ${settled.args.captured}, voided ${settled.args.voided}); recorded`);
  }

  /** retryVoid for every VoidPending payment whose void would now succeed (e.g. the buyer was un-blacklisted). */
  async retryVoids(): Promise<number> {
    let n = 0;
    for (const p of Object.values(this.state.payments)) {
      if (p.state !== "VoidPending") continue;
      p.state = await this.payState(p.hash);
      if (!p.settleTx) await this.recoverSettlement(p).catch((err) => this.log(`  ! payment ${p.hash.slice(0, 10)}: ${revertReason(err)} (retried next tick)`));
      if (p.state !== "VoidPending") {
        if (p.state === "Done" && !p.retryTx) await this.recoverSettlement(p).catch(() => undefined); // someone else's retryVoid
        continue;
      }
      try {
        await this.pub.simulateContract({ ...this.O, functionName: "retryVoid", args: [fromJson(p.info)], account: this.o.keeper } as never);
      } catch (e) {
        this.log(`  retryVoid ${p.hash.slice(0, 10)}: not yet (${revertReason(e)})`);
        continue;
      }
      try {
        const r = await this.send(this.o.keeper, { ...this.O, functionName: "retryVoid", args: [fromJson(p.info)] }, "settle", `retryVoid ${p.hash.slice(0, 10)}`);
        p.state = "Done";
        p.retryTx = r.transactionHash;
        n++;
      } catch (e) {
        this.log(`  retryVoid ${p.hash.slice(0, 10)}: send failed (${revertReason(e)}); retried next tick`);
      }
    }
    return n;
  }

  /** Spec §5.5 alerts: Held within 3 days of authorizationExpiry; a final outcome still Held after 1 day. */
  async alerts(): Promise<string[]> {
    const now = await this.now();
    const out: string[] = [];
    for (const p of Object.values(this.state.payments)) {
      if (p.state !== "Held") continue;
      const left = BigInt(p.info.authorizationExpiry) - now;
      if (left < EXPIRY_ALERT_SECONDS) out.push(`payment ${p.hash} (epoch ${p.epoch}) still Held, authorizationExpiry in ${left}s`);
      const rec = this.state.epochs[p.epoch];
      if (rec?.finalSeenAt && now - BigInt(Math.floor(Date.parse(rec.finalSeenAt) / 1000)) > UNSETTLED_ALERT_SECONDS) out.push(`epoch ${p.epoch} final since ${rec.finalSeenAt} but payment ${p.hash} is still Held`);
    }
    this.state.alerts = out;
    for (const a of out) this.log(`  ALERT ${a}`);
    return out;
  }

  // ------------------------------------------------------------ court

  private constsP?: Promise<{ k: number; epochDuration: bigint; disclosureWindow: bigint; commitGrace: bigint; vrfRetryAfter: bigint; courtTimeout: bigint; vrfTimeout: bigint; auditBps: number; sellerName: string }>;
  /** The vault's constants, read once. Audit round 2: a read that fails is NOT cached (a rejected promise kept in
   *  constsP stalled every epoch until a restart); the next call reads again. */
  private consts() {
    if (this.constsP) return this.constsP;
    const p = (async () => {
      const [k, epochDuration, disclosureWindow, commitGrace, vrfRetryAfter, courtTimeout, vrfTimeout, auditBps, sellerName] = await Promise.all([
        this.read<number>("k"),
        this.read<bigint>("epochDuration"),
        this.read<bigint>("disclosureWindow"),
        this.read<bigint>("COMMIT_GRACE"),
        this.read<bigint>("VRF_RETRY_AFTER"),
        this.read<bigint>("COURT_TIMEOUT"),
        this.read<bigint>("VRF_TIMEOUT"),
        this.read<number>("auditBps"),
        this.read<string>("sellerName"),
      ]);
      return { k: Number(k), epochDuration, disclosureWindow, commitGrace, vrfRetryAfter, courtTimeout, vrfTimeout, auditBps: Number(auditBps), sellerName };
    })();
    this.constsP = p;
    p.catch(() => {
      if (this.constsP === p) this.constsP = undefined;
    });
    return p;
  }

  private async index(e: bigint, ep: EpochView) {
    const sales = await this.read<readonly SaleView[]>("salesPage", [e, 0n, 10_000n]);
    const idx = indexEpoch(this.records, this.o.d.vault, e, sales);
    const rec = this.rec(e);
    // W2-R3 (as the exact keeper): disclose against the tree that was committed, not a recomputation. Audit round 2
    // (F4 ported): the tree whose root is the one ON CHAIN, among every tree sent; a re-commit that never landed
    // does not lose the committed one.
    const saved = committedFor(rec, ep.responseRoot);
    const didx = saved ? indexCommitted(saved, this.records, this.o.d.vault, sales) : idx;
    return { sales, idx, didx };
  }

  async facts(e: bigint): Promise<{ f: Facts; ep: EpochView; ix: Awaited<ReturnType<EscrowKeeper["index"]>> }> {
    const c = await this.consts();
    const [ep, cur, now] = await Promise.all([this.read<EpochView>("epochView", [e]), this.read<bigint>("currentEpoch"), this.now()]);
    const ix = await this.index(e, ep);
    let disclosable = 0;
    let primariesUndisclosed = 0;
    if (ep.sampledAt > 0n && ep.status === 2) {
      const [slots, [primary]] = await Promise.all([this.read<readonly SlotView[]>("slotsOf", [e]), this.read<readonly [number, number, number]>("courts", [e])]);
      const rootOk = ix.didx.root !== null && ix.didx.root === ep.responseRoot;
      slots.forEach((sl, i) => {
        if (i < primary && !sl.disclosed) primariesUndisclosed++;
        if (!sl.disclosed && !sl.filed && rootOk && ix.didx.bySale.has(sl.saleIndex)) disclosable++;
      });
    }
    const f: Facts = {
      now,
      ep,
      isCurrent: e === cur,
      sales: ix.sales.length,
      k: c.k,
      epochDuration: c.epochDuration,
      disclosureWindow: c.disclosureWindow,
      commitGrace: c.commitGrace,
      vrfRetryAfter: c.vrfRetryAfter,
      courtTimeout: c.courtTimeout,
      vrfTimeout: c.vrfTimeout,
      commitLead: this.o.commitLead ?? 120n,
      storeRoot: ix.idx.root,
      disclosable,
      primariesUndisclosed,
      closeEarly: !!this.o.closeEarly,
      minSales: this.o.minSales ?? 0,
      night1: false,
      simulateVrf: !!this.o.forkWord && this.o.net.isFork,
      fileForeign: false,
      auditBps: c.auditBps,
      // Audit round 2 (F21/F25 ported): sales no seller-store record covers cannot be disclosed; plan.ts holds an
      // Open epoch that has any (unless --allow-foreign) and counts only store-backed sales toward --min-sales.
      foreignSales: ix.idx.missing.length,
      allowForeign: !!this.o.allowForeign,
    };
    const rec = this.rec(e);
    if (ep.status === 1 && ix.idx.missing.length) {
      if (rec.foreign?.join(",") !== ix.idx.missing.join(","))
        this.log(`  epoch ${e}: ${ix.idx.missing.length} vault sale(s) not in the seller store (cannot be disclosed): sale index ${ix.idx.missing.join(", ")}${this.o.allowForeign ? " (--allow-foreign: closing anyway; the epoch is contaminated)" : "; not closing (--allow-foreign overrides)"}`);
      rec.foreign = ix.idx.missing;
    } else if (ep.status === 1) rec.foreign = undefined;
    return { f, ep, ix };
  }

  /** Runs plan.ts steps for one epoch until it has to wait. `distribute` (Ruled) and a release are settlement. */
  async driveEpoch(e: bigint, maxSteps = 16): Promise<string[]> {
    const done: string[] = [];
    const rec = this.rec(e);
    // Escrow review R1/R2 (the exact keeper's N2-M2): the vault's filed slots are the truth. Disputes filed by a
    // third party (fileDisputes and replaceRefused are permissionless) or by a keeper tx whose receipt wait failed
    // are recorded from the DisputeFiled logs before the court step, so they are followed to a ruling.
    // R3 (W2-R6): then every recorded dispute without a Case file gets one (idempotent, per dispute).
    const st = (await this.read<EpochView>("epochView", [e])).status;
    if (st === 3 || st === 4) await this.recoverDisputes(e, rec);
    if (st === 3) await this.caseFiles(e, rec);
    for (let i = 0; i < maxSteps; i++) {
      const { f, ep, ix } = await this.facts(e);
      const step: Step = nextStep(f);
      const label = "do" in step ? `${step.do} (${step.why})` : "wait" in step ? `wait: ${step.wait}` : `done: ${step.done}`;
      rec.lastStep = label;
      if (ep.status === 4 || ep.status === 5) {
        if (!rec.finalSeenAt) rec.finalSeenAt = new Date().toISOString();
        if (ep.status === 4) rec.outcome = { liable: ep.liable.toString(), decided: ep.decided.toString() };
        else rec.outcome ??= { liable: "0", decided: "1" };
      }
      if (!("do" in step) || step.do === "distribute") break;
      this.log(`  epoch ${e}: ${label}`);
      try {
        const progressed = await this.exec(e, step.do, ep, ix, rec);
        done.push(`${e}:${step.do}`);
        if (!progressed) break;
      } catch (err) {
        rec.lastError = (err as Error).message;
        this.log(`  epoch ${e}: ${step.do} failed: ${rec.lastError}`);
        this.save();
        throw err;
      }
      this.save();
    }
    return done;
  }

  private async exec(e: bigint, what: string, ep: EpochView, ix: Awaited<ReturnType<EscrowKeeper["index"]>>, rec: EpochRec): Promise<boolean> {
    const { keeper, signer } = this.o;
    switch (what) {
      case "commit": {
        const c = committedOf(ix.idx);
        if (!c) return false;
        recordCommit(rec, c); // saved before the tx (W2-R3); earlier trees kept, one per root (F4)
        this.save();
        this.tx(rec, "commitResponses", await this.send(signer, this.vcall("commitResponses", [e, c.root]), "court", `commitResponses e${e}`));
        return true;
      }
      case "close":
        this.tx(rec, "closeEpoch", await this.send(signer, this.vcall("closeEpoch"), "court", `closeEpoch e${e}`));
        return true;
      case "requestRandomness":
        await installArbSysStub(this.o.net);
        this.tx(rec, "requestRandomness", await this.send(keeper, this.vcall("requestRandomness", [e]), "court", `requestRandomness e${e}`));
        return true;
      case "fulfilVrf": {
        const word = this.o.forkWord!(e);
        const r = await asImpersonated(this.o.net, VRF_COORDINATOR, (acct) => this.send(acct, this.vcall("rawFulfillRandomWords", [ep.vrfRequestId, [word]]), "fork-only", `fork: VRF word for e${e}`));
        this.tx(rec, "fork: rawFulfillRandomWords", r);
        return true;
      }
      case "release":
        this.tx(rec, "release", await this.send(keeper, this.vcall("release", [e]), "court", `release e${e}`));
        return true;
      case "drawSample":
        this.tx(rec, "drawSample", await this.send(keeper, this.vcall("drawSample", [e]), "court", `drawSample e${e}`));
        return true;
      case "disclose":
        return this.disclose(e, ep, ix, rec);
      case "file": {
        const [primary] = await this.read<readonly [number, number, number]>("courts", [e]);
        await this.ensureFees(BigInt(primary), rec, `file e${e}`);
        const r = await this.send(keeper, this.vcall("fileDisputes", [e]), "court", `fileDisputes e${e}`);
        this.tx(rec, "fileDisputes", r);
        await this.recordFiled(e, rec, r.transactionHash);
        await this.caseFiles(e, rec);
        return true;
      }
      case "court":
        return this.court(e, rec, ep, ix);
      case "expire":
        this.tx(rec, "expire", await this.send(keeper, this.vcall("expire", [e]), "court", `expire e${e}`));
        return true;
      default:
        throw new Error(`unknown step ${what}`);
    }
  }

  private async disclose(e: bigint, ep: EpochView, ix: Awaited<ReturnType<EscrowKeeper["index"]>>, rec: EpochRec): Promise<boolean> {
    if (ix.didx.root !== ep.responseRoot) throw new Error(`store root ${ix.didx.root} != committed ${ep.responseRoot}: cannot disclose`);
    const slots = await this.read<readonly SlotView[]>("slotsOf", [e]);
    let n = 0;
    for (let i = 0; i < slots.length; i++) {
      const sl = slots[i];
      if (sl.disclosed || sl.filed) continue;
      const r = ix.didx.bySale.get(sl.saleIndex);
      if (!r) continue;
      // As the exact keeper (W2-R4): one slot's failure (pin endpoint, missing bytes) never stops the other slots.
      try {
        const bytes = this.o.store.responseBytes(r);
        const pinned = (rec.pins[sl.saleIndex] ??= await pin(new TextDecoder().decode(bytes), `response-${r.responseHash}.json`, { stub: this.o.stubPins }));
        this.save();
        const proof = proofFor(ix.didx, r);
        this.tx(rec, `disclose slot ${i}`, await this.send(this.o.signer, this.vcall("disclose", [e, BigInt(i), r.responseHash, pinned.cid, r.receiptSig, proof]), "court", `disclose e${e} slot ${i}`));
        n++;
      } catch (err) {
        rec.lastError = `disclose slot ${i} (sale ${sl.saleIndex}) failed: ${revertReason(err)}`;
        this.log(`  ! epoch ${e}: ${rec.lastError}`);
      }
    }
    return n > 0;
  }

  private async ensureFees(cases: bigint, rec: EpochRec, label: string) {
    const cost = await this.pub.readContract({ address: KLEROS_CORE, abi: coreAbi, functionName: "arbitrationCost", args: [ARBITRATOR_EXTRA_DATA] });
    const pool = await this.read<bigint>("feePool");
    const need = cost * cases;
    if (pool >= need) return;
    const topUp = need - pool;
    if (topUp > this.o.maxTopUpWei) throw new Error(`${label}: fee pool top-up ${topUp} wei exceeds the cap ${this.o.maxTopUpWei} wei`);
    this.tx(rec, "fundFees", await this.send(this.o.keeper, this.vcall("fundFees", [], topUp), "fees", `fundFees ${label}`));
  }

  /** Records every filed slot of epoch `e` the keeper has not recorded (the vault is the truth), each with the tx
   *  that filed it from the vault's DisputeFiled logs; `fallbackTx` (the keeper's own filing tx) only when no log
   *  is found for a slot. Returns how many were added. */
  private async recordFiled(e: bigint, rec: EpochRec, fallbackTx?: Hex): Promise<number> {
    const [slots, [primary], sales] = await Promise.all([
      this.read<readonly SlotView[]>("slotsOf", [e]),
      this.read<readonly [number, number, number]>("courts", [e]),
      this.read<readonly SaleView[]>("salesPage", [e, 0n, 10_000n]),
    ]);
    if (!needsDisputeSync(slots, rec.disputes)) return 0;
    const txs = await this.disputeFiledTxs(e, rec);
    const add = unrecordedDisputes(slots, primary, sales, rec.disputes, (slot) => {
      const tx = txs.get(slot) ?? fallbackTx;
      if (!tx) throw new Error(`epoch ${e} slot ${slot}: filed on chain but no DisputeFiled log found`);
      return tx;
    });
    for (const x of add) {
      rec.disputes.push({ disputeId: x.disputeId, slot: x.slot, saleIndex: x.saleIndex, buyer: x.buyer, nonce: x.nonce, fileTx: x.fileTx });
      this.log(`  epoch ${e}: dispute #${x.disputeId} (slot ${x.slot}, sale ${x.saleIndex}) recorded, filed in ${x.fileTx}`);
    }
    this.save();
    return add.length;
  }

  /** R1/R2: filed slots the keeper missed (a third party filed, or the keeper's own receipt wait failed). */
  private async recoverDisputes(e: bigint, rec: EpochRec) {
    const n = await this.recordFiled(e, rec);
    if (n) this.log(`  epoch ${e}: recovered ${n} dispute(s) filed outside the keeper's record from DisputeFiled logs`);
  }

  /** slot -> tx of the vault's DisputeFiled(epoch e) logs, from the vault's deploy block (a dispute cannot be filed
   *  before its sample is drawn; the drawSample tx, when the keeper sent it, narrows the range). */
  private async disputeFiledTxs(e: bigint, rec: EpochRec): Promise<Map<number, Hex>> {
    let from = BigInt(this.o.d.deployBlock);
    const sampleTx = rec.txs.find((t) => t.what === "drawSample")?.tx;
    if (sampleTx) {
      try {
        from = (await this.pub.getTransactionReceipt({ hash: sampleTx })).blockNumber;
      } catch {
        /* fall back to the deploy block */
      }
    }
    const latest = await this.pub.getBlockNumber({ cacheTime: 0 }); // never a cached (stale) head: a log just mined must be found
    const out = new Map<number, Hex>();
    for (let b = from; b <= latest; b += 100_000n) {
      const to = b + 99_999n > latest ? latest : b + 99_999n;
      const logs = await this.pub.getContractEvents({ ...this.V, eventName: "DisputeFiled", args: { epoch: e }, fromBlock: b, toBlock: to } as never);
      for (const l of logs as unknown as { args: { epoch: bigint; slot: bigint }; transactionHash: Hex }[]) if (l.args.epoch === e) out.set(Number(l.args.slot), l.transactionHash);
    }
    return out;
  }

  /** W2-R6 for the escrow keeper key: the tx of a "Case file" this key already submitted for `disputeId` since the
   *  block of its filing tx, or null. A submission that was mined but whose receipt wait failed is not sent twice. */
  private async findCaseFile(disputeId: string, fileTx: Hex): Promise<Hex | null> {
    let from = BigInt(this.o.d.deployBlock);
    try {
      from = (await this.pub.getTransactionReceipt({ hash: fileTx })).blockNumber;
    } catch {
      /* fall back to the deploy block */
    }
    const party = this.o.keeper.address;
    const latest = await this.pub.getBlockNumber({ cacheTime: 0 }); // never a cached (stale) head (a Case file mined a moment ago)
    for (let b = from; b <= latest; b += 100_000n) {
      const to = b + 99_999n > latest ? latest : b + 99_999n;
      const logs = await this.pub.getContractEvents({ address: EVIDENCE_MODULE, abi: evidenceAbi, eventName: "Evidence", args: { _externalDisputeID: BigInt(disputeId), _party: party }, fromBlock: b, toBlock: to });
      const hit = pickCaseFileLog(logs as never, party);
      if (hit) return hit;
    }
    return null;
  }

  /** One "Case file" per filed dispute (built with ops/lib/flow buildCaseFile against the escrow vault, the same
   *  CaseData), submitted from the escrow keeper key. An undisclosed slot gets no Case file. */
  private async caseFiles(e: bigint, rec: EpochRec) {
    if (!rec.disputes.some((d) => !d.evidenceTx && !d.evidenceNote)) return;
    const slots = await this.read<readonly SlotView[]>("slotsOf", [e]);
    const c = await this.consts();
    const opsNet = { ...NETWORKS[this.o.net.name], rpcUrl: this.o.net.rpcUrl };
    for (const d of rec.disputes) {
      if (d.evidenceTx || d.evidenceNote) continue;
      const sl = slots[d.slot];
      const r = this.records.find((x) => x.vault.toLowerCase() === this.o.d.vault.toLowerCase() && x.from.toLowerCase() === d.buyer.toLowerCase() && x.nonce.toLowerCase() === d.nonce.toLowerCase() && x.responseHash === sl.responseHash);
      if (!sl.disclosed || !r) {
        d.evidenceNote = "not disclosed: no Case file (the policy counts it as not as promised)";
        continue;
      }
      // R3: one dispute's failure (RPC, receipt timeout, a source read) never stops the others; retried next tick.
      try {
        const prior = await this.findCaseFile(d.disputeId, d.fileTx);
        if (prior) {
          d.evidenceTx = prior;
          this.log(`  Case file #${d.disputeId} already on chain: ${prior}`);
          this.save();
          continue;
        }
        const pinned = rec.pins[d.saleIndex]?.cid === sl.responseCid ? rec.pins[d.saleIndex] : { cid: sl.responseCid, stub: false };
        const src = caseFileSource(this.o.store, this.o.pool, r, { cid: sl.responseCid, stub: pinned.stub });
        const { json } = await buildCaseFile(opsNet, { vault: this.o.d.vault, sellerName: c.sellerName, epoch: e, saleIndex: d.saleIndex, src });
        const tr = await this.send(this.o.keeper, { address: EVIDENCE_MODULE, abi: evidenceAbi, functionName: "submitEvidence", args: [BigInt(d.disputeId), json] }, "evidence", `Case file #${d.disputeId}`);
        d.evidenceTx = tr.transactionHash;
        this.tx(rec, `evidence #${d.disputeId}`, tr);
      } catch (err) {
        rec.lastError = `Case file #${d.disputeId} failed: ${revertReason(err)}`;
        this.log(`  ! epoch ${e}: ${rec.lastError} (retried next tick)`);
      }
      this.save();
    }
  }

  /** InCourt: rulings (fork: impersonated KlerosCore; live: passPeriod/executeRuling when due), spares for
   *  refused cases, finalize when every primary has a final ruling. Returns whether anything changed. */
  private async court(e: bigint, rec: EpochRec, ep: EpochView, ix: Awaited<ReturnType<EscrowKeeper["index"]>>): Promise<boolean> {
    let changed = false;
    // R1/R2 again, in case a dispute was filed between the start of the tick and now; then its Case file (R3).
    await this.recoverDisputes(e, rec);
    await this.caseFiles(e, rec);
    const slots = await this.read<readonly SlotView[]>("slotsOf", [e]);
    for (const d of rec.disputes) {
      const [, , , ruled, ruling] = await this.read<readonly [bigint, number, boolean, boolean, number]>("disputes", [BigInt(d.disputeId)]);
      if (ruled) {
        d.ruling = Number(ruling);
        d.ruledBy ??= this.o.forkRuling ? "fork-simulated" : "kleros";
        continue;
      }
      if (this.o.forkRuling) {
        const r = this.records.find((x) => x.from.toLowerCase() === d.buyer.toLowerCase() && x.nonce.toLowerCase() === d.nonce.toLowerCase());
        const want = this.o.forkRuling({ epoch: e, slot: d.slot, record: slots[d.slot].disclosed ? r : undefined });
        const tr = await asImpersonated(this.o.net, KLEROS_CORE, (core) => this.send(core, this.vcall("rule", [BigInt(d.disputeId), want]), "fork-only", `fork: KlerosCore rule(${d.disputeId}, ${want})`));
        this.tx(rec, `fork: rule #${d.disputeId}`, tr);
        Object.assign(d, { ruling: Number(want), ruledBy: "fork-simulated" });
        changed = true;
        continue;
      }
      changed = (await this.followKleros(BigInt(d.disputeId), rec)) || changed;
    }
    // W2-R4 (as the exact keeper): spares not disclosed before filing are disclosed while InCourt (best effort, per
    // slot), so a spare filed by replaceRefused carries its response and gets a Case file.
    if (ix.didx.root !== null && ix.didx.root.toLowerCase() === ep.responseRoot.toLowerCase()) changed = (await this.disclose(e, ep, ix, rec)) || changed;
    // A refused primary (ruling 0) with a spare left: replace it (pays one more arbitration cost).
    const [primary, m, nextSpare] = await this.read<readonly [number, number, number]>("courts", [e]);
    if (nextSpare < m) {
      const fresh = await this.read<readonly SlotView[]>("slotsOf", [e]);
      for (let p = 0; p < primary; p++) {
        let a = p;
        while (fresh[a].replacedByPlus1 !== 0) a = fresh[a].replacedByPlus1 - 1;
        const dv = await this.read<readonly [bigint, number, boolean, boolean, number]>("disputes", [fresh[a].disputeId]);
        if (dv[3] && dv[4] === 0) {
          await this.ensureFees(1n, rec, `spare e${e}`);
          const r = await this.send(this.o.keeper, this.vcall("replaceRefused", [e, BigInt(p)]), "court", `replaceRefused e${e} slot ${p}`);
          this.tx(rec, `replaceRefused slot ${p}`, r);
          await this.recordFiled(e, rec, r.transactionHash);
          await this.caseFiles(e, rec);
          return true;
        }
      }
    }
    try {
      await this.pub.simulateContract({ ...this.V, functionName: "finalize", args: [e], account: this.o.keeper } as never);
    } catch {
      return changed;
    }
    this.tx(rec, "finalize", await this.send(this.o.keeper, this.vcall("finalize", [e]), "court", `finalize e${e}`));
    return true;
  }

  private async followKleros(id: bigint, rec: EpochRec): Promise<boolean> {
    const defended = await this.defendAppeal(id, rec);
    const [court, , period, coreRuled, lastChange] = await this.pub.readContract({ address: KLEROS_CORE, abi: coreAbi, functionName: "disputes", args: [id] });
    const times = await this.pub.readContract({ address: KLEROS_CORE, abi: coreAbi, functionName: "getTimesPerPeriod", args: [court] });
    const now = await this.now();
    const fn = period === 4 && !coreRuled ? "executeRuling" : period < 4 && now >= lastChange + times[period] ? "passPeriod" : null;
    if (!fn) return defended;
    try {
      await this.pub.simulateContract({ address: KLEROS_CORE, abi: coreAbi, functionName: fn, args: [id], account: this.o.keeper });
    } catch {
      return defended;
    }
    this.tx(rec, `${fn}(${id})`, await this.send(this.o.keeper, { address: KLEROS_CORE, abi: coreAbi, functionName: fn, args: [id] }, "court", `${fn}(${id})`));
    return true;
  }

  /** Audit round 2 (appeal override, ops/lib/appeal.ts): in the appeal period, if another choice is fully funded
   *  and the jurors' ruling is not, fund the ruling's side from the keeper key; at execution, record an override.
   *  Returns whether a defence was sent. Never throws (the next tick retries). */
  private async defendAppeal(id: bigint, rec: EpochRec): Promise<boolean> {
    const d = rec.disputes.find((x) => x.disputeId === id.toString());
    try {
      const a = await readAppealState(this.pub as never, KLEROS_CORE, id);
      const plan = planAppealDefence(a, this.o.appealDefenceCapWei ?? DEFAULT_DEFENCE_CAP_WEI);
      if (a.overridden && d) d.overridden = true;
      if (plan.alert) {
        const note = `#${id}: ${plan.alert}`;
        if (!(rec.appealAlerts ?? []).includes(note)) {
          rec.appealAlerts = [...(rec.appealAlerts ?? []), note];
          this.log(`  ALERT ${note}`);
        }
      }
      if (!plan.fund) return false;
      const r = await this.send(this.o.keeper, { address: a.disputeKit, abi: disputeKitAbi, functionName: "fundAppeal", args: [id, plan.fund.choice], value: plan.fund.value }, "court", `fundAppeal(${id}, ${plan.fund.choice}) defence`);
      this.tx(rec, `fundAppeal #${id} (defence)`, r);
      if (d) d.appealDefence = [...(d.appealDefence ?? []), { tx: r.transactionHash, value: plan.fund.value.toString(), choice: plan.fund.choice.toString() }];
      this.log(`  #${id}: APPEAL DEFENCE ${plan.fund.why}`);
      return true;
    } catch (err) {
      rec.lastError = `appeal check #${id} failed: ${revertReason(err)}`;
      this.log(`  ! ${rec.lastError} (retried next tick)`);
      return false;
    }
  }
}

/** The PaymentInfo of payment `h` from the escrow's PaymentAuthorized log in an authorize receipt, checked:
 *  operator is ours and the hash recomputes. */
export function paymentInfoFromReceipt(r: { logs: readonly { address: string; data: Hex; topics: readonly Hex[] }[] }, h: Hex, operator: Address, chainId: number): PaymentInfo | undefined {
  for (const l of r.logs) {
    if (l.address.toLowerCase() !== ESCROW.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: escrowAbi, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      if (ev.eventName !== "PaymentAuthorized" || ev.args.paymentInfoHash.toLowerCase() !== h.toLowerCase()) continue;
      const pi = ev.args.paymentInfo as unknown as PaymentInfo;
      const info: PaymentInfo = { ...pi, operator: getAddress(pi.operator), payer: getAddress(pi.payer), receiver: getAddress(pi.receiver), token: getAddress(pi.token), feeReceiver: getAddress(pi.feeReceiver), preApprovalExpiry: Number(pi.preApprovalExpiry), authorizationExpiry: Number(pi.authorizationExpiry), refundExpiry: Number(pi.refundExpiry), minFeeBps: Number(pi.minFeeBps), maxFeeBps: Number(pi.maxFeeBps) };
      if (info.operator !== getAddress(operator)) continue;
      if (paymentHash(info, chainId, ESCROW).toLowerCase() !== h.toLowerCase()) continue;
      return info;
    } catch {
      /* other escrow events */
    }
  }
  return undefined;
}

export { PAYMENT_INFO_COMPONENTS };

/** `tsx src/keeper.ts --fork|--live [--once] [--interval 60] [--max-topup-wei 3300000000000000] [--close-early]
 *  [--allow-foreign] [--appeal-defence-cap-wei 5000000000000000] [--only-epoch 0]`.
 *  --only-epoch N: drive only epoch N through the court (r8: an outsider's later epoch is left alone).
 *  --allow-foreign: close an Open epoch even though some of its sales are in no seller-store record (the epoch is
 *  then contaminated: those sales cannot be disclosed). Audit round 2.
 *  Live: real VRF and Kleros rulings only (the fork-simulated word/rulings are demo-script options). */
export function onlyEpoch(v: string | undefined): ((e: bigint) => boolean) | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new Error(`--only-epoch needs an epoch number, got ${v}`);
  const n = BigInt(v);
  return (e) => e === n;
}

export async function main(argv = process.argv) {
  const { arg, KEY_INDEX, loadDeployment, netFromArgs } = await import("./config.js");
  const { escrowAccount } = await import("./keys.js");
  const { escrowStore } = await import("./serve.js");
  const { loadPool } = await import("../../seller/src/pool.js");
  const net = netFromArgs(argv);
  const d = loadDeployment(net);
  const k = new EscrowKeeper({
    net,
    d,
    keeper: await escrowAccount(net, KEY_INDEX.keeper),
    signer: await escrowAccount(net, KEY_INDEX.signer),
    store: escrowStore(net),
    pool: loadPool(),
    stubPins: net.isFork,
    maxTopUpWei: BigInt(arg("max-topup-wei", argv) ?? "3300000000000000"),
    closeEarly: argv.includes("--close-early"),
    allowForeign: argv.includes("--allow-foreign"),
    // r8: --only-epoch N: take only epoch N through the court, so an outsider's later epoch costs nothing and logs
    // nothing. Settlement still covers every ready payment.
    epochs: onlyEpoch(arg("only-epoch", argv)),
    appealDefenceCapWei: arg("appeal-defence-cap-wei", argv) !== undefined ? BigInt(arg("appeal-defence-cap-wei", argv)!) : undefined,
  });
  await keeperLoop({
    once: argv.includes("--once"),
    intervalMs: Number(arg("interval", argv) ?? 60) * 1000,
    tick: async () => {
      const r = await k.tick();
      return `[escrow-keeper] ${new Date().toISOString()} steps ${r.steps.join(", ") || "-"}; settled ${r.settled}; retried voids ${r.retried}; skipped ${r.skipped.length}; alerts ${r.alerts.length}; errors ${r.errors.length}${r.errors.length ? ` (${r.errors.join(" | ")})` : ""}`;
    },
  });
}

if (import.meta.url === `file://${process.argv[1]}`) void main();
