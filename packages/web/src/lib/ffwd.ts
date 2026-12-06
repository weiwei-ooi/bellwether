// The FAST-FORWARD demo vault (packages/ffwd), NOT Kleros: its arbitrator is MockArbitrator and a Claude juror bot
// rules its disputes, so the whole loop runs in minutes. The bot's reasoning is published in the repo
// (packages/ffwd/data/ffwd-rulings.json, copied into src/generated/ffwd.json at build time), not on chain, so a
// record is shown only when its ruling matches the vault's on-chain ruling for that dispute.
import { FFWD, type FfwdData, type FfwdRuling } from "./config";
import type { Label } from "./groundTruth";
import type { SampledSale, SlotState } from "./sample";
import type { TimelineStep } from "./chain";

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

/** Whether this build has ANY published Claude juror record for the dispute, so the panel can tell "ruled after this
 *  build" (no record yet) apart from "a record that disagrees with the chain". */
export function ffwdRecorded(vault: string, epoch: number, disputeId: string | null, data: FfwdData = FFWD): boolean {
  if (!disputeId) return false;
  const v = vault.toLowerCase();
  return data.rulings.some((x) => x.vault.toLowerCase() === v && x.epoch === epoch && x.disputeId === disputeId);
}

/** What the case panel says when it has no Claude juror reasoning to show for a fast-forward sale. The site holds only
 *  the reasoning copied in when it was built, so a case ruled after the build (a new fast-forward run) has no record
 *  yet: that must not read as a record that disagrees with the chain. */
export function ffwdNoReasoningText(state: SlotState, recorded: boolean): string {
  if (state === "in-court") return "The Claude juror has not ruled yet.";
  if (state === "not-filed" || state === "unused-spare") return "This sale was not sent to the Claude juror.";
  if (!recorded)
    return "The Claude juror ruled after this copy of the site was built, so its written reasoning is not on this page yet. The ruling itself is read live from the chain. The reasoning appears here after the next site update.";
  return "No published reasoning matches this on-chain ruling.";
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

/** 5 Dec: harden.ts took the fast-forward vault off the shared Chainlink VRF subscription too (final audit F20), and no
 *  new fast-forward run is planned, so an epoch of it that has not requested a random number will never get one.
 *  Epoch 0 (3 Dec) is the completed run, shown as it was. */
export const FFWD_NO_NEW_RUNS = "No new fast-forward runs: this vault was taken off the Chainlink VRF subscription on 5 Dec; epoch 0 is the completed run.";

/** A fast-forward epoch whose random draw has not been requested: the draw (and so the audit) cannot come now. False
 *  once a request or a fulfilment is on chain (epoch 0, or a run after the consumer is added back). Pure (tested). */
export function ffwdAwaitsNoDraw(timeline: Pick<TimelineStep, "key" | "state" | "txs">[]): boolean {
  const vrf = timeline.find((s) => s.key === "vrf");
  return !!vrf && vrf.state !== "done" && vrf.txs.length === 0;
}

/** Short details for the not-yet-done steps of such an epoch. The full FFWD_NO_NEW_RUNS sentence is shown once, under
 *  "The sample", so the timeline only points at it. */
const FFWD_NO_RUN_DETAIL: Record<string, string> = {
  vrf: "not requested: no new fast-forward runs",
  origin: "no audit: no random number will arrive for this epoch",
  sample: "not drawn: no new fast-forward runs",
  disclosure: "nothing to disclose: no new runs",
  filed: "no cases: no new runs",
  ruled: "nothing to rule on: no new runs",
  distributed: "nothing to refund: no new runs",
};

/** The timeline of such an epoch: its pending random-draw, audit, sample and court steps say no new run will come,
 *  instead of "waiting for a random number" / "after the cases are filed". Done and skipped steps, and the sales, close
 *  and release steps, are unchanged. Pure (tested). */
export function ffwdNoRunTimeline<T extends Pick<TimelineStep, "key" | "state" | "detail">>(steps: T[]): T[] {
  return steps.map((s) => (s.state === "done" || s.state === "skipped" || !(s.key in FFWD_NO_RUN_DETAIL) ? s : { ...s, detail: FFWD_NO_RUN_DETAIL[s.key] }));
}

/** The headline of an open fast-forward epoch with no new run coming (EpochView, ffNoDraw only). Pure (tested). */
export function ffwdNoRunHeadline(sales: number): string {
  return `Open, no new runs: ${sales} sale${sales === 1 ? "" : "s"}.`;
}

/** The Refund card of such an epoch with no sales: nothing will be judged or refunded. */
export const FFWD_NO_RUN_REFUND = "No sales, and no new fast-forward runs, so nothing will be judged or refunded in this epoch.";
