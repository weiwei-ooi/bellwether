// Final audit: pre-class-D hardening of the live deployment (docs/security/final-audit.md, docs/class-d-runbook.md
// step 3b). Pure planning here; scripts/harden.ts reads the chain and sends.
//
// Why: the four live vaults (smoke, A, B, ffwd) share one VRF subscription, and requestRandomness, drawSample and
// fileDisputes are permissionless.
//   - VRF drain: an outsider can make many one-sale epochs on ffwd/smoke/B and request a word for each, emptying the
//     subscription before class D's request. Removing the other consumers makes their requestRandomness revert.
//   - Forced court on smoke/B (auditBps 10000): an outsider's direct sale + permissionless close/request/draw/file
//     spends the operator's feePool on a case the seller cannot disclose. Without a word (consumer removed) and
//     without a fee pool (withdrawFees) that path stops; such an epoch lapses (ENS leaves lapsed epochs out).
//   - Stale epoch: vault A's open epoch is past epochDuration, so anyone can close it mid-swarm. Closing it while
//     it is still empty opens a fresh epoch that only the seller can close for epochDuration.
import type { Address } from "viem";

export type HardenState = {
  subOwner: Address;
  deployer: Address;
  pendingRequest: boolean;
  consumers: readonly Address[];
  /** Vaults by name: the class-D vault and the others sharing the subscription. */
  vaults: { name: string; address: Address; feePool: bigint; courtPending: bigint; owner: Address }[];
  classVault: string;
  /** Class vault's current epoch: number, sales, openedAt, epochDuration, now. */
  current: { epoch: bigint; sales: bigint; status: number; openedAt: bigint; epochDuration: bigint; now: bigint };
};

export type HardenAction =
  | { do: "removeConsumer"; vault: string; address: Address }
  | { do: "addConsumer"; vault: string; address: Address }
  | { do: "withdrawFees"; vault: string; address: Address; amount: bigint }
  | { do: "closeEmptyEpoch"; vault: string; address: Address; epoch: bigint; sales: bigint };

/** blocked: the sent actions are fine, but class D must not start; the script lists it under FAILED and exits 1. */
export type HardenPlan = { actions: HardenAction[]; notes: string[]; refuse?: string; blocked?: string };

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What to send before class D (restore = false) or after its word is fulfilled (restore = true). */
export function planHardening(s: HardenState, opts: { restore?: boolean; closeEmptyEpoch?: boolean; closeStaleWithSales?: boolean } = {}): HardenPlan {
  const notes: string[] = [];
  const actions: HardenAction[] = [];
  if (!eq(s.subOwner, s.deployer)) return { actions, notes, refuse: `the VRF subscription is owned by ${s.subOwner}, not the deployer ${s.deployer}` };
  const others = s.vaults.filter((v) => v.name !== s.classVault);
  const cls = s.vaults.find((v) => v.name === s.classVault);
  if (!cls) return { actions, notes, refuse: `no vault ${s.classVault}` };
  const isConsumer = (a: Address) => s.consumers.some((c) => eq(c, a));
  if (opts.restore) {
    for (const v of others) if (!isConsumer(v.address)) actions.push({ do: "addConsumer", vault: v.name, address: v.address });
    if (!isConsumer(cls.address)) actions.push({ do: "addConsumer", vault: cls.name, address: cls.address });
    return { actions, notes };
  }
  if (!isConsumer(cls.address)) notes.push(`WARNING: ${cls.name} is not a consumer: class D's VRF request would revert`);
  const remove = others.filter((v) => isConsumer(v.address));
  // removeConsumer reverts PendingRequestExists while any request of the subscription is unfulfilled.
  if (remove.length && s.pendingRequest)
    return { actions, notes, refuse: "pendingRequestExists(sub) is true: removeConsumer would revert. Wait for the pending word (or 24 h) and re-run" };
  for (const v of remove) actions.push({ do: "removeConsumer", vault: v.name, address: v.address });
  for (const v of others) {
    if (v.feePool < 1_000_000_000_000n) continue; // dust (the ffwd MockArbitrator costs 1 gwei a case)
    if (!eq(v.owner, s.deployer)) notes.push(`${v.name}: feePool ${v.feePool} but owner is ${v.owner}, not the deployer: cannot withdraw`);
    else if (v.courtPending !== 0n) notes.push(`${v.name}: feePool ${v.feePool} but courtPending ${v.courtPending}: withdrawFees would revert`);
    else actions.push({ do: "withdrawFees", vault: v.name, address: v.address, amount: v.feePool });
  }
  const c = s.current;
  const stale = c.now >= c.openedAt + c.epochDuration;
  let blocked: string | undefined;
  if (opts.closeEmptyEpoch) {
    if (c.status !== 1) notes.push(`${cls.name} epoch ${c.epoch} is not Open (status ${c.status}): nothing to close`);
    // r8: sales here before class D are an outsider's direct settleX402: class D must not run on this epoch. With
    // --close-stale-with-sales (Wei Wei's go) a stale epoch is closed anyway, with those sales in it, so class D
    // gets a fresh epoch.
    else if (c.sales !== 0n && !(opts.closeStaleWithSales && stale)) {
      blocked = `${cls.name} epoch ${c.epoch} already has ${c.sales} sale(s) before class D: NOT closing it. Do not run class D on epoch ${c.epoch}; see the runbook, step 3b'`;
      notes.push(blocked);
    }
    else if (!stale) notes.push(`${cls.name} epoch ${c.epoch} opened ${c.now - c.openedAt}s ago, less than epochDuration: only the seller can close it before ${c.openedAt + c.epochDuration}; nothing to do`);
    // Audit round 2: the close goes FIRST. closeEpoch() takes no epoch id and does not check sales, so every second
    // between the plan's read and the close is a window for a sale to land in the epoch (an outsider, or the
    // class's own first sale if harden runs late). The script also re-reads just before sending (closeEmptyEpochPrecheck)
    // and checks the result after (closeEmptyEpochResult).
    else actions.unshift({ do: "closeEmptyEpoch", vault: cls.name, address: cls.address, epoch: c.epoch, sales: c.sales });
  } else if (c.status === 1 && stale) {
    notes.push(`${cls.name} epoch ${c.epoch} is past epochDuration: ANYONE can close it at any moment (add --close-empty-epoch)`);
    if (c.sales !== 0n)
      notes.push(`${cls.name} epoch ${c.epoch} already has ${c.sales} sale(s) before class D: do not run class D on epoch ${c.epoch}; see the runbook, step 3b'`);
  }
  return { actions, notes, blocked };
}

