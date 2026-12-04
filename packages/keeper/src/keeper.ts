// The keeper: one tick walks every vault in the deployments file and every epoch of each vault, asks the pure
// planner (plan.ts) for the next step, runs it through the shared ops lifecycle helpers, re-reads the chain and
// repeats until the epoch waits or is done. Idempotent and resumable (chain state first, then
// data/keeper-<network>.json); one vault's error never stops the loop. Night-1 epochs (filed by packages/ops,
// listed in packages/ops/state/<deployments>-<class>.json) are only followed: rulings, spares, finalize,
// distribute, release; never commit, disclose or file.
import { getAddress, keccak256, parseEventLogs, recoverTypedDataAddress, toHex, type Address, type Hex } from "viem";
import { join } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLASS_CONFIG,
  CLASSES,
  loadDeployments,
  NETWORKS,
  readJson,
  statePath,
  writeJson,
  type ClassConfig,
  type ClassName,
  type Deployments,
  type Network,
  type NetworkName,
} from "../../ops/lib/config.js";
import { clients, fmtEth, revertReason, send, vaultAbi } from "../../ops/lib/chain.js";
import { account } from "../../ops/lib/keys.js";
import { pin } from "../../ops/lib/pin.js";
import { buildCaseFile, context, submitCaseFile, submitEvidence, syncFiled, writeShowcase, type ClassState, type Ctx } from "../../ops/lib/flow.js";
import { night1Of, spendLeft } from "./night1.js";
import {
  arbitrationCost,
  distributeAll,
  ensureFeePool,
  finalizeEpoch,
  followDispute,
  fulfilOnFork,
  progressCourt,
  releaseEpoch,
  requestRandomness,
  STATUS,
  vaultReader,
  ZERO_ADDRESS,
  type EpochView,
  type SlotView,
} from "../../ops/lib/lifecycle.js";
import { receiptTypedData } from "../../seller/src/receipt.js";
import { verifyIpfs } from "../../showcase/src/ipfs.js";
import { needsDisputeSync, redactUnruled, unrecordedDisputes } from "./disputes.js";
import { nextStep, type Facts, type Step } from "./plan.js";
import { caseFileSource, committedFor, committedOf, indexCommitted, recordCommit, indexEpoch, loadPool, proofFor, SellerStore, type CommittedTree, type EpochIndex, type PoolItem, type StoreRecord } from "./store.js";
import { buildStatus, type KeeperStatus } from "./status.js";

export const KEEPER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

export type TxRec = { step: string; tx: Hex; link: string; at: string };
export type DisputeRec = {
  slot: number;
  primary: boolean;
  saleIndex: number;
  disputeId: string;
  fileTx: Hex;
  buyer: Address;
  nonce: Hex;
  questionId?: string;
  mode?: string;
  /** Never written by the keeper (labels come from the seller store); redacted like mode if present (N2-M5). */
  cheatKind?: string;
  evidenceTx?: Hex;
  evidenceName?: string;
  evidenceNote?: string;
  ruling?: number;
};
export type EpochRec = {
  cls: ClassName;
  vault: Address;
  epoch: string;
  origin: "night1" | "keeper";
  txs: TxRec[];
  pins: Record<string, { cid: string; stub: boolean }>;
  disputes: DisputeRec[];
  topUpWei: string;
  refunds: { tx: Hex; count: number }[];
  refused: string[];
  owed?: { buyer: Address; amount: string; note: string }[];
  next?: string;
  lastError?: string;
  /** Fork runs over real deployments keep their own copy of the ops night-1 state (never written back). */
  night1State?: ClassState;
  /** The exact tree sent with the last commitResponses (W2-R3): disclosures use it when its root is on chain. */
  committed?: CommittedTree;
  /** Every tree sent, one per root (final audit): a re-commit that does not land keeps the on-chain root's tree. */
  committedTrees?: CommittedTree[];
  /** Audit round 2: appeal-override alerts (a ruling decided by single-sided appeal funding) and defences sent. */
  appealAlerts?: string[];
};
export type KeeperState = {
  network: NetworkName;
  deployments: NetworkName;
  epochs: Record<string, EpochRec>;
  /** F2: every fee-pool top-up the deployer paid, all epochs together (wei). */
  spentWei?: string;
};

export type KeeperOpts = {
  net: Network;
  deployments: NetworkName;
  storeDir?: string;
  dataDir: string;
  only?: ClassName[];
  simulateVrf: boolean;
  simulateRulings: boolean;
  refuse: Set<string>;
  /** Stub CIDs (fork rehearsal) instead of the Kleros pinning endpoint. Refused on a real network. */
  stubPins: boolean;
  /** Max wei one fee-pool top-up may take from the deployer, and per epoch in total. */
  topUpCap: bigint;
  /** F2: max wei of fee-pool top-ups across ALL epochs for this state file (default 0.01 ETH). */
  spendCap?: bigint;
  /** F2: no deployer-paid VRF request, filing or top-up while the deployer holds less than this (default 0.002 ETH). */
  minDeployerBalance?: bigint;
  /** F2: also request VRF and file for Closed epochs whose sales are in no seller-store record. */
  fileForeign?: boolean;
  /** Final audit: close an Open epoch even when some of its sales are in no seller-store record. */
  allowForeign?: boolean;
  closeEarly: boolean;
  /** Per-class sale count an Open epoch must reach before the keeper commits-to-close or closes it. */
  minSales?: Partial<Record<ClassName, number>>;
  commitLead: bigint;
  maxSteps?: number;
  log?: (s: string) => void;
};

