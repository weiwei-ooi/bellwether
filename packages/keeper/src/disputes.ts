// Pure helpers for the keeper's record of filed disputes (night-2 review N2-M2) and for keeping planted labels out
// of committed files while their cases are in court (N2-M5).
import type { Address, Hex } from "viem";

export type FiledSlot = { saleIndex: number; filed: boolean; disputeId: bigint };
export type KnownDispute = { slot: number };
export type NewDispute = { slot: number; primary: boolean; saleIndex: number; disputeId: string; fileTx: Hex; buyer: Address; nonce: Hex; questionId?: string };

/**
 * Filed slots of an epoch that the keeper has not recorded yet. The vault (slotsOf) is the source of truth: a
 * failure between fileDisputes (or replaceRefused) being mined and the keeper saving its record must not leave
 * those disputes unfollowed, with no Case file, until COURT_TIMEOUT. `fileTxOf(slot)` gives the tx that filed it.
 */
export function unrecordedDisputes(
  slots: readonly FiledSlot[],
  primary: number,
  sales: readonly { buyer: Address; nonce: Hex }[],
  known: readonly KnownDispute[],
  fileTxOf: (slot: number) => Hex,
  questionOf: (buyer: Address, nonce: Hex, saleIndex: number) => string | undefined = () => undefined,
): NewDispute[] {
  const out: NewDispute[] = [];
  slots.forEach((sl, slot) => {
    if (!sl.filed || known.some((x) => x.slot === slot)) return;
    const sale = sales[sl.saleIndex];
    if (!sale) throw new Error(`slot ${slot}: sale ${sl.saleIndex} is not in salesPage`);
    out.push({ slot, primary: slot < primary, saleIndex: sl.saleIndex, disputeId: sl.disputeId.toString(), fileTx: fileTxOf(slot), buyer: sale.buyer, nonce: sale.nonce, questionId: questionOf(sale.buyer, sale.nonce, sl.saleIndex) });
  });
  return out;
}

/** True when the vault has filed slots the keeper's record lacks. */
export const needsDisputeSync = (slots: readonly FiledSlot[], known: readonly KnownDispute[]) => slots.some((sl, slot) => sl.filed && !known.some((x) => x.slot === slot));

// ---------------------------------------------------------------- labels

const isRuled = (o: Record<string, unknown>) =>
  (typeof o.ruling === "number" && Number.isInteger(o.ruling)) || (typeof o.ruling === "string" && /^\d+$/.test(o.ruling)) || (typeof o.rulingLabel === "string" && o.rulingLabel !== "pending");

/** Dispute ids that carry a ruling somewhere in `v` (the keeper status reads rulings from the chain). */
export function ruledIds(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => ruledIds(x, out));
  else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.disputeId !== undefined && isRuled(o)) out.add(String(o.disputeId));
    for (const x of Object.values(o)) ruledIds(x, out);
  }
  return out;
}

/** The fields that reveal how a case should be ruled: the honest/cheat label (`mode`, ops `cheat`) and the class D
 *  cheat kind (`cheatKind`: misattribution | falseClaim). None may sit in a committed file before the ruling. */
export const LABEL_FIELDS = ["mode", "cheat", "cheatKind"] as const;

/**
 * Every planted label (`mode`, `cheat` or `cheatKind`) on a dispute entry that has no ruling, anywhere in a JSON value (keeper
 * state and status, ops class state). A dispute counts as ruled if any entry for it, in any of the files checked,
 * has a ruling (`ruled`). These files are committed to a public repo, so a label there tells anyone reading git how
 * a case still in court should be ruled.
 */
export function unruledLabels(v: unknown, ruled: Set<string> = ruledIds(v), path = "$"): string[] {
  const out: string[] = [];
  if (Array.isArray(v)) v.forEach((x, i) => out.push(...unruledLabels(x, ruled, `${path}[${i}]`)));
  else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.disputeId !== undefined && LABEL_FIELDS.some((f) => o[f] !== undefined) && !isRuled(o) && !ruled.has(String(o.disputeId))) out.push(`${path} (dispute ${String(o.disputeId)})`);
    for (const [k, x] of Object.entries(o)) out.push(...unruledLabels(x, ruled, `${path}.${k}`));
  }
  return out;
}

/** Drops `mode` and `cheatKind` from every dispute entry without a ruling (in place). Returns how many entries
 *  had a label dropped. */
export function redactUnruled(disputes: { mode?: string; cheatKind?: string; ruling?: number }[]): number {
  let n = 0;
  for (const d of disputes)
    if ((d.mode !== undefined || d.cheatKind !== undefined) && d.ruling === undefined) {
      delete d.mode;
      delete d.cheatKind;
      n++;
    }
  return n;
}
