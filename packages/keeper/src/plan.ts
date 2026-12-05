// The keeper's state machine, as a pure function of what the chain (and the seller store) says about one vault
// epoch. The executor (keeper.ts) gathers the facts, runs the step, re-reads, and asks again.
import type { Hex } from "viem";
import { randomnessNotBefore, STATUS, ZERO_ADDRESS, type EpochView } from "../../ops/lib/lifecycle.js";

export type Facts = {
  now: bigint;
  ep: EpochView;
  isCurrent: boolean;
  sales: number;
  k: number;
  epochDuration: bigint;
  disclosureWindow: bigint;
  commitGrace: bigint;
  vrfRetryAfter: bigint;
  courtTimeout: bigint;
  vrfTimeout: bigint;
  /** Commit this long before the epoch is due to close (so a third-party close still finds a root). */
  commitLead: bigint;
  /** Root of the store's leaves matched to this epoch's vault sales (null: the store has none). */
  storeRoot: Hex | null;
  /** Drawn slots (primary + spares) that are neither disclosed nor filed and that the store can disclose. */
  disclosable: number;
  /** Primary slots not disclosed yet. */
  primariesUndisclosed: number;
  /** Close as soon as the seller may (n >= k, v0.1 F7) instead of waiting for epochDuration. */
  closeEarly: boolean;
  /** Keep an Open epoch open (no commit-before-close, no close) until it has this many sales. An epoch whose
   *  epochDuration already passed can be closed by anyone at its first sale, so a class that is still selling
   *  needs this (e.g. vault A epoch 1 opened when night-1 closed). 0 = no hold. */
  minSales: number;
  /** Night-1 epoch filed by packages/ops: follow it, never commit, disclose or file. */
  night1: boolean;
  /** Fork only: the keeper may play the VRF coordinator. */
  simulateVrf: boolean;
  /** Operator override (--file-foreign): pay VRF and court fees for a Closed epoch whose sales are in no seller-store
   *  record (F2: anyone can make one sale and close an epoch of an always-audited vault). Default false. */
  fileForeign: boolean;
  /** The vault's audit probability in bps (undefined: unknown, treated as audited). */
  auditBps?: number;
  /** Final audit: sales of this epoch that no seller-store record covers (a direct settleX402 by a third party).
   *  They can never be disclosed, so if sampled they are ruled liable. */
  foreignSales?: number;
  /** Operator override (--allow-foreign): close an Open epoch even though it holds foreign sales. Default false. */
  allowForeign?: boolean;
};

export type Step =
  | { do: "commit" | "close" | "requestRandomness" | "fulfilVrf" | "drawSample" | "disclose" | "file" | "court" | "distribute" | "release" | "expire"; why: string }
  | { wait: string }
  | { done: string };

const FOLLOW_ONLY = new Set(["commit", "close", "disclose", "file", "drawSample", "requestRandomness", "fulfilVrf"]);

export function nextStep(f: Facts): Step {
  const s = rawNextStep(f);
  if (f.night1 && "do" in s && FOLLOW_ONLY.has(s.do)) return { wait: `night-1 epoch (filed by ops): follow only, not ${s.do}` };
  return s;
}