const key = (cls: string, e: bigint | string) => `${cls}:${e}`;

export class Keeper {
  readonly net: Network;
  readonly d: Deployments;
  readonly store: SellerStore;
  readonly pool: Map<string, PoolItem>;
  readonly statePath: string;
  readonly statusPath: string;
  state: KeeperState;
  private log: (s: string) => void;
  private records: StoreRecord[] = [];
  private ctxCache = new Map<ClassName, Ctx>();
  /** Set when this tick wrote an ops night-1 state file (the showcase is regenerated only then). */
  opsStateDirty = false;

  constructor(readonly o: KeeperOpts) {
    this.net = o.net;
    if (!o.net.isFork && (o.simulateVrf || o.simulateRulings)) throw new Error("--simulate-* are fork-only");
    if (!o.net.isFork && o.stubPins) throw new Error("stub CIDs are fork-only");
    const dnet = NETWORKS[o.deployments];
    if (dnet.chainId !== o.net.chainId) throw new Error(`deployments ${o.deployments} are for chain ${dnet.chainId}`);
    if (!o.net.isFork && o.deployments !== o.net.name) throw new Error("a real network uses its own deployments");
    this.d = loadDeployments(dnet);
    this.store = new SellerStore(o.net.name, o.storeDir);
    this.pool = loadPool();
    const suffix = o.net.name === o.deployments ? o.net.name : `${o.net.name}-${o.deployments}`;
    this.statePath = join(o.dataDir, `keeper-state-${suffix}.json`);
    // The dashboard reads keeper-status.json: only the real network writes it; rehearsals get their own file.
    this.statusPath = join(o.dataDir, o.net.isFork ? `keeper-status-${suffix}.json` : "keeper-status.json");
    this.state = readJson<KeeperState>(this.statePath, { network: o.net.name, deployments: o.deployments, epochs: {} });
    this.log = o.log ?? ((s) => console.log(s));
  }

  private save() {
    writeJson(this.statePath, this.state);
  }

  /** Ops writes night-1 states only when this run is on the deployments' own network. */
  private get writesOpsState() {
    return this.o.net.name === this.o.deployments;
  }

  private night1(cls: ClassName): ClassState | null {
    return readJson<ClassState | null>(statePath(NETWORKS[this.o.deployments], cls), null);
  }

  /** F2: fee-pool budget left for this epoch: min(per-epoch cap left, global cap left). */
  private budget(rec: EpochRec): bigint {
    return spendLeft(this.o.topUpCap, BigInt(rec.topUpWei), this.o.spendCap ?? 10_000_000_000_000_000n, BigInt(this.state.spentWei ?? "0"));
  }
  private spent(rec: EpochRec, wei: bigint) {
    rec.topUpWei = (BigInt(rec.topUpWei) + wei).toString();
    this.state.spentWei = (BigInt(this.state.spentWei ?? "0") + wei).toString();
  }
  /** F2: throws (no tx) when the deployer is below the balance floor. */
  private async deployerFloor(what: string) {
    const floor = this.o.minDeployerBalance ?? 2_000_000_000_000_000n;
    const bal = await clients(this.net).pub.getBalance({ address: account("DEPLOYER_PK").address });
    if (bal < floor) throw new Error(`deployer balance ${fmtEth(bal)} is below the floor ${fmtEth(floor)}: not sending ${what}`);
  }

  private ctx(cfg: ClassConfig): Ctx {
    let c = this.ctxCache.get(cfg.name);
    if (!c) {
      c = context(this.net, this.d, cfg);
      this.ctxCache.set(cfg.name, c);
    }
    return c;
  }

  private rec(cls: ClassName, vault: Address, e: bigint, night1: boolean): EpochRec {
    const k = key(cls, e);
    const r = (this.state.epochs[k] ??= {
      cls,
      vault,
      epoch: e.toString(),
      origin: night1 ? "night1" : "keeper",
      txs: [],
      pins: {},
      disputes: [],
      topUpWei: "0",
      refunds: [],
      refused: [],
    });
    if (r.vault.toLowerCase() !== vault.toLowerCase()) throw new Error(`keeper state ${k} is for vault ${r.vault}`);
    return r;
  }

  private tx(rec: EpochRec, step: string, tx: Hex | undefined) {
    if (!tx) return;
    rec.txs.push({ step, tx, link: this.net.explorerTx(tx), at: new Date().toISOString() });
    this.save();
  }

