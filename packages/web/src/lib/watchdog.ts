// The watchdog agent on the dashboard: which epoch the home hero features, and the "why the watchdog complained"
// strip on that epoch's page. The watchdog's verdicts are its published note (src/generated/watchdog.json); every
// sale number, sample slot and ruling next to them is read live from the chain. Pure (tested in test/friday.test.ts).
import type { SaleRow } from "./chain";
import type { SampledSale } from "./sample";
import type { WatchdogData, WatchdogNote, WatchdogPurchase } from "./config";

type Featurable = { vault: string; n: number; claimant: string | null; refunded: boolean; closedAt: number; sales: number; smoke: boolean };

/** The watchdog agent's published note for an epoch, if the watchdog agent itself opened that epoch's claim: a note
 *  for this vault and epoch exists (packages/watchdog/data/notes, copied at build time) and the on-chain claimant is
 *  the wallet that signed it. The claimant address alone is not enough: vault A epoch 0 was claimed from the same
 *  wallet by the night-1 ops scripts, and has no note. */
export function watchdogClaimNote(vault: string, epoch: number, claimant: string | null | undefined, data: WatchdogData | null | undefined): WatchdogNote | null {
  if (!claimant || !data) return null;
  const v = vault.toLowerCase();
  const c = claimant.toLowerCase();
  return data.notes.find((n) => n.vault.toLowerCase() === v && n.epoch === epoch && n.watchdog.toLowerCase() === c) ?? null;
}

/** Our answer key checked by hand against the watchdog agent's own verdicts, for epochs whose claim it opened. From the
 *  seller's log (packages/seller/data/seller-arbitrumSepolia.jsonl, git-ignored, so not published; README class C): in
 *  vault A epoch 1 the 4 purchases it called unsupported (sales 61, 62, 63, 65) were exactly the 4 set to cheat, and the
 *  one it called supported (sale 64) was honest; in vault A epoch 3 the 2 it called unsupported (sales 62, 64) were set to
 *  cheat and the 3 it called supported (sales 61, 63, 65) were honest. Key `${vault lowercase}:${epoch}`. Add an epoch only after checking
 *  every verdict against the log, and only once it is ruled (the site shows labels only after rulings). */
export const WATCHDOG_KEY_CHECK: Record<string, { purchases: number; flagged: number }> = {
  "0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:1": { purchases: 5, flagged: 4 },
  "0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:3": { purchases: 5, flagged: 2 },
};

/** True when our answer key agrees with every verdict in this note, and the note still has the counts we checked
 *  (a changed note never inherits the check). */
export function watchdogKeyAgrees(note: Pick<WatchdogNote, "vault" | "epoch" | "purchases"> | null | undefined): boolean {
  if (!note) return false;
  const k = WATCHDOG_KEY_CHECK[`${note.vault.toLowerCase()}:${note.epoch}`];
  return !!k && k.purchases === note.purchases.length && k.flagged === note.purchases.filter((p) => p.verdict === "unsupported").length;
}

/** The home hero's answer-key aside on the watchdog's verdicts, or "" when the key does not cover this note. Scoped to
 *  the watchdog's own purchases ("among its 5 purchases"): unscoped, "exactly the ones we had set to cheat" read as
 *  every cheat in the epoch, next to a line saying 31 of 65 sales were set to cheat (r6 #2). Same claim as the epoch
 *  page's WatchdogStrip. Starts with a space and has no trailing comma. */
export function watchdogKeyAside(note: Pick<WatchdogNote, "vault" | "epoch" | "purchases"> | null | undefined): string {
  if (!note || !watchdogKeyAgrees(note)) return "";
  const n = note.purchases.length;
  const flagged = note.purchases.filter((p) => p.verdict === "unsupported").length;
  const passed = n - flagged;
  const rest = passed > 0 ? `, and the ${passed === 1 ? "one" : passed} it passed ${passed === 1 ? "was" : "were"} honest` : "";
  return ` (our answer key confirms ${flagged === 1 ? "this one was the one" : `these ${flagged} were exactly the ones`} we had set to cheat among its ${n} purchases${rest})`;
}

