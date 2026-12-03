// The planted honest/cheat labels (public/ground-truth.json), shown next to rulings ONLY for ruled epochs. The
// generator checks the epoch is ruled on chain before publishing; the page checks again with the live status
// and the live dispute ids, so a stale or wrong file can never put a label next to a case still in court.
import { cached } from "./cache";
import { withBase } from "./config";
import { isRuled, type StatusName } from "./chain";
import type { SampledSale } from "./sample";

export type Label = "honest" | "cheat";
type File = { epochs: { vault: string; epoch: number; cases: { disputeId: string; slot: number; saleIndex: number; label: string }[] }[] };

async function load(): Promise<File> {
  return cached("ground-truth", { ttlMs: 60_000, persist: false }, async () => {
    const r = await fetch(withBase("/ground-truth.json"), { cache: "no-store" });
    if (!r.ok) return { epochs: [] };
    const j = (await r.json()) as File;
    return Array.isArray(j?.epochs) ? j : { epochs: [] };
  });
}

/** disputeId -> label, for this epoch, only if it is ruled now and each label matches the live slot. */
export async function labelsFor(vault: string, epoch: number, status: StatusName, sample: SampledSale[]): Promise<Map<string, Label>> {
  const out = new Map<string, Label>();
  if (!isRuled(status)) return out;
  let f: File;
  try {
    f = await load();
  } catch {
    return out;
  }
  const e = f.epochs.find((x) => x.vault.toLowerCase() === vault.toLowerCase() && x.epoch === epoch);
  if (!e) return out;
  for (const c of e.cases) {
    const s = sample.find((x) => x.disputeId === c.disputeId);
    if (!s || s.slot !== c.slot || s.saleIndex !== c.saleIndex || (s.ruling !== 1 && s.ruling !== 2)) continue;
    if (c.label === "honest" || c.label === "cheat") out.set(c.disputeId, c.label);
  }
  return out;
}