  /** One pass over every vault and epoch. Returns the status written. */
  async tick(): Promise<KeeperStatus> {
    // N2-L1: a store read error never stops the tick for every vault. records() skips malformed lines; if the read
    // itself fails, the last good records are kept for this tick.
    try {
      this.records = this.store.records();
      if (this.store.skipped.length) this.log(`  ! seller store: skipped ${this.store.skipped.length} malformed line(s): ${this.store.skipped.map((x) => x.line).join(", ")}`);
    } catch (err) {
      this.log(`  ! seller store read failed, using the previous ${this.records.length} record(s): ${(err as Error).message}`);
    }
    const { pub } = clients(this.net);
    for (const cls of CLASSES) {
      if (this.o.only && !this.o.only.includes(cls)) continue;
      const v = this.d.vaults[cls];
      if (!v) continue;
      try {
        const cur = await vaultReader(this.net, v.address).currentEpoch();
        for (let e = 0n; e <= cur; e++) {
          try {
            await this.runEpoch(cls, v.address, v.config, e);
          } catch (err) {
            const rec = this.state.epochs[key(cls, e)];
            const msg = revertReason(err);
            if (rec) rec.lastError = `${new Date().toISOString()} ${msg}`;
            this.log(`  ! ${cls} epoch ${e}: ${msg}`);
          }
        }
      } catch (err) {
        this.log(`  ! ${cls}: ${revertReason(err)}`);
      }
      this.save();
    }
    // Final audit: rewrite the showcase only when this tick changed an ops night-1 state (writeShowcase also keeps
    // the hand-written sections), so a running keeper never touches docs/showcase.md while the operator edits it.
    if (this.writesOpsState && this.opsStateDirty) writeShowcase(this.net);
    this.opsStateDirty = false;
    const status = await buildStatus(this, pub);
    writeJson(this.statusPath, status);
    return status;
  }

  private async runEpoch(cls: ClassName, vault: Address, cfg: ClassConfig, e: bigint) {
    const vr = vaultReader(this.net, vault);
    let ep = await vr.epoch(e);
    const { night1, stateOk } = night1Of(this.o.deployments, cls, vault, e, this.night1(cls));
    if (!stateOk) throw new Error(`${cls} epoch ${e} is a pinned night-1 epoch but its ops state file is missing or names another epoch: not acting`);
    // Quiet epochs: settled and nothing left to do, never touched by the keeper -> no record, no reads.
    if (!this.state.epochs[key(cls, e)] && !night1 && ep.status === 5 && (ep.released || ep.revenue === ep.paidOut)) return;
    if (!this.state.epochs[key(cls, e)] && ep.status === 1 && (await vr.salesCount(e)) === 0n) return;
    const rec = this.rec(cls, vault, e, night1);
    rec.lastError = undefined;
    const consts = await this.consts(vault);
    // N2-M2: the vault's filed slots are the truth. A failure after fileDisputes/replaceRefused was mined but
    // before the keeper recorded the disputes must not leave them unfollowed and without a Case file.
    if (!night1 && (ep.status === 3 || ep.status === 4)) await this.recoverDisputes(vault, e, rec);
    const max = this.o.maxSteps ?? 16;
    let last = "";
    for (let i = 0; i < max; i++) {
      ep = await vr.epoch(e);
      const { facts, idx, didx } = await this.facts(cfg, vault, e, ep, consts, night1, rec);
      const step = nextStep(facts);
      const label = "do" in step ? `${step.do} (${step.why})` : "wait" in step ? `wait: ${step.wait}` : `done: ${step.done}`;
      rec.next = label;
      if (!("do" in step)) break;
      if (label === last && step.do === "court") break; // court made no progress this tick
      this.log(`== ${cls} epoch ${e} [${STATUS[ep.status]}${night1 ? ", night-1" : ""}]: ${label}`);
      const progressed = await this.run(step, cls, cfg, vault, e, ep, rec, idx, didx, night1);
      this.save();
      if (!progressed) break;
      last = label;
    }
    // Evidence catch-up for every dispute the keeper filed (idempotent), and owed pushes.
    if (!night1) await this.evidenceCatchUp(cfg, vault, e, rec);
    await this.owed(vault, e, rec);
  }

  private constsCache = new Map<string, Awaited<ReturnType<Keeper["readConsts"]>>>();
  private async consts(vault: Address) {
    let c = this.constsCache.get(vault);
    if (!c) {
      c = await this.readConsts(vault);
      this.constsCache.set(vault, c);
    }
    return c;
  }
  private async readConsts(vault: Address) {
    const { read } = vaultReader(this.net, vault);
    const [epochDuration, disclosureWindow, commitGrace, vrfRetryAfter, courtTimeout, vrfTimeout, k, signer, sellerName, auditBps] = await Promise.all([
      read<bigint>("epochDuration"),
      read<bigint>("disclosureWindow"),
      read<bigint>("COMMIT_GRACE"),
      read<bigint>("VRF_RETRY_AFTER"),
      read<bigint>("COURT_TIMEOUT"),
      read<bigint>("VRF_TIMEOUT"),
      read<number>("k"),
      read<Address>("signer"),
      read<string>("sellerName"),
      read<number>("auditBps"),
    ]);
    return { epochDuration, disclosureWindow, commitGrace, vrfRetryAfter, courtTimeout, vrfTimeout, k: Number(k), signer, sellerName, auditBps: Number(auditBps) };
  }

