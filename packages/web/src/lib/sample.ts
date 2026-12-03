// Pure mapping from the vault's sample slots (slotsOf + courts + per-dispute rulings) to what the epoch view
// draws: which sale each slot is, its dispute, its ruling, and the refused -> spare replacement chain.

export type RawSlot = {
  saleIndex: number;
  disclosed: boolean;
  filed: boolean;
  /** Spare slot index + 1 that replaced this slot after a ruling 0 (0 = none). */
  replacedByPlus1: number;
  disputeId: bigint;
  responseHash: `0x${string}`;
  responseCid: string;
};

export type RawCourt = { primary: number; m: number; nextSpare: number };
export type DisputeRuling = { ruled: boolean; ruling: number };

export type SlotState = "unused-spare" | "not-filed" | "in-court" | "liable" | "as-promised" | "refused";

export type SampledSale = {
  slot: number;
  saleIndex: number;
  primary: boolean;
  disputeId: string | null;
  state: SlotState;
  ruling: number | null;
  disclosed: boolean;
  responseCid: string | null;
  responseHash: `0x${string}` | null;
  /** Spare slot that replaced this one after the court refused (ruling 0). */
  replacedBySlot: number | null;
  /** The slot this spare replaced. */
  replacesSlot: number | null;
  /** The primary slot whose chain this slot ends (counts toward liable/decided once ruled 1 or 2). */
  counts: boolean;
};

const ZERO_HASH = /^0x0{64}$/;

export function mapSlots(slots: RawSlot[], court: RawCourt, rulings: Map<string, DisputeRuling>): SampledSale[] {
  const out: SampledSale[] = slots.map((s, i) => {
    const primary = i < court.primary;
    const disputeId = s.filed ? s.disputeId.toString() : null;
    const r = disputeId ? rulings.get(disputeId) : undefined;
    let state: SlotState;
    if (!s.filed) state = primary ? "not-filed" : "unused-spare";
    else if (!r || !r.ruled) state = "in-court";
    else state = r.ruling === 1 ? "liable" : r.ruling === 2 ? "as-promised" : "refused";
    return {
      slot: i,
      saleIndex: s.saleIndex,
      primary,
      disputeId,
      state,
      ruling: r?.ruled ? r.ruling : null,
      disclosed: s.disclosed,
      responseCid: s.disclosed && s.responseCid ? s.responseCid : null,
      responseHash: s.disclosed && !ZERO_HASH.test(s.responseHash) ? s.responseHash : null,
      replacedBySlot: s.replacedByPlus1 > 0 ? s.replacedByPlus1 - 1 : null,
      replacesSlot: null,
      counts: false,
    };
  });
  for (const s of out) if (s.replacedBySlot !== null && out[s.replacedBySlot]) out[s.replacedBySlot].replacesSlot = s.slot;
  // Follow each primary slot's refusal chain to its last link: that slot's ruling is the one that counts.
  for (const p of out.filter((s) => s.primary)) {
    let cur = p;
    const seen = new Set<number>();
    while (cur.replacedBySlot !== null && out[cur.replacedBySlot] && !seen.has(cur.slot)) {
      seen.add(cur.slot);
      cur = out[cur.replacedBySlot];
    }
    cur.counts = true;
  }
  return out;
}

/** Live tally of the counting slots: ruled liable / as promised / still open. Equals the vault's liable/decided
 *  once finalized (except the all-refused fail-safe, where the vault sets 1/1). */
export function tally(sample: SampledSale[]): { liable: number; decided: number; pending: number; refused: number } {
  let liable = 0,
    decided = 0,
    pending = 0,
    refused = 0;
  for (const s of sample) {
    if (s.state === "refused") refused++;
    if (!s.counts) continue;
    if (s.state === "liable") (liable++, decided++);
    else if (s.state === "as-promised") decided++;
    else if (s.state === "in-court" || s.state === "not-filed") pending++;
  }
  return { liable, decided, pending, refused };
}

/** Ground truth: does the court's ruling match the planted label? (cheat <-> 1 not as promised, honest <-> 2). */
export function agreesWithLabel(ruling: number | null, label: "honest" | "cheat"): boolean | null {
  if (ruling !== 1 && ruling !== 2) return null;
  return (label === "cheat" && ruling === 1) || (label === "honest" && ruling === 2);
}

export const KLEROS_PERIODS = ["Evidence", "Commit", "Vote", "Appeal", "Execution"] as const;
export const periodName = (p: number) => KLEROS_PERIODS[p] ?? `period ${p}`;

export const RULING_TEXT: Record<number, string> = { 0: "Refused", 1: "Not as promised", 2: "As promised" };
