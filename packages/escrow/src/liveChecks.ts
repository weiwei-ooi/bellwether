// Pure checks and plans behind scripts/live.ts (report, fund), unit-tested in test/liveChecks.test.ts.
// Audit round 2 (docs/security/escrow-review.md, "Round 2"):
//   - report compares deltas, not absolute balances: anyone can send USDC dust to the operator, vault or TokenStore,
//     and none of them can send it back, so an absolute "== 0" check could be failed forever for 1 base unit;
//   - a settled payment must carry its settlement record (tx, captured, voided); 0/0 counts as a buyer reclaim only
//     when the escrow logged that reclaim;
//   - every vault sale of an epoch must be covered by a seller-store record (else it cannot be disclosed: the
//     epoch is contaminated), and no ruling may be a Kleros appeal override;
//   - fund never re-sends USDC to a buyer that has already paid, and --keys-only tops up ETH only.
import type { Address } from "viem";

export type PaymentFacts = {
  hash: string;
  state: string;
  captured?: string;
  voided?: string;
  voidOk?: boolean;
  settleTx?: string;
  /** escrow.paymentState(hash).capturableAmount now */
  capturable: bigint;
  /** value of the TokenStore -> payer USDC Transfer inside settleTx, if any */
  refundTransfer: string | null;
  /** the escrow logged PaymentReclaimed for this payment */
  reclaimed: boolean;
};

export function paymentChecks(p: PaymentFacts, price: bigint): string[] {
  const bad: string[] = [];
  if (p.state === "Held") return bad;
  if (!p.settleTx) {
    bad.push(`payment ${p.hash}: ${p.state} on the operator but the keeper has no settlement record (tx, captured, voided); run the keeper once to recover it from EscrowSettled`);
    return bad;
  }
  const split = BigInt(p.captured ?? 0) + BigInt(p.voided ?? 0);
  if (split === 0n) {
    if (!p.reclaimed) bad.push(`payment ${p.hash}: settled 0/0 but the escrow has no PaymentReclaimed for it`);
  } else if (split !== price && p.voidOk !== false) bad.push(`payment ${p.hash}: captured ${p.captured} + voided ${p.voided} != price`);
  if (p.capturable !== 0n) bad.push(`payment ${p.hash}: settled but the escrow still holds ${p.capturable}`);
  if (BigInt(p.voided ?? 0) > 0n && p.voidOk !== false && p.refundTransfer !== p.voided) bad.push(`payment ${p.hash}: no TokenStore -> buyer Transfer of ${p.voided}`);
  return bad;
}

/** Balances: the TokenStore must hold at least what is still held; anything above it, and any USDC on the vault or
 *  operator, is an unsolicited deposit (informational: no Bellwether code path moves USDC there). */
export function balanceChecks(b: { tokenStore: bigint; held: bigint; vault: bigint; operator: bigint }): { bad: string[]; info: string[] } {
  const bad: string[] = [];
  const info: string[] = [];
  if (b.tokenStore < b.held) bad.push(`TokenStore holds ${b.tokenStore}, less than the ${b.held} still held for unsettled payments`);
  else if (b.tokenStore > b.held) info.push(`TokenStore holds ${b.tokenStore - b.held} above the unsettled payments: an unsolicited deposit (anyone can send USDC there)`);
  if (b.vault > 0n) info.push(`vault holds ${b.vault} USDC: an unsolicited deposit (the vault has no USDC code path)`);
  if (b.operator > 0n) info.push(`operator holds ${b.operator} USDC: an unsolicited deposit (the operator has no token transfer path)`);
  return { bad, info };
}

/** Every vault sale of an epoch must have a seller-store record (else it cannot be committed or disclosed). */
export function coverageChecks(epoch: string, sales: number, missing: readonly number[]): string[] {
  if (!missing.length) return [];
  return [`epoch ${epoch}: ${missing.length} of ${sales} vault sale(s) have no seller-store record (sale index ${missing.join(", ")}): they cannot be disclosed, the epoch is CONTAMINATED (do not publish its r-hat without the owner's approval)`];
}

/** r8: a later epoch (not 0) none of whose sales has a seller-store record holds no sale of this run: someone paid the
 *  operator directly after the run's epoch closed (authorize is open to anyone). A note, not a failure: the run's epoch
 *  is not affected. Returns null when the epoch is the run's own, empty, or mixed (mixed still fails coverageChecks). */
export function outsiderEpochNote(epoch: string, sales: number, missing: readonly number[]): string | null {
  if (epoch === "0" || sales === 0 || missing.length !== sales) return null;
  return `epoch ${epoch}: ${sales} sale(s) paid straight to the operator by someone outside this run (sale index ${missing.join(", ")}). Not part of this run; epoch 0's result and refunds are not affected`;
}

/** A Kleros ruling decided by single-sided appeal funding is not the jurors' (ops/lib/appeal.ts). */
export function appealChecks(disputes: readonly { disputeId: string; overridden: boolean }[]): string[] {
  return disputes.filter((d) => d.overridden).map((d) => `dispute ${d.disputeId}: the ruling is a Kleros appeal OVERRIDE (one side funded the appeal alone): CONTAMINATED`);
}

export type FundItem = { to: Address; what: string; eth?: bigint; usdc?: bigint };

/** Top-ups from DEPLOYER: ETH for the three keys up to their budgets; USDC to buyers that have not paid yet (a buyer
 *  with any escrow payment is never re-funded, so a top-up cannot re-arm it for a second buy). */
export function planFund(o: {
  keys: { what: string; address: Address; eth: bigint; want: bigint }[];
  buyers: { what: string; address: Address; usdc: bigint; paid: boolean }[];
  price: bigint;
  keysOnly: boolean;
}): { plan: FundItem[]; skipped: string[] } {
  const plan: FundItem[] = [];
  const skipped: string[] = [];
  for (const k of o.keys) if (k.eth < k.want) plan.push({ to: k.address, what: k.what, eth: k.want - k.eth });
  if (o.keysOnly) return { plan, skipped };
  for (const b of o.buyers) {
    if (b.paid) {
      if (b.usdc < o.price) skipped.push(`${b.what} ${b.address}: already paid, not re-funded`);
      continue;
    }
    if (b.usdc < o.price) plan.push({ to: b.address, what: b.what, usdc: o.price - b.usdc });
  }
  return { plan, skipped };
}