  private async facts(cfg: ClassConfig, vault: Address, e: bigint, ep: EpochView, c: Awaited<ReturnType<Keeper["readConsts"]>>, night1: boolean, rec: EpochRec) {
    const vr = vaultReader(this.net, vault);
    const now = (await clients(this.net).pub.getBlock()).timestamp;
    const sales = night1 ? [] : await vr.sales(e);
    const idx = indexEpoch(this.records, vault, e, sales);
    // W2-R3: disclose against the tree the keeper actually committed (saved in its state), not a recomputation.
    // Final audit: any tree the keeper sent whose root is on chain, not only the last one sent.
    const saved = night1 ? undefined : committedFor(rec, ep.responseRoot);
    const didx = saved ? indexCommitted(saved, this.records, vault, sales) : idx;
    let disclosable = 0;
    let primariesUndisclosed = 0;
    if (ep.sampledAt > 0n && ep.status === 2) {
      const [slots, [primary]] = await Promise.all([vr.slots(e), vr.courts(e)]);
      const rootOk = didx.root !== null && didx.root === ep.responseRoot;
      slots.forEach((sl, i) => {
        if (i < primary && !sl.disclosed) primariesUndisclosed++;
        if (!sl.disclosed && !sl.filed && rootOk && didx.bySale.has(sl.saleIndex)) disclosable++;
      });
      if (!rootOk && !night1) rec.lastError = `store root ${didx.root} != committed ${ep.responseRoot}: cannot disclose`;
    }
    const facts: Facts = {
      now,
      ep,
      isCurrent: true,
      sales: night1 ? Number(await vr.salesCount(e)) : sales.length,
      k: c.k,
      epochDuration: c.epochDuration,
      disclosureWindow: c.disclosureWindow,
      commitGrace: c.commitGrace,
      vrfRetryAfter: c.vrfRetryAfter,
      courtTimeout: c.courtTimeout,
      vrfTimeout: c.vrfTimeout,
      commitLead: this.o.commitLead,
      storeRoot: night1 ? null : idx.root,
      disclosable,
      primariesUndisclosed,
      closeEarly: this.o.closeEarly,
      minSales: this.o.minSales?.[cfg.name] ?? 0,
      night1,
      simulateVrf: this.o.simulateVrf && this.net.isFork,
      fileForeign: !!this.o.fileForeign,
      auditBps: c.auditBps,
      foreignSales: night1 ? 0 : idx.missing.length,
      allowForeign: !!this.o.allowForeign,
    };
    if (!night1 && ep.status === 1 && idx.missing.length) this.log(`  ${cfg.name} epoch ${e}: ${idx.missing.length} vault sale(s) not in the seller store (cannot be disclosed)`);
    return { facts, idx, didx };
  }

