// Final audit: the live ffwd demo must not wedge on another party's actions (pure helpers, used by scripts/demo.ts).
//   - The vault is permissionless: anyone may settle one sale into the current epoch, or close an epoch once its
//     epochDuration (120 s) has passed. A run whose epoch holds a foreign sale, or was closed without all of our
//     sales, can never finish: it is abandoned and the next run starts on a fresh epoch.
//   - A lost VRF fulfilment: the vault allows a new request after VRF_RETRY_AFTER and expire() at
//     holdbackEnd + VRF_TIMEOUT. The demo does the same as the keeper.
import type { Hex } from "viem";

export type SaleRef = { buyer: Hex; nonce: Hex };
export type RunCheck = { usable: true } | { usable: false; reason: string };

const k = (s: SaleRef) => `${s.buyer.toLowerCase()}:${s.nonce.toLowerCase()}`;

/** Whether the run's epoch can still carry the demo: only our sales in it and, once it is no longer Open, all of them. */
export function checkRun(status: number, page: readonly SaleRef[], ours: readonly SaleRef[]): RunCheck {
  const mine = new Set(ours.map(k));
  const foreign = page.filter((s) => !mine.has(k(s))).length;
  if (foreign) return { usable: false, reason: `epoch holds ${foreign} sale(s) the demo did not make` };
  if (status !== 1) {
    const have = new Set(page.map(k));
    const missing = ours.filter((s) => !have.has(k(s))).length;
    if (missing) return { usable: false, reason: `epoch was closed with ${ours.length - missing} of the demo's ${ours.length} sales` };
  }
  return { usable: true };
}

/** What to do with the vault's current epoch before a new run starts on it. */
export function freshEpochStep(o: { status: number; sales: number; openedAt: bigint; epochDuration: bigint; now: bigint; k: number }):
  | { do: "use" }
  | { do: "close"; by: "anyone" | "seller"; why: string }
  | { do: "wait"; until: bigint; why: string } {
  if (o.status !== 1) return { do: "wait", until: o.now, why: `current epoch is not Open (status ${o.status})` };
  const stale = o.now >= o.openedAt + o.epochDuration;
  if (stale) return { do: "close", by: "anyone", why: `open for ${o.now - o.openedAt}s, past epochDuration: anyone could close it mid-run` };
  if (o.sales === 0) return { do: "use" };
  if (o.sales >= o.k) return { do: "close", by: "seller", why: `${o.sales} sale(s) the demo did not make` };
  return { do: "wait", until: o.openedAt + o.epochDuration, why: `${o.sales} foreign sale(s), fewer than k: closable at ${o.openedAt + o.epochDuration}` };
}

/** The VRF step on a real network, mirroring the keeper (plan.ts). */
export function vrfStep(o: { wordSet: boolean; vrfRequestId: bigint; requestedAt: bigint; holdbackEnd: bigint; now: bigint; retryAfter: bigint; vrfTimeout: bigint }):
  "done" | "request" | "rerequest" | "expire" | "wait" {
  if (o.wordSet) return "done";
  if (o.now >= o.holdbackEnd + o.vrfTimeout) return "expire";
  if (o.vrfRequestId === 0n) return "request";
  if (o.now > o.requestedAt + o.retryAfter) return "rerequest";
  return "wait";
}