/** Audit round 2: re-read immediately before closeEpoch(). Returns a refusal, or null when the epoch the plan saw is
 *  still the current one, still Open and still has 0 sales. */
export function closeEmptyEpochPrecheck(planEpoch: bigint, now: { currentEpoch: bigint; sales: bigint; status: number }, planSales = 0n): string | null {
  if (now.currentEpoch !== planEpoch) return `the current epoch is now ${now.currentEpoch}, not the planned ${planEpoch} (someone closed it): not closing`;
  if (now.status !== 1) return `epoch ${planEpoch} is no longer Open (status ${now.status}): not closing`;
  if (now.sales !== planSales)
    return planSales === 0n
      ? `epoch ${planEpoch} now has ${now.sales} sale(s): NOT closing it (that would split the class)`
      : `epoch ${planEpoch} now has ${now.sales} sale(s), not the ${planSales} the plan saw: NOT closing it`;
  return null;
}

/** Audit round 2: after closeEpoch(), the planned epoch must be Settled (status 5) and empty. An epoch closed with a
 *  sale is Closed (status 2) with no committed root: that sale cannot be disclosed. Returns the error, or null. */
export function closeEmptyEpochResult(planEpoch: bigint, after: { status: number; sales: bigint }, planSales = 0n): string | null {
  if (planSales !== 0n) {
    // --close-stale-with-sales: the epoch must end Closed (status 2) holding exactly the outsider sales the plan saw.
    if (after.status === 2 && after.sales === planSales) return null;
    return `epoch ${planEpoch} closed with ${after.sales} sale(s) (status ${after.status}), not the ${planSales} outsider sale(s) the plan saw: do NOT start class D; run verify-epoch on epoch ${planEpoch} and ask Wei Wei`;
  }
  if (after.status === 5 && after.sales === 0n) return null;
  return (
    `epoch ${planEpoch} closed WITH ${after.sales} sale(s) (status ${after.status}, not 5 = Settled empty): a sale landed between the check and ` +
    `the close. It has no committed root and cannot be disclosed. Do NOT start class D on the next epoch until Wei Wei decides; ` +
    `run verify-epoch on epoch ${planEpoch} and have the keeper follow it (it will hold court fees for foreign sales)`
  );
}

/** r8: vaults other than the class vault (and the mock-court ffwd vault) that harden could not retire: an audited or
 *  claimed epoch (courtPending > 0) keeps withdrawFees reverting, and anyone can still draw and file on it. */
export function notRetired(s: Pick<HardenState, "vaults" | "classVault">): { name: string; courtPending: bigint }[] {
  return s.vaults.filter((v) => v.name !== s.classVault && v.name !== "ffwd" && v.courtPending !== 0n).map((v) => ({ name: v.name, courtPending: v.courtPending }));
}