  /** Runs one step. Returns false when nothing changed (stop for this tick). */
  private async run(step: Extract<Step, { do: string }>, cls: ClassName, cfg: ClassConfig, vault: Address, e: bigint, ep: EpochView, rec: EpochRec, idx: EpochIndex, didx: EpochIndex, night1: boolean): Promise<boolean> {
    const deployer = account("DEPLOYER_PK");
    const seller = account(cfg.sellerKey);
    const V = { address: vault, abi: vaultAbi } as const;
    const net = this.net;
    switch (step.do) {
      case "commit": {
        // W2-R3: persist the exact tree first; it is used for disclosure only once its root is the one on chain.
        const t = committedOf(idx);
        if (t) recordCommit(rec, t);
        this.save();
        const r = await send(net, seller, { ...V, functionName: "commitResponses", args: [e, idx.root!] }, "commit", `commitResponses ${cls} epoch ${e} (${idx.bySale.size} leaves)`);
        this.tx(rec, "commit", r.transactionHash);
        return true;
      }
      case "close": {
        const r = await send(net, seller, { ...V, functionName: "closeEpoch" }, "close", `closeEpoch ${cls} epoch ${e}`);
        this.tx(rec, "close", r.transactionHash);
        return true;
      }
      case "requestRandomness": {
        await this.deployerFloor("requestRandomness");
        const r = await requestRandomness(net, deployer, vault, e, `requestRandomness ${cls} epoch ${e}`);
        this.tx(rec, "vrfRequest", r.transactionHash);
        return true;
      }
      case "fulfilVrf": {
        const word = BigInt(keccak256(toHex(`bellwether-keeper-fork-${vault.toLowerCase()}-${e}`)));
        const r = await fulfilOnFork(net, vault, ep.vrfRequestId, word);
        this.tx(rec, "fork:vrfFulfil", r.transactionHash);
        return true;
      }
      case "drawSample": {
        const r = await send(net, deployer, { ...V, functionName: "drawSample", args: [e] }, "sample", `drawSample ${cls} epoch ${e}`);
        this.tx(rec, "sample", r.transactionHash);
        return true;
      }
      case "disclose":
        return this.disclose(cls, cfg, vault, e, rec, didx);
      case "file": {
        await this.deployerFloor("fileDisputes");
        const vr = vaultReader(net, vault);
        const [primary] = await vr.courts(e);
        const cost = await arbitrationCost(net);
        const fee = await this.topUp(rec, deployer, vault, cost * BigInt(primary), `fundFees ${cls} epoch ${e} (file)`);
        this.tx(rec, "fundFees", fee.tx);
        const r = await send(net, deployer, { ...V, functionName: "fileDisputes", args: [e] }, "file", `fileDisputes ${cls} epoch ${e}`);
        this.tx(rec, "file", r.transactionHash);
        await this.syncDisputes(vault, e, rec, didx, r.transactionHash);
        await this.evidenceCatchUp(cfg, vault, e, rec); // right away: jurors may vote early in the evidence period
        return true;
      }
      case "court":
        return this.court(cls, cfg, vault, e, rec, didx, night1);
      case "distribute": {
        for (const r of await distributeAll(net, deployer, vault, e, `${cls} epoch ${e}`)) {
          // count = the vault's Refund events (r.logs also holds the USDC Transfers and Distributed).
          const refunds = parseEventLogs({ abi: vaultAbi, eventName: "Refund", logs: r.logs }).filter((l) => getAddress(l.address) === getAddress(vault));
          rec.refunds.push({ tx: r.transactionHash, count: refunds.length });
          this.tx(rec, "distribute", r.transactionHash);
        }
        if (night1) this.mirrorNight1(cls, (s) => (s.refunds = rec.refunds));
        return true;
      }
      case "release": {
        const r = await releaseEpoch(net, deployer, vault, e, `${cls} epoch ${e}`);
        this.tx(rec, "release", r.transactionHash);
        if (night1) this.mirrorNight1(cls, (s) => (s.steps.release = r.transactionHash));
        return true;
      }
      case "expire": {
        const r = await send(net, deployer, { ...V, functionName: "expire", args: [e] }, "expire", `expire ${cls} epoch ${e}`);
        this.tx(rec, "expire", r.transactionHash);
        return true;
      }
    }
  }

  /** Tops up the fee pool to `need` (capped per epoch and, F2, across all epochs). */
  private async topUp(rec: EpochRec, payer: ReturnType<typeof account>, vault: Address, need: bigint, label: string) {
    const fee = await ensureFeePool(this.net, payer, vault, need, this.budget(rec), label);
    if (fee.topUp) {
      this.spent(rec, fee.topUp);
      this.save();
      this.log(`  fee pool topped up by ${fmtEth(fee.topUp)} (epoch total ${fmtEth(BigInt(rec.topUpWei))}, cap ${fmtEth(this.o.topUpCap)}; all epochs ${fmtEth(BigInt(this.state.spentWei ?? "0"))})`);
    }
    return fee;
  }

  private async disclose(cls: ClassName, cfg: ClassConfig, vault: Address, e: bigint, rec: EpochRec, idx: EpochIndex): Promise<boolean> {
    const vr = vaultReader(this.net, vault);
    const seller = account(cfg.sellerKey);
    const c = await this.consts(vault);
    const slots = await vr.slots(e);
    let did = false;
    for (let slot = 0; slot < slots.length; slot++) {
      const sl = slots[slot];
      if (sl.disclosed || sl.filed) continue;
      const r = idx.bySale.get(sl.saleIndex);
      if (!r) {
        this.log(`  slot ${slot}: sale ${sl.saleIndex} is not in the seller store; cannot disclose (counts as liable)`);
        continue;
      }
      // W2-R4: one slot's failure (pin endpoint, missing bytes, bad receipt) never stops the other slots.
      try {
        await this.discloseSlot(cls, vault, e, rec, idx, slot, sl, r, seller, c.signer);
        did = true;
      } catch (err) {
        const msg = `disclose slot ${slot} (sale ${sl.saleIndex}) failed: ${revertReason(err)}`;
        rec.lastError = `${new Date().toISOString()} ${msg}`;
        this.log(`  ! ${msg}`);
      }
    }
    return did;
  }

