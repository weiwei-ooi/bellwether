// data/keeper-status.json: one machine-readable summary of every vault and epoch the keeper knows, for the
// dashboard and the README. Built from the chain (truth) plus the keeper's records (links, notes).
import type { Address, Hex, PublicClient } from "viem";
import { CLASSES, type ClassName } from "../../ops/lib/config.js";
import { STATUS, vaultReader, ZERO_ADDRESS, type EpochView } from "../../ops/lib/lifecycle.js";
import type { EpochRec, Keeper } from "./keeper.js";

export type DisputeStatus = {
  disputeId: string;
  slot: number;
  primary: boolean;
  saleIndex: number;
  /** The seller store's own label (honest | cheat); never part of any evidence. Only once the case is ruled. */
  mode?: string;
  /** Cheats only (class D): misattribution (true claim, wrong section) | falseClaim (right section, contradicted
   *  claim). From the seller store; only once the case is ruled, like mode. */
  cheatKind?: string;
  questionId?: string;
  ruling: number | null;
  rulingLabel: string;
  court: string;
  fileTx?: string;
  evidenceTx?: string;
  evidenceName?: string;
  evidenceNote?: string;
};

export type EpochStatus = {
  epoch: string;
  origin: "night1" | "keeper" | "chain";
  status: string;
  sales: number;
  revenueUsdc: string;
  openedAt: string;
  closedAt: string | null;
  holdbackEnd: string | null;
  responseRoot: Hex;
  claimant: Address | null;
  audited: boolean;
  wordSet: boolean;
  sampled: { primary: number[]; spares: number[] } | null;
  disputes: DisputeStatus[];
  harmRate: { liable: number; decided: number; rate: number | null };
  refunds: { paidOutUsdc: string; perSaleUsdc: string | null; txs: { tx: Hex; link: string; count: number }[] };
  released: boolean;
  feeTopUpWei: string;
  owed?: { buyer: Address; amount: string; note: string }[];
  txs: { step: string; tx: Hex; link: string; at: string }[];
  next: string | null;
  lastError: string | null;
  /** Audit round 2: appeal-override alerts and defences (an overridden ruling contaminates the epoch). */
  appealAlerts?: string[];
};

export type VaultStatus = { cls: ClassName; vault: Address; sellerName: string; currentEpoch: string; feePoolWei: string; epochs: EpochStatus[] };
export type KeeperStatus = { schema: "bellwether.keeper-status.v1"; generatedAt: string; network: string; deployments: string; chainId: number; vaults: VaultStatus[] };

export const RULING_LABEL = ["refused to arbitrate", "not as promised (refund)", "as promised"];

export const usdc6 = (u: bigint) => `${u / 1_000_000n}.${(u % 1_000_000n).toString().padStart(6, "0")}`;
const iso = (t: bigint) => (t === 0n ? null : new Date(Number(t) * 1000).toISOString());

export function harm(ep: Pick<EpochView, "liable" | "decided">) {
  return { liable: ep.liable, decided: ep.decided, rate: ep.decided ? ep.liable / ep.decided : null };
}

/**
 * N2-M5: keeper-status.json is committed, so the planted label (mode) and, for class D, the cheat kind are published
 * only once the case is ruled. Before that neither key is present at all (not even undefined-valued), and the label
 * source is not even read. Night-1 cases are all misattributions and never carry a kind.
 */
export function plantedLabel(ruling: number | null, label: () => { mode?: string; cheatKind?: string }): { mode?: string; cheatKind?: string } {
  if (ruling === null) return {};
  const l = label();
  const out: { mode?: string; cheatKind?: string } = {};
  if (l.mode !== undefined) out.mode = l.mode;
  if (l.mode === "cheat" && l.cheatKind !== undefined) out.cheatKind = l.cheatKind;
  return out;
}

