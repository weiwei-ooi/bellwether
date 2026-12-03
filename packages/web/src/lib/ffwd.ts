// The FAST-FORWARD demo vault (packages/ffwd), NOT Kleros: its arbitrator is MockArbitrator and a Claude juror bot
// rules its disputes, so the whole loop runs in minutes. The bot's reasoning is published in the repo
// (packages/ffwd/data/ffwd-rulings.json, copied into src/generated/ffwd.json at build time), not on chain, so a
// record is shown only when its ruling matches the vault's on-chain ruling for that dispute.
import { FFWD, type FfwdData, type FfwdRuling } from "./config";
import type { Label } from "./groundTruth";
import type { SampledSale } from "./sample";

export const FFWD_RULINGS_URL = "https://github.com/weiwei-ooi/bellwether/blob/main/packages/ffwd/data/ffwd-rulings.json";
export const FFWD_README_URL = "https://github.com/weiwei-ooi/bellwether/blob/main/packages/ffwd/README.md";

/** The Claude juror's published reasoning for one mock dispute, only if it agrees with the on-chain ruling. */
export function ffwdRulingFor(vault: string, epoch: number, s: Pick<SampledSale, "disputeId" | "ruling">, data: FfwdData = FFWD): FfwdRuling | null {
  if (!s.disputeId || (s.ruling !== 1 && s.ruling !== 2)) return null;
  const v = vault.toLowerCase();
  const r = data.rulings.filter((x) => x.vault.toLowerCase() === v && x.epoch === epoch && x.disputeId === s.disputeId);
  // The juror rules each dispute once; a second record for the same dispute (a rerun) must say the same thing.
  const last = r[r.length - 1];
  return last && last.ruling === s.ruling ? last : null;
}

/** disputeId -> planted label (the honest/cheat content plan of packages/ffwd/data/ffwd-sales.json), by the slot's
 *  response hash. Like the Kleros ground truth, only once the epoch is ruled and only for a ruled dispute. */
export function ffwdLabels(ruled: boolean, sample: SampledSale[], data: FfwdData = FFWD): Map<string, Label> {
  const out = new Map<string, Label>();
  if (!ruled) return out;
  const byHash = new Map(data.labels.map((l) => [l.responseHash.toLowerCase(), l.label]));
  for (const s of sample) {
    if (!s.disputeId || !s.responseHash || (s.ruling !== 1 && s.ruling !== 2)) continue;
    const l = byHash.get(s.responseHash.toLowerCase());
    if (l === "honest" || l === "cheat") out.set(s.disputeId, l);
  }
  return out;
}