  private async discloseSlot(cls: ClassName, vault: Address, e: bigint, rec: EpochRec, idx: EpochIndex, slot: number, sl: SlotView, r: StoreRecord, seller: ReturnType<typeof account>, signer: Address) {
    const bytes = this.store.responseBytes(r); // hash-checked
    let p = rec.pins[sl.saleIndex];
    if (!p || (p.stub && !this.o.stubPins)) {
      const pinned = await pin(new TextDecoder().decode(bytes), `bellwether-${cls}-e${e}-sale-${String(sl.saleIndex).padStart(4, "0")}.json`, { stub: this.o.stubPins, verify: false });
      p = rec.pins[sl.saleIndex] = { cid: pinned.cid, stub: pinned.stub };
      this.save();
    }
    if (!p.stub) {
      const v = await verifyIpfs(`/ipfs/${p.cid}`, bytes, 3);
      if (!v.verified) this.log(`  WARNING: /ipfs/${p.cid} not readable through the gateway yet (${v.verifyNote}); disclosing anyway`);
    }
    // The store's receipt must be the vault signer's signature over (vault, buyer, nonce, responseHash).
    const td = receiptTypedData({ chainId: this.net.chainId, vault, buyer: r.from, nonce: r.nonce, responseHash: r.responseHash });
    const who = await recoverTypedDataAddress({ ...td, signature: r.receiptSig });
    if (who.toLowerCase() !== signer.toLowerCase()) throw new Error(`store receipt for sale ${sl.saleIndex} recovers to ${who}, not signer ${signer}`);
    const tx = await send(
      this.net,
      seller,
      { address: vault, abi: vaultAbi, functionName: "disclose", args: [e, BigInt(slot), r.responseHash, p.cid, r.receiptSig, proofFor(idx, r)] },
      "disclose",
      `disclose ${cls} epoch ${e} slot ${slot} (sale ${sl.saleIndex}, /ipfs/${p.cid}${p.stub ? " stub" : ""})`,
    );
    this.tx(rec, `disclose slot ${slot}`, tx.transactionHash);
  }

  /** Records newly filed slots (fileDisputes or replaceRefused) of a keeper epoch. No planted label is written
   *  here: the keeper state is committed, and the label of a case in court must not be (N2-M5). */
  private async syncDisputes(vault: Address, e: bigint, rec: EpochRec, idx: EpochIndex, fileTx: Hex | ((slot: number) => Hex)) {
    const vr = vaultReader(this.net, vault);
    const [slots, [primary], sales] = await Promise.all([vr.slots(e), vr.courts(e), vr.sales(e)]);
    const add = unrecordedDisputes(slots, primary, sales, rec.disputes, typeof fileTx === "function" ? fileTx : () => fileTx, (_b, _n, i) => idx.bySale.get(i)?.questionId);
    for (const x of add) {
      rec.disputes.push(x);
      this.log(`  dispute ${x.disputeId}: slot ${x.slot}, sale ${x.saleIndex}, ${this.net.courtUi(x.disputeId)}`);
    }
    this.save();
  }

  /** N2-M2: records filed slots the keeper missed, finding each one's filing tx in the vault's DisputeFiled logs. */
  private async recoverDisputes(vault: Address, e: bigint, rec: EpochRec) {
    const vr = vaultReader(this.net, vault);
    if (!needsDisputeSync(await vr.slots(e), rec.disputes)) return;
    const txs = await this.disputeFiledTxs(vault, e, rec);
    const sales = await vr.sales(e);
    const idx = indexEpoch(this.records, vault, e, sales);
    this.log(`  ${rec.cls} epoch ${e}: the vault has filed slot(s) the keeper did not record; recovering them from DisputeFiled logs`);
    await this.syncDisputes(vault, e, rec, idx, (slot) => {
      const tx = txs.get(slot);
      if (!tx) throw new Error(`no DisputeFiled log found for ${rec.cls} epoch ${e} slot ${slot}`);
      return tx;
    });
  }

  /** slot -> tx of the vault's DisputeFiled(epoch e) logs, read in chunks from the epoch's drawSample tx (or the
   *  vault deploy block): a dispute cannot be filed before its sample is drawn. */
  private async disputeFiledTxs(vault: Address, e: bigint, rec: EpochRec): Promise<Map<number, Hex>> {
    const { pub } = clients(this.net);
    const sampleTx = rec.txs.find((t) => t.step === "sample")?.tx;
    const deployBlock = BigInt(this.d.vaults[rec.cls]?.block ?? "0");
    let from = deployBlock;
    if (sampleTx) {
      try {
        from = (await pub.getTransactionReceipt({ hash: sampleTx })).blockNumber;
      } catch {
        /* fall back to the deploy block */
      }
    }
    const latest = await pub.getBlockNumber();
    const out = new Map<number, Hex>();
    for (let b = from; b <= latest; b += 100_000n) {
      const to = b + 99_999n > latest ? latest : b + 99_999n;
      const logs = await pub.getContractEvents({ address: vault, abi: vaultAbi, eventName: "DisputeFiled", args: { epoch: e }, fromBlock: b, toBlock: to });
      for (const l of logs as unknown as { args: { slot: bigint }; transactionHash: Hex }[]) out.set(Number(l.args.slot), l.transactionHash);
    }
    return out;
  }

  /** The planted label of a keeper dispute, from the seller store (gitignored), never from committed state. */
  labelOf(vault: Address, d: { buyer: Address; nonce: Hex; mode?: string }): string | undefined {
    const r = this.records.find((x) => x.vault.toLowerCase() === vault.toLowerCase() && x.from.toLowerCase() === d.buyer.toLowerCase() && x.nonce.toLowerCase() === d.nonce.toLowerCase());
    return r?.mode ?? d.mode;
  }