export async function buildStatus(k: Keeper, _pub: PublicClient | unknown): Promise<KeeperStatus> {
  const net = k.net;
  const out: KeeperStatus = {
    schema: "bellwether.keeper-status.v1",
    generatedAt: new Date().toISOString(),
    network: net.name,
    deployments: k.o.deployments,
    chainId: net.chainId,
    vaults: [],
  };
  for (const cls of CLASSES) {
    if (k.o.only && !k.o.only.includes(cls)) continue;
    const v = k.d.vaults[cls];
    if (!v) continue;
    try {
      const vr = vaultReader(net, v.address);
      const [cur, pool, sellerName] = await Promise.all([vr.currentEpoch(), vr.feePool(), vr.read<string>("sellerName")]);
      const vs: VaultStatus = { cls, vault: v.address, sellerName, currentEpoch: cur.toString(), feePoolWei: pool.toString(), epochs: [] };
      for (let e = 0n; e <= cur; e++) {
        const rec = k.state.epochs[`${cls}:${e}`];
        const ep = await vr.epoch(e);
        const sales = Number(await vr.salesCount(e));
        if (!rec && sales === 0) continue;
        vs.epochs.push(await epochStatus(k, vr, e, ep, sales, rec));
      }
      out.vaults.push(vs);
    } catch (err) {
      out.vaults.push({ cls, vault: v.address, sellerName: v.config.sellerName, currentEpoch: "?", feePoolWei: "?", epochs: [] });
      console.log(`  status ${cls}: ${(err as Error).message}`);
    }
  }
  return out;
}

async function epochStatus(k: Keeper, vr: ReturnType<typeof vaultReader>, e: bigint, ep: EpochView, sales: number, rec: EpochRec | undefined): Promise<EpochStatus> {
  const net = k.net;
  let sampled: EpochStatus["sampled"] = null;
  if (ep.sampledAt > 0n) {
    const [slots, [primary]] = await Promise.all([vr.slots(e), vr.courts(e)]);
    const idx = slots.map((s) => s.saleIndex);
    sampled = { primary: idx.slice(0, primary), spares: idx.slice(primary) };
  }
  const disputes: DisputeStatus[] = [];
  const src =
    rec?.origin === "night1"
      ? k.night1Filed(rec).map((f) => ({ ...f, mode: f.cheat ? "cheat" : "honest", evidenceNote: undefined as string | undefined }))
      : (rec?.disputes ?? []);
  for (const f of src as Array<{ disputeId: string; slot: number; primary: boolean; saleIndex: number; mode?: string; questionId?: string; fileTx?: string; evidenceTx?: string; evidenceName?: string; evidenceNote?: string }>) {
    const d = await vr.dispute(BigInt(f.disputeId));
    const ruling = d[3] ? d[4] : null;
    disputes.push({
      disputeId: f.disputeId,
      slot: f.slot,
      primary: f.primary,
      saleIndex: f.saleIndex,
      ...plantedLabel(ruling, () =>
        rec?.origin === "night1"
          ? { mode: f.mode }
          : { mode: k.labelOf(rec!.vault, f as unknown as { buyer: Address; nonce: Hex; mode?: string }) ?? f.mode, cheatKind: k.kindOf(rec!.vault, f as unknown as { buyer: Address; nonce: Hex }) },
      ),
      questionId: f.questionId,
      ruling,
      rulingLabel: ruling === null ? "pending" : RULING_LABEL[ruling],
      court: net.courtUi(f.disputeId),
      fileTx: f.fileTx ? net.explorerTx(f.fileTx as Hex) : undefined,
      evidenceTx: f.evidenceTx ? net.explorerTx(f.evidenceTx as Hex) : undefined,
      evidenceName: f.evidenceName,
      evidenceNote: f.evidenceNote,
    });
  }
  const per = ep.decided ? (20_000n * BigInt(ep.liable)) / BigInt(ep.decided) : null;
  return {
    epoch: e.toString(),
    origin: rec?.origin ?? "chain",
    status: STATUS[ep.status] ?? String(ep.status),
    sales,
    revenueUsdc: usdc6(ep.revenue),
    openedAt: iso(ep.openedAt)!,
    closedAt: iso(ep.closedAt),
    holdbackEnd: iso(ep.holdbackEnd),
    responseRoot: ep.responseRoot,
    claimant: ep.claimant === ZERO_ADDRESS ? null : ep.claimant,
    audited: ep.audited,
    wordSet: ep.wordSet,
    sampled,
    disputes,
    harmRate: harm(ep),
    refunds: {
      paidOutUsdc: usdc6(ep.paidOut),
      perSaleUsdc: per === null || ep.status < 4 ? null : usdc6(per),
      txs: (rec?.refunds ?? []).map((r) => ({ tx: r.tx, link: net.explorerTx(r.tx), count: r.count })),
    },
    released: ep.released,
    feeTopUpWei: rec?.topUpWei ?? "0",
    owed: rec?.owed,
    txs: rec?.txs ?? [],
    next: rec?.next ?? null,
    lastError: rec?.lastError ?? null,
    ...(rec?.appealAlerts?.length ? { appealAlerts: rec.appealAlerts } : {}),
  };
}