function rawNextStep(f: Facts): Step {
  const { ep, now } = f;
  const st = STATUS[ep.status] ?? `status ${ep.status}`;

  // v0.1 F8 escape hatch first: once it applies, nothing else can move the epoch.
  if (ep.status === 2 || ep.status === 3) {
    if (ep.sampledAt > 0n && now >= ep.sampledAt + f.courtTimeout) return { do: "expire", why: "COURT_TIMEOUT since the sample" };
    if (!ep.wordSet && now >= ep.holdbackEnd + f.vrfTimeout) return { do: "expire", why: "VRF_TIMEOUT since holdbackEnd without a word" };
  }

  switch (ep.status) {
    case 0:
      return { done: "no such epoch" };
    case 1: {
      if (f.sales === 0) return { wait: "open, no sales yet" };
      // Final audit: only sales the seller store covers count toward --min-sales (a third party's direct sales
      // must not make the keeper close before the class's own buyers, e.g. the watchdog's, have bought).
      const foreignSales = f.foreignSales ?? 0;
      const backed = f.sales - foreignSales;
      if (backed < f.minSales) return { wait: `open, holding until ${f.minSales} sales (${backed} so far${foreignSales ? `, plus ${foreignSales} not in the seller store` : ""})` };
      // Never close an epoch whose sales the store cannot cover at all (wrong --store-dir, seller down): every
      // sampled sale would count as undisclosed. Anyone can still close it after epochDuration.
      if (!f.storeRoot) return { wait: `open, ${f.sales} sales but no seller-store records for them: not committing or closing` };
      const due = ep.openedAt + f.epochDuration;
      const closeNow = now >= due || (f.closeEarly && f.sales >= f.k);
      if ((closeNow || now + f.commitLead >= due) && f.storeRoot && f.storeRoot !== ep.responseRoot)
        return { do: "commit", why: `root of ${f.sales} sales before close` };
      // Final audit: a direct sale nobody served cannot be disclosed and is ruled liable if sampled. Do not close
      // such an epoch on the operator's behalf; the root above is still committed, so a third-party close is covered.
      if (closeNow && foreignSales > 0 && !f.allowForeign)
        return { wait: `open, ${foreignSales} vault sale(s) not in the seller store (cannot be disclosed): not closing (--allow-foreign overrides)` };
      if (closeNow) return { do: "close", why: now >= due ? "epochDuration passed" : `closeEarly with n=${f.sales} >= k=${f.k}` };
      return { wait: `open, ${f.sales} sales, closes in ${due - now}s` };
    }
    case 2: {
      if (f.storeRoot && f.storeRoot !== ep.responseRoot && now < ep.closedAt + f.commitGrace) return { do: "commit", why: "root changed, within COMMIT_GRACE" };
      // F2: a Closed epoch none of whose sales the seller store knows (a third party's sale + permissionless close)
      // gets no deployer-paid VRF or court fees unless the operator says so.
      const foreign = !f.storeRoot && !f.fileForeign && !f.night1; // night-1 has its own follow-only guard
      // N2-M1: on a never-audited vault, an unclaimed foreign epoch still gets its VRF word (one VRF fee, no court
      // fee): the word releases it to the seller. Left without a word, it would expire at holdbackEnd + VRF_TIMEOUT
      // as a fail-safe 1/1, a free full refund for whoever made the sale and a harm datapoint for the seller.
      const releasable = f.auditBps === 0 && ep.claimant === ZERO_ADDRESS;
      if (!ep.wordSet) {
        const nb = randomnessNotBefore(ep, f.commitGrace);
        if (now < nb) return { wait: `${ep.claimant === ZERO_ADDRESS ? "claim window (holdback)" : "COMMIT_GRACE"}: randomness in ${nb - now}s` };
        if (foreign && !releasable && (ep.vrfRequestId === 0n || now >= ep.requestedAt + f.vrfRetryAfter))
          return { wait: "no seller-store record for any sale of this epoch: not paying for VRF (--file-foreign overrides)" };
        if (ep.vrfRequestId === 0n || now >= ep.requestedAt + f.vrfRetryAfter) return { do: "requestRandomness", why: ep.vrfRequestId === 0n ? "allowed" : "retry: request is stale" };
        if (f.simulateVrf) return { do: "fulfilVrf", why: "fork: play the coordinator" };
        return { wait: `VRF request ${ep.vrfRequestId} pending` };
      }
      const frozen = ep.claimant !== ZERO_ADDRESS || ep.audited;
      if (!frozen) {
        if (ep.released) return { done: "released (no claim, not audited)" };
        if (now >= ep.holdbackEnd) return { do: "release", why: "no claim, not audited, holdback over" };
        return { wait: `holdback: release in ${ep.holdbackEnd - now}s` };
      }
      if (ep.sampledAt === 0n) return { do: "drawSample", why: ep.claimant !== ZERO_ADDRESS ? "claimed" : "audited" };
      // W2-R4: the window bound comes first, so a slot whose disclosure keeps failing (a spare included) can delay
      // filing only until the disclosure window ends. Undisclosed spares can still be disclosed while InCourt.
      const windowOver = now >= ep.sampledAt + f.disclosureWindow;
      const fileWhy = windowOver ? "disclosure window over" : "all primaries disclosed";
      if (foreign && (windowOver || (f.primariesUndisclosed === 0 && f.disclosable === 0)))
        return { wait: "no seller-store record for any sale of this epoch: not paying court fees (--file-foreign overrides)" };
      if (windowOver) return { do: "file", why: fileWhy };
      if (f.disclosable > 0) return { do: "disclose", why: `${f.disclosable} drawn slot(s) in the store` };
      if (f.primariesUndisclosed === 0) return { do: "file", why: fileWhy };
      return { wait: `disclosure window: filing in ${ep.sampledAt + f.disclosureWindow - now}s` };
    }
    case 3:
      return { do: "court", why: "follow rulings" };
    case 4:
      return { do: "distribute", why: `liable ${ep.liable}/${ep.decided}` };
    case 5:
      // A fully refunded epoch is released too (amount 0: release() then only marks it released and emits Released(0)),
      // so verify-epoch, the runbooks' "released" gates and the dashboard's Released step all hold. Empty epochs stay done.
      if (!ep.released && ep.revenue > 0n)
        return { do: "release", why: ep.revenue > ep.paidOut ? "seller remainder after refunds" : "mark released: every sale was refunded in full, nothing left for the seller" };
      return { done: `${st}${ep.released ? ", released" : ""}` };
    default:
      return { wait: `unknown status ${ep.status}` };
  }
}