  /** How a keeper dispute's sale cheats (misattribution | falseClaim), from the seller store; undefined unless the
   *  store says it is a cheat. A cheat record without a kind predates class D: a misattribution. */
  kindOf(vault: Address, d: { buyer: Address; nonce: Hex }): string | undefined {
    const r = this.records.find((x) => x.vault.toLowerCase() === vault.toLowerCase() && x.from.toLowerCase() === d.buyer.toLowerCase() && x.nonce.toLowerCase() === d.nonce.toLowerCase());
    return r?.mode === "cheat" ? (r.cheatKind ?? "misattribution") : undefined;
  }

  /** The one "Case file" evidence item per keeper-filed dispute, from the seller store (idempotent). */
  private async evidenceCatchUp(cfg: ClassConfig, vault: Address, e: bigint, rec: EpochRec) {
    if (!rec.disputes.some((x) => !x.evidenceTx && !x.evidenceNote)) return;
    const vr = vaultReader(this.net, vault);
    const slots = await vr.slots(e);
    const c = await this.consts(vault);
    for (const dsp of rec.disputes) {
      if (dsp.evidenceTx || dsp.evidenceNote) continue;
      const sl = slots[dsp.slot];
      const r = this.records.find(
        (x) => x.vault.toLowerCase() === vault.toLowerCase() && x.from.toLowerCase() === dsp.buyer.toLowerCase() && x.nonce.toLowerCase() === dsp.nonce.toLowerCase() && (!sl.disclosed || x.responseHash === sl.responseHash),
      );
      if (!sl.disclosed || !r) {
        dsp.evidenceNote = "not disclosed: no Case file (the policy counts it as not as promised)";
        continue;
      }
      if (r.responseHash !== sl.responseHash) throw new Error(`slot ${dsp.slot}: disclosed hash ${sl.responseHash} != store ${r.responseHash}`);
      const stub = rec.pins[dsp.saleIndex]?.cid === sl.responseCid ? rec.pins[dsp.saleIndex].stub : false;
      const src = caseFileSource(this.store, this.pool, r, { cid: sl.responseCid, stub });
      const { name, json } = await buildCaseFile(this.net, { vault, sellerName: c.sellerName, epoch: e, saleIndex: dsp.saleIndex, src });
      // W2-R6: submitCaseFile first looks for a Case file already on chain since the filing tx (crash after mining).
      dsp.evidenceTx = await submitCaseFile(this.net, dsp.disputeId, json, `submitEvidence ${cfg.name} #${dsp.disputeId}`, { fileTx: dsp.fileTx });
      dsp.evidenceName = name;
      this.tx(rec, `evidence #${dsp.disputeId}`, dsp.evidenceTx);
    }
    this.save();
  }

  /** Night-1 class state: the ops file itself on its own network, else the keeper's copy. */
  private night1State(cls: ClassName, rec: EpochRec): { s: ClassState; persist: (s: ClassState) => void } {
    if (this.writesOpsState) {
      const s = this.night1(cls)!;
      return {
        s,
        persist: (x) => {
          writeJson(statePath(this.net, cls), x);
          this.opsStateDirty = true;
        },
      };
    }
    rec.night1State ??= this.night1(cls)!;
    return {
      s: rec.night1State,
      persist: (x) => {
        rec.night1State = x;
        this.save();
      },
    };
  }
  /** The night-1 filed disputes as ops recorded them (plus any spare the keeper filed), for the status file. */
  night1Filed(rec: EpochRec) {
    return (rec.night1State ?? this.night1(rec.cls))?.filed ?? [];
  }
  private mirrorNight1(cls: ClassName, f: (s: ClassState) => void) {
    const rec = Object.values(this.state.epochs).find((r) => r.cls === cls && r.origin === "night1");
    if (!rec) return;
    const { s, persist } = this.night1State(cls, rec);
    f(s);
    persist(s);
  }

