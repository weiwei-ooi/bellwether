// The planted honest/cheat labels (public/ground-truth.json), shown next to rulings ONLY for ruled epochs. The
// generator checks the epoch is ruled on chain before publishing; the page checks again with the live status
// and the live dispute ids, so a stale or wrong file can never put a label next to a case still in court.
// Class D cheats also carry their kind (wrong citation vs false statement), which passes exactly the same checks.
import { cached } from "./cache";
import { withBase } from "./config";
import { isRuled, type StatusName } from "./chain";
import type { SampledSale } from "./sample";

export type Label = "honest" | "cheat";
/** misattribution: a true statement citing the wrong section; falseClaim: the right section cited for a statement it contradicts. */
export type CheatKind = "misattribution" | "falseClaim";
export type GroundTruth = { labels: Map<string, Label>; kinds: Map<string, CheatKind> };
type File = { epochs: { vault: string; epoch: number; cases: { disputeId: string; slot: number; saleIndex: number; label: string; kind?: string }[] }[] };

export const emptyTruth = (): GroundTruth => ({ labels: new Map(), kinds: new Map() });

/** True when any vote read for these disputes was cast by an account other than `juror` (the one testnet AI juror),
 *  so the page must not say that one AI juror account held all the seats. Votes not loaded yet count as none. */
export function otherJurorVoted(disputeIds: string[], votes: ReadonlyMap<string, readonly { juror: string }[]> | null | undefined, juror: string): boolean {
  const j = juror.toLowerCase();
  return disputeIds.some((id) => (votes?.get(id) ?? []).some((v) => v.juror.toLowerCase() !== j));
}

async function load(): Promise<File> {
  return cached("ground-truth", { ttlMs: 60_000, persist: false }, async () => {
    const r = await fetch(withBase("/ground-truth.json"), { cache: "no-store" });
    if (!r.ok) return { epochs: [] };
    const j = (await r.json()) as File;
    return Array.isArray(j?.epochs) ? j : { epochs: [] };
  });
}

/** disputeId -> label (and cheat kind), for this epoch, only if it is ruled now and each label matches the live
 *  slot and the dispute is ruled. Pure given the file (tested in test/ground-truth.test.ts). */
export function truthFrom(f: File, vault: string, epoch: number, status: StatusName, sample: SampledSale[]): GroundTruth {
  const out = emptyTruth();
  if (!isRuled(status)) return out;
  const e = f.epochs.find((x) => x.vault.toLowerCase() === vault.toLowerCase() && x.epoch === epoch);
  if (!e) return out;
  for (const c of e.cases) {
    const s = sample.find((x) => x.disputeId === c.disputeId);
    if (!s || s.slot !== c.slot || s.saleIndex !== c.saleIndex || (s.ruling !== 1 && s.ruling !== 2)) continue;
    if (c.label !== "honest" && c.label !== "cheat") continue;
    out.labels.set(c.disputeId, c.label);
    if (c.label === "cheat" && (c.kind === "misattribution" || c.kind === "falseClaim")) out.kinds.set(c.disputeId, c.kind);
  }
  return out;
}

export async function groundTruthFor(vault: string, epoch: number, status: StatusName, sample: SampledSale[]): Promise<GroundTruth> {
  if (!isRuled(status)) return emptyTruth();
  try {
    return truthFrom(await load(), vault, epoch, status, sample);
  } catch {
    return emptyTruth();
  }
}

/** "honest", "cheat", "cheat (wrong citation)" or "cheat (false statement)". */
export function labelText(label: Label, kind?: CheatKind): string {
  if (label !== "cheat" || !kind) return label;
  return kind === "falseClaim" ? "cheat (false statement)" : "cheat (wrong citation)";
}

/** " In this epoch the sample drew only a wrong citation." (or false statement(s)) when every sampled, ruled cheat
 *  with a known kind is of one kind; "" when there are none or both kinds were drawn. Pure (tested). */
export function oneKindNote(kinds: ReadonlyMap<string, CheatKind>): string {
  const vals = [...kinds.values()];
  if (!vals.length || vals.some((k) => k !== vals[0])) return "";
  const one = vals.length === 1;
  const what = vals[0] === "falseClaim" ? (one ? "a false statement" : "false statements") : one ? "a wrong citation" : "wrong citations";
  return ` In this epoch the sample drew only ${what}.`;
}
