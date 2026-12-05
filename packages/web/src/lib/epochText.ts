// Pure: what an epoch's state means in words. One place decides the phase (open, holdback, audited, in court,
// ruled and paying out, refunded, released without court...) so the epoch headline, the home card and the
// refund box never disagree with each other or with the vault's state machine (docs/spec/vault-v0.md):
//   Open -> Closed -> (claim | audit) -> InCourt -> Ruled (finalize) -> distribute batches -> Settled
//   Open -> Closed -> (word set, no claim, not audited) -> release() -> Settled with decided = 0
import { percentText } from "./stats";

export type StatusName = "None" | "Open" | "Closed" | "InCourt" | "Ruled" | "Settled";
export type Origin = "claim" | "audit" | "none" | "pending";

export type Phase =
  | "not-opened"
  | "open"
  /** Closed, word not set: a buyer can still claim, the audit lottery has not run. */
  | "holdback"
  /** Closed with a claim: the sample is being drawn / disclosed / filed. */
  | "claimed"
  /** Closed, the VRF word picked it for audit: the sample is being disclosed / filed. */
  | "audited"
  /** Closed, word set, no claim, not audited: no court; the seller is paid after the holdback. */
  | "no-court"
  | "in-court"
  /** Ruled with liable > 0 but distribute() has not finished (status Ruled). */
  | "distributing"
  /** Settled after distribute() with liable > 0. */
  | "refunded"
  /** Ruled or Settled with 0 liable. */
  | "clean"
  /** Settled with decided = 0: release() paid the seller, no court. */
  | "released"
  /** Final audit: Settled with 0 sales (closeEpoch on an empty epoch): nothing to judge or pay. */
  | "empty"
  /** Final audit: Closed, no claim, no word, holdbackEnd passed: claims are closed (openClaim reverts TooLate),
   *  waiting for the audit lottery's VRF word. */
  | "claims-closed";

export type EpochFacts = { status: StatusName; liable: number; decided: number; sales: number; released?: boolean; holdbackEnd?: number };

/** `now` (unix seconds, default the clock) only tells "holdback" from "claims-closed". */
export function epochPhase(s: EpochFacts, origin: Origin, now: number = Math.floor(Date.now() / 1000)): Phase {
  switch (s.status) {
    case "None":
      return "not-opened";
    case "Open":
      return "open";
    case "Closed":
      if (origin === "pending" && s.holdbackEnd && now >= s.holdbackEnd) return "claims-closed";
      return origin === "claim" ? "claimed" : origin === "audit" ? "audited" : origin === "none" ? "no-court" : "holdback";
    case "InCourt":
      return "in-court";
    case "Ruled":
      if (s.decided === 0) return "in-court"; // not reachable: finalize sets decided >= 1
      return s.liable > 0 ? "distributing" : "clean";
    case "Settled":
      if (s.sales === 0) return "empty";
      if (s.decided === 0) return "released";
      return s.liable > 0 ? "refunded" : "clean";
  }
}

/** Court went (or goes) to a ruling for this phase. */
export const hasCourt = (p: Phase) => p === "claimed" || p === "audited" || p === "in-court" || p === "distributing" || p === "refunded" || p === "clean";
/** Liable/decided are final (the harm rate can be shown). */
export const isFinal = (p: Phase) => p === "distributing" || p === "refunded" || p === "clean";

/** Who rules the epoch's disputes: Kleros court 8, the fast-forward Claude juror (MockArbitrator, NOT Kleros), or
 *  some other arbitrator contract (an unlisted vault whose arbitrator() is not KlerosCore). */
export type Court = "kleros" | "ffwd" | "external";
export const judgeName = (c: Court | undefined) => (c === "ffwd" ? "the Claude juror (not Kleros)" : c === "external" ? "an external arbitrator (not Kleros)" : "Kleros jurors");

/** How a Ruled/Settled epoch got its liable/decided. Only "court" is a measurement; the others are the vault's
 *  fail-safe 1/1 (full refund): expire() after a timeout, proveEquivocation(), or finalize() with every case refused. */
export type Outcome = "court" | "expired" | "equivocation" | "all-refused" | "lapsed";
export const isFailSafe = (o: Outcome | null | undefined): o is Exclude<Outcome, "court"> => !!o && o !== "court";

/** Outcome of a finalized epoch from its vault events (Expired / Equivocation for the epoch) and the rulings of its
 *  disputes (as record.ts in packages/ens decides failsafe-epochs). null while not finalized. */
export function outcomeOf(x: { finalized: boolean; expired: boolean; equivocation: boolean; lapsed?: boolean; rulings: (number | null | undefined)[] }): Outcome | null {
  if (x.equivocation) return "equivocation";
  if (x.expired) return x.lapsed ? "lapsed" : "expired";
  if (!x.finalized) return null;
  return x.rulings.some((r) => r === 1 || r === 2) ? "court" : "all-refused";
}