/** The epoch the home hero shows.
 *  1. A pinned epoch (FEATURED_EPOCH at build time), if it is among the candidates.
 *  2. Else the latest refunded epoch whose claim the watchdog agent opened: one with a published watchdog note whose
 *     signer is the epoch's claimant (watchdogClaimNote), not merely one claimed from the watchdog's address.
 *  3. Else the refunded epoch with the most sales, the smoke test only if nothing else qualifies. */
export function pickFeatured<T extends Featurable>(items: T[], watchdog: WatchdogData | null | undefined, pinned?: { vault: string; epoch: number } | null): T | null {
  const refunded = items.filter((x) => x.refunded);
  if (pinned) {
    const hit = items.find((x) => x.vault.toLowerCase() === pinned.vault.toLowerCase() && x.n === pinned.epoch);
    if (hit) return hit;
  }
  const byAgent = refunded.filter((x) => watchdogClaimNote(x.vault, x.n, x.claimant, watchdog)).sort((a, b) => b.closedAt - a.closedAt);
  if (byAgent.length) return byAgent[0];
  const bySales = [...refunded].sort((a, b) => b.sales - a.sales);
  return bySales.find((x) => !x.smoke) ?? bySales[0] ?? null;
}

export type StripRow = {
  purchase: WatchdogPurchase;
  /** 0-based vault sale index, from the live Sale events (matched by the x402 nonce); null if not found. */
  saleIndex: number | null;
  /** The sample slot, if the court's sample drew this sale. */
  slot: SampledSale | null;
};

export type Strip = {
  rows: StripRow[];
  flagged: number;
  /** Of the court's counting sample: ruled not as promised, and ruled at all (1 or 2). */
  courtLiable: number;
  courtDecided: number;
  /** Watchdog purchases that the sample drew. */
  sampledPurchases: number;
};

/** Join the note to the live epoch: each purchase to its sale (by nonce, and only a sale bought by the watchdog), and
 *  that sale to its sample slot. Null if the note is for another buyer than the epoch's claimant. */
export function watchdogStrip(note: WatchdogNote, claimant: string | null, sales: Pick<SaleRow, "index" | "buyer" | "nonce">[], sample: SampledSale[]): Strip | null {
  if (!claimant || claimant.toLowerCase() !== note.watchdog.toLowerCase()) return null;
  const w = note.watchdog.toLowerCase();
  const byNonce = new Map(sales.filter((s) => s.buyer.toLowerCase() === w).map((s) => [s.nonce.toLowerCase(), s.index]));
  const rows = note.purchases.map((p) => {
    const saleIndex = byNonce.get(p.nonce.toLowerCase()) ?? null;
    // The counting slot if any; else a slot of that sale whose case was refused (ruling 0) and replaced by a spare,
    // so a refused case still shows instead of "not in the sample".
    const slot = saleIndex === null ? null : (sample.find((s) => s.counts && s.saleIndex === saleIndex) ?? sample.find((s) => s.saleIndex === saleIndex && s.disputeId) ?? null);
    return { purchase: p, saleIndex, slot };
  });
  const counting = sample.filter((s) => s.counts);
  return {
    rows,
    flagged: note.purchases.filter((p) => p.verdict === "unsupported").length,
    courtLiable: counting.filter((s) => s.ruling === 1).length,
    courtDecided: counting.filter((s) => s.ruling === 1 || s.ruling === 2).length,
    sampledPurchases: rows.filter((r) => r.slot?.counts).length,
  };
}

/** Watchdog purchases the sample drew only as a backup (an unused spare, never sent to court). Their row has no slot
 *  (slot keeps meaning "counting or filed"), but they were drawn, so the page must not call them "not in the sample". */
export function unusedSpareRows(rows: StripRow[], sample: Pick<SampledSale, "saleIndex" | "state">[]): StripRow[] {
  return rows.filter((r) => !r.slot && r.saleIndex !== null && sample.some((s) => s.saleIndex === r.saleIndex && s.state === "unused-spare"));
}

/** 'ERC-20: Token Standard, section "transfer"' -> 'ERC-20, section "transfer"' (shorter, same facts). */
export function shortCitation(title: string | null): string | null {
  if (!title) return null;
  const m = /^((?:ERC|EIP)-\d+)[^,]*,\s*(section\s+"[^"]+")/.exec(title);
  return m ? `${m[1]}, ${m[2]}` : title;
}