  /** InCourt: follow every dispute, replace a refused primary with a spare (+ its Case file), finalize. */
  private async court(cls: ClassName, cfg: ClassConfig, vault: Address, e: bigint, rec: EpochRec, idx: EpochIndex, night1: boolean): Promise<boolean> {
    const deployer = account("DEPLOYER_PK");
    let changed = false;
    const n1 = night1 ? this.night1State(cls, rec) : null;
    const list: { disputeId: string; cheat: boolean; set: (r: number) => void }[] = n1
      ? n1.s.filed.map((f) => ({ disputeId: f.disputeId, cheat: f.cheat, set: (r) => (f.ruling = r) }))
      : rec.disputes.map((x) => ({ disputeId: x.disputeId, cheat: this.labelOf(vault, x) !== "honest", set: (r) => (x.ruling = r) }));
    for (const x of list) {
      const refuseNow = this.o.refuse.has(x.disputeId) && !rec.refused.includes(x.disputeId);
      const simulate = this.o.simulateRulings ? { ruling: refuseNow ? 0n : x.cheat ? 1n : 2n } : undefined;
      const r = await followDispute(this.net, deployer, vault, BigInt(x.disputeId), simulate);
      if (r.vaultRuled) x.set(r.vaultRuling);
      if (r.action?.tx) {
        changed = true;
        this.tx(rec, `${r.action.name} #${x.disputeId}`, r.action.tx);
        if (r.action.name === "simulated" && r.vaultRuling === 0) rec.refused.push(x.disputeId);
      }
      if (r.action?.note) this.log(`  #${x.disputeId}: ${r.action.name} ${r.action.note}`);
      // Audit round 2: appeal-override defence (ops/lib/appeal.ts), or an override alert.
      if (r.appeal) {
        this.log(`  #${x.disputeId}: ${r.appeal.tx ? "APPEAL DEFENCE" : "APPEAL"} ${r.appeal.note}`);
        if (r.appeal.tx) {
          changed = true;
          this.tx(rec, `fundAppeal #${x.disputeId}`, r.appeal.tx);
        }
        if (r.appeal.contaminated || r.appeal.tx) {
          const note = `${new Date().toISOString()} #${x.disputeId} ${r.appeal.note}${r.appeal.tx ? ` (tx ${r.appeal.tx})` : ""}`;
          rec.appealAlerts = [...(rec.appealAlerts ?? []), note];
        }
      }
    }
    if (n1) n1.persist(n1.s);
    if (!night1 && redactUnruled(rec.disputes)) this.log(`  removed planted labels of unruled disputes from the keeper state (N2-M5)`);
    this.save();
    // W2-R4: spares not disclosed before filing can still be disclosed while InCourt (best effort, per slot).
    if (!night1 && idx.root !== null) {
      const ep = await vaultReader(this.net, vault).epoch(e);
      if (idx.root.toLowerCase() === ep.responseRoot.toLowerCase()) changed = (await this.disclose(cls, cfg, vault, e, rec, idx)) || changed;
    }
    // F2: no top-up below the deployer balance floor or past the global budget.
    let cap = this.budget(rec);
    try {
      await this.deployerFloor("a spare top-up");
    } catch (err) {
      this.log(`  ${(err as Error).message}`);
      cap = 0n;
    }
    const p = await progressCourt(this.net, deployer, vault, e, cap, `${cls} epoch ${e}`);
    if (p.kind === "replaced") {
      if (p.topUp) this.spent(rec, p.topUp);
      this.tx(rec, "fundFees (spare)", p.topUpTx);
      this.tx(rec, `replaceRefused slot ${p.slot}`, p.receipt.transactionHash);
      this.log(`  slot ${p.slot}: ruling 0 -> spare slot ${p.spare}${p.topUp ? `, fee pool topped up ${fmtEth(p.topUp)}` : ""}`);
      if (n1) {
        const ctx = this.ctx(cfg);
        await syncFiled(this.net, n1.s, ctx, p.receipt.transactionHash, n1.persist);
        for (const f of n1.s.filed) await submitEvidence(this.net, n1.s, f, ctx, n1.persist);
      } else {
        await this.syncDisputes(vault, e, rec, idx, p.receipt.transactionHash);
        await this.evidenceCatchUp(cfg, vault, e, rec);
      }
      return true;
    }
    if (p.kind === "ready") {
      const r = await finalizeEpoch(this.net, deployer, vault, e, `${cls} epoch ${e}`);
      this.tx(rec, "finalize", r.transactionHash);
      return true;
    }
    rec.next = `court: waiting on primary slot(s) ${p.unruledPrimaries.join(", ")}`;
    return changed;
  }

  /** Pushes that failed in distribute are credited to owed[buyer]: retry claimOwed for keys the keeper holds. */
  private async owed(vault: Address, e: bigint, rec: EpochRec) {
    const vr = vaultReader(this.net, vault);
    const ep = await vr.epoch(e);
    if (ep.status !== 5 || (await vr.read<bigint>("totalOwed")) === 0n) {
      rec.owed = undefined;
      return;
    }
    const watchdog = account("WATCHDOG_PK");
    const buyers = [...new Set((await vr.sales(e)).map((s) => s.buyer))];
    const out: NonNullable<EpochRec["owed"]> = [];
    for (const b of buyers) {
      const amt = await vr.read<bigint>("owed", [b]);
      if (amt === 0n) continue;
      if (b.toLowerCase() === watchdog.address.toLowerCase()) {
        try {
          const r = await send(this.net, watchdog, { address: vault, abi: vaultAbi, functionName: "claimOwed" }, "payout", `claimOwed watchdog`);
          this.tx(rec, "claimOwed", r.transactionHash);
          continue;
        } catch (err) {
          out.push({ buyer: b, amount: amt.toString(), note: `claimOwed failed: ${revertReason(err)} (retried next tick)` });
          continue;
        }
      }
      out.push({ buyer: b, amount: amt.toString(), note: "push failed; the buyer can call claimOwed()" });
    }
    rec.owed = out.length ? out : undefined;
  }
}

export const isZero = (a: string) => a.toLowerCase() === ZERO_ADDRESS;