/** Final audit (mirrors packages/ens record.ts, N2-M1): a Ruled/Settled epoch with no claim and no sample, other
 *  than an equivocation, can only be expire() at VRF_TIMEOUT (Lapsed on a v1 vault, Expired on the live ones).
 *  Nobody asked for a court: refunded in full, but not a harm datapoint (ENS leaves it out). */
export function lapsedEpoch(e: { status: StatusName; decided: number; claimant: string | null; sampledAt: number; lapsedEvent?: boolean; equivocation?: boolean }): boolean {
  if (e.lapsedEvent) return true;
  return (e.status === "Ruled" || e.status === "Settled") && e.decided > 0 && !e.equivocation && !e.claimant && e.sampledAt === 0;
}

const FAILSAFE_WHY: Record<Exclude<Outcome, "court">, string> = {
  lapsed: "nobody claimed and no audit word came, so the epoch lapsed (not a harm datapoint)",
  expired: "the vault's timeout expired the epoch",
  equivocation: "the seller was shown to have signed two different answers for one sale",
  "all-refused": "every case was refused",
};
/** The epoch headline for a fail-safe outcome: never "court-measured", never "ruled". */
export function failSafeHeadline(o: Exclude<Outcome, "court">, settled: boolean): string {
  if (o === "lapsed") return `Lapsed, not a harm datapoint: nobody claimed and no audit word came, so every buyer ${settled ? "was" : "will be"} refunded 100%.`;
  return `Fail-safe, not a court measurement: ${FAILSAFE_WHY[o]}, so every buyer ${settled ? "was" : "will be"} refunded 100%.`;
}

export type TextCtx = {
  /** Who judges (default Kleros). */
  court?: Court;
  liable: number;
  decided: number;
  sales: number;
  /** Sampled sales before the court (counting slots). */
  sampled: number;
  /** Refund events so far (one per sale, distribute() cursor). */
  refundedSales: number;
  /** The vault's audit rate in basis points; at 10000 every epoch is audited, so it is no lottery (default: a lottery). */
  auditBps?: number;
};
const auditsAll = (c: TextCtx) => (c.auditBps ?? 0) >= 10000;

/** Final audit: one sentence for a home card or the smoke line of a fail-safe epoch (never "judged" or "ruled"). */
export function failSafeCard(o: Exclude<Outcome, "court">): string {
  if (o === "lapsed") return "Lapsed: nobody claimed; every buyer refunded 100%. Not a harm datapoint.";
  return `Fail-safe (${o === "expired" ? "expired after a timeout" : o === "equivocation" ? "seller equivocation proven" : "every case refused"}): every buyer refunded 100%. Not a court measurement.`;
}

/** The epoch page's h1. */
export function headline(p: Phase, c: TextCtx): string {
  const pct = percentText(c.liable, c.decided);
  switch (p) {
    case "not-opened":
      return "This epoch has not been opened.";
    case "open":
      return `Open: ${c.sales} sale${c.sales === 1 ? "" : "s"} so far.`;
    case "holdback":
      return auditsAll(c) ? "Closed: in holdback, open to a claim; this vault audits every epoch after the holdback." : "Closed: in holdback, open to a claim and the audit lottery.";
    case "claimed":
      return "Claimed: the sample is being drawn for court.";
    case "audited":
      return "Audited: the sample goes to court.";
    case "no-court":
      return "No claim, not audited: the seller is paid after the holdback.";
    case "in-court":
      return `In court: ${c.sampled} of ${c.sales} sales are before ${judgeName(c.court)}.`;
    case "distributing":
      return `Ruled: every buyer will be refunded ${pct} of what they paid.`;
    case "refunded":
      return `Every buyer was refunded ${pct} of what they paid.`;
    case "clean":
      return "The court found every sampled sale as promised. No refunds.";
    case "released":
      return "Settled without court: the seller was paid after the holdback.";
    case "empty":
      return "Closed with no sales: nothing to judge or pay.";
    case "claims-closed":
      return auditsAll(c)
        ? "Closed: the claim window is over; waiting for the random number that picks the sales to audit."
        : "Closed: the claim window is over; waiting for the audit lottery's random number.";
  }
}

/** One sentence for a home card. */
export function cardText(p: Phase, c: TextCtx): string {
  const pct = percentText(c.liable, c.decided);
  switch (p) {
    case "not-opened":
      return "Not opened.";
    case "open":
      return "Open: taking sales.";
    case "holdback":
      return auditsAll(c) ? "Holdback: open to a claim; audited after the holdback." : "Holdback: open to a claim and the audit lottery.";
    case "claimed":
      return "Claimed by a buyer: the sample goes to court.";
    case "audited":
      return auditsAll(c) ? "Audited (this vault audits every epoch): the sample goes to court." : "Picked by the audit lottery: the sample goes to court.";
    case "no-court":
      return "No claim, not audited: the seller is paid after the holdback.";
    case "in-court":
      return "In court now.";
    case "distributing":
      return `Ruled: every buyer will be refunded ${pct} (${c.refundedSales} of ${c.sales} sales so far).`;
    case "refunded":
      return `Every buyer refunded ${pct}.`;
    case "clean":
      return "All sampled sales as promised: no refunds.";
    case "released":
      return "No court: the seller was paid after the holdback.";
    case "empty":
      return "Closed with no sales.";
    case "claims-closed":
      return auditsAll(c) ? "Claim window over: waiting for the random draw of the sales to audit." : "Claim window over: waiting for the audit lottery.";
  }
}

