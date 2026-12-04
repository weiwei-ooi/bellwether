// Audit round 2 (docs/security/escrow-review.md, "Round 2"): the report's checks and the fund plan behind
// scripts/live.ts. Each test fails on the pre-round-2 logic (95ae3b3), which lived inline in live.ts.
import { describe, expect, it } from "vitest";
import { appealChecks, balanceChecks, coverageChecks, paymentChecks, planFund, type PaymentFacts } from "../src/liveChecks.js";

const PRICE = 20_000n;
const pay = (o: Partial<PaymentFacts> = {}): PaymentFacts => ({ hash: "0xp", state: "Done", captured: "13334", voided: "6666", voidOk: true, settleTx: "0xs", capturable: 0n, refundTransfer: "6666", reclaimed: false, ...o });

describe("round 2: report balances compare deltas, so 1 unit of USDC dust cannot fail it forever", () => {
  it("dust on the operator, vault or above the held sum in the TokenStore is a note, not a failure", () => {
    const r = balanceChecks({ tokenStore: 1n, held: 0n, vault: 1n, operator: 1n });
    expect(r.bad).toEqual([]);
    expect(r.info).toHaveLength(3);
  });
  it("a TokenStore holding less than the unsettled payments still fails", () => {
    expect(balanceChecks({ tokenStore: 19_999n, held: 20_000n, vault: 0n, operator: 0n }).bad).toHaveLength(1);
  });
});

describe("round 2: a settled payment needs its settlement record; 0/0 is a reclaim only if the escrow logged one", () => {
  it("passes a normal settled payment", () => {
    expect(paymentChecks(pay(), PRICE)).toEqual([]);
  });
  it("fails a Done payment with no settleTx (someone else settled, or the receipt was lost)", () => {
    expect(paymentChecks(pay({ settleTx: undefined, captured: undefined, voided: undefined, voidOk: undefined, refundTransfer: null }), PRICE)[0]).toMatch(/no settlement record/);
  });
  it("0/0 passes only with a PaymentReclaimed", () => {
    expect(paymentChecks(pay({ captured: "0", voided: "0", refundTransfer: null, reclaimed: true }), PRICE)).toEqual([]);
    expect(paymentChecks(pay({ captured: "0", voided: "0", refundTransfer: null, reclaimed: false }), PRICE)[0]).toMatch(/no PaymentReclaimed/);
  });
  it("still checks the split and the refund Transfer", () => {
    expect(paymentChecks(pay({ captured: "13334", voided: "6665" }), PRICE).join()).toMatch(/!= price/);
    expect(paymentChecks(pay({ refundTransfer: null }), PRICE).join()).toMatch(/no TokenStore -> buyer Transfer/);
  });
});

describe("round 2: report fails an epoch with uncovered sales or an appeal override", () => {
  it("names the vault sales no seller-store record covers", () => {
    expect(coverageChecks("0", 10, [])).toEqual([]);
    expect(coverageChecks("0", 10, [9])[0]).toMatch(/1 of 10 .*sale index 9.*CONTAMINATED/);
  });
  it("flags an overridden ruling", () => {
    expect(appealChecks([{ disputeId: "240", overridden: false }, { disputeId: "241", overridden: true }])).toHaveLength(1);
  });
});

describe("round 2: fund never re-funds a buyer that already paid", () => {
  const A = (i: number) => `0x${String(i).repeat(40)}` as `0x${string}`;
  const keys = [{ what: "keeper 9100", address: A(1), eth: 0n, want: 6n }];
  const buyers = [
    { what: "buyer 9200", address: A(2), usdc: 6_666n, paid: true },
    { what: "buyer 9201", address: A(3), usdc: 0n, paid: true },
    { what: "buyer 9202", address: A(4), usdc: 0n, paid: false },
  ];
  it("tops up the keys and only the buyer that has not paid", () => {
    const { plan, skipped } = planFund({ keys, buyers, price: PRICE, keysOnly: false });
    expect(plan.map((p) => p.what)).toEqual(["keeper 9100", "buyer 9202"]);
    expect(skipped).toHaveLength(2);
  });
  it("--keys-only sends ETH only", () => {
    expect(planFund({ keys, buyers, price: PRICE, keysOnly: true }).plan.map((p) => p.what)).toEqual(["keeper 9100"]);
  });
});