/** Who sent the epoch to court, for a phase that has a court. */
export function originText(o: Origin, auditBps = 0): string | null {
  // auditBps is immutable on the vault; at 10000 every epoch is audited, so it is no lottery.
  return o === "claim" ? "a buyer claim" : o === "audit" ? (auditBps >= 10000 ? "the audit (this vault was set to audit every epoch)" : "the audit lottery") : null;
}

/** Why a buyer's purchase got no refund, from its epoch's phase (read live). Used by the buyer lookup. */
export function noRefundText(p: Phase, liable: number, decided: number): string {
  switch (p) {
    case "open":
      return "still open and taking sales: nothing is decided yet";
    case "holdback":
      return "closed; a buyer can still complain, and the random audit has not been drawn yet";
    case "claims-closed":
      return "the complaint window is over; waiting for the random audit draw";
    case "claimed":
      return "a buyer complained: a random sample of its sales is going to court";
    case "audited":
      return "picked for an audit: a random sample of its sales is going to court";
    case "in-court":
      return "in court: the ruling is not in yet";
    case "distributing":
      return `refunds are being paid out: every buyer gets ${percentText(liable, decided)} back; this address has not been paid yet`;
    case "refunded":
      return "refunded, but no refund to this address was found";
    case "clean":
      return `the court ruled on ${decided} randomly picked sale${decided === 1 ? "" : "s"} and found ${decided === 1 ? "it" : "every one"} as promised, so there is no refund`;
    case "no-court":
    case "released":
      return "nobody complained and no audit picked it: no court, so no refund";
    default:
      return "no refund to this address was found";
  }
}

/** Status badge text and tone. */
export function badgeOf(p: Phase): { text: string; tone: "refund" | "neutral" | "pending" | "liable" } {
  switch (p) {
    case "refunded":
      return { text: "Refunded", tone: "refund" };
    case "distributing":
      return { text: "Ruled, paying out", tone: "refund" };
    case "clean":
      return { text: "No refunds", tone: "neutral" };
    case "in-court":
      return { text: "In court", tone: "pending" };
    case "claimed":
      return { text: "Claimed", tone: "pending" };
    case "audited":
      return { text: "Audited", tone: "pending" };
    case "released":
      return { text: "Settled", tone: "neutral" };
    case "no-court":
      return { text: "No court", tone: "pending" };
    case "holdback":
      return { text: "Holdback", tone: "pending" };
    case "claims-closed":
      return { text: "Awaiting lottery", tone: "pending" };
    case "empty":
      return { text: "Empty", tone: "neutral" };
    case "open":
      return { text: "Open", tone: "pending" };
    default:
      return { text: "Not opened", tone: "pending" };
  }
}

/** Only real refunds: distribute() emits Refund(…, 0, false) for every sale when nothing is owed. */
export const isPaidRefund = (r: { amount: bigint }) => r.amount > 0n;
/** A paid refund whose push failed (credited to `owed`, a pull payment). Zero refunds are never "owed". The page
 *  never says it is still unclaimed: claimOwed() emits OwedClaimed per buyer, not per refund (final audit). */
export const OWED_TEXT = " (credited as a pull payment: claimOwed)";
export const isOwedRefund = (r: { amount: bigint; pushed: boolean }) => r.amount > 0n && !r.pushed;

/** Kleros periods: Evidence 0, Commit 1, Vote 2, Appeal 3, Execution 4. */
export type KlerosLike = { period: number; ruled: boolean; currentRuling: number; tied: boolean };

/** The jurors' current ruling, only once it means something: votes are in (Appeal or later) and not a tie.
 *  0 ("refuse") is only reported for a dispute that is ruled. Returns null for "no votes yet". */
export function votedRuling(k: KlerosLike | undefined): 0 | 1 | 2 | null {
  if (!k) return null;
  if (k.ruled) return k.currentRuling === 1 ? 1 : k.currentRuling === 2 ? 2 : 0;
  if (k.period < 3 || k.tied) return null;
  return k.currentRuling === 1 ? 1 : k.currentRuling === 2 ? 2 : null;
}

/** "+15m", "+2h 9m", "+3d 4h" between two unix times. */
export function durationText(fromSec: number, toSec: number): string {
  const s = Math.max(0, Math.round(toSec - fromSec));
  if (s < 60) return `+${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `+${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `+${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  const d = Math.floor(h / 24);
  return `+${d}d${h % 24 ? ` ${h % 24}h` : ""}`;
}

/** Plain-words duration ("2 h 9 min") for the timeline summary line. */
export function spanText(fromSec: number, toSec: number): string {
  const m = Math.max(0, Math.round((toSec - fromSec) / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"}${h % 24 ? ` ${h % 24} h` : ""}`;
}
