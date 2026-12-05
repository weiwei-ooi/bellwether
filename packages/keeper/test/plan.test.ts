import { describe, expect, it } from "vitest";
import { nextStep, type Facts } from "../src/plan.js";
import type { EpochView } from "../../ops/lib/lifecycle.js";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const ROOT = `0x${"0".repeat(64)}` as const;
const R1 = `0x${"1".repeat(64)}` as const;
const WATCHDOG = "0x00000000000000000000000000000000000000aa" as const;

const ep = (o: Partial<EpochView> = {}): EpochView => ({
  openedAt: 1000n,
  closedAt: 0n,
  holdbackEnd: 0n,
  sampledAt: 0n,
  status: 1,
  responseRoot: ROOT,
  revenue: 200_000n,
  vrfRequestId: 0n,
  word: 0n,
  audited: false,
  claimant: ZERO,
  liable: 0,
  decided: 0,
  distributeCursor: 0,
  paidOut: 0n,
  requestedAt: 0n,
  wordSet: false,
  released: false,
  ...o,
});

const facts = (o: Partial<Omit<Facts, "ep">> & { ep?: Partial<EpochView> } = {}): Facts => {
  const { ep: e, ...rest } = o;
  return {
    now: 2000n,
    ep: ep(e),
    isCurrent: true,
    sales: 10,
    k: 5,
    epochDuration: 3600n,
    disclosureWindow: 600n,
    commitGrace: 600n,
    vrfRetryAfter: 86_400n,
    courtTimeout: 30n * 86_400n,
    vrfTimeout: 7n * 86_400n,
    commitLead: 300n,
    storeRoot: R1,
    disclosable: 0,
    primariesUndisclosed: 5,
    closeEarly: false,
    minSales: 0,
    night1: false,
    simulateVrf: false,
    fileForeign: false,
    ...rest,
  };
};
const what = (f: Facts) => {
  const s = nextStep(f);
  return "do" in s ? s.do : "wait" in s ? `wait: ${s.wait}` : `done: ${s.done}`;
};

describe("Open epoch", () => {
  it("waits with no sales, or before the commit lead", () => {
    expect(what(facts({ sales: 0 }))).toMatch(/^wait: open, no sales/);
    expect(what(facts({ now: 1000n + 3600n - 301n }))).toMatch(/^wait: open, 10 sales, closes in/);
  });
  it("commits within the commit lead, then closes when due", () => {
    expect(what(facts({ now: 1000n + 3600n - 299n }))).toBe("commit");
    expect(what(facts({ now: 1000n + 3600n - 299n, ep: { responseRoot: R1 } }))).toMatch(/^wait/);
    expect(what(facts({ now: 5000n }))).toBe("commit");
    expect(what(facts({ now: 5000n, ep: { responseRoot: R1 } }))).toBe("close");
  });
  it("closes early only with --close-early and n >= k", () => {
    expect(what(facts({ closeEarly: true, ep: { responseRoot: R1 } }))).toBe("close");
    expect(what(facts({ closeEarly: true, sales: 4, ep: { responseRoot: R1 } }))).toMatch(/^wait/);
  });
  it("holds an overdue epoch open until minSales", () => {
    expect(what(facts({ now: 9999n, minSales: 60 }))).toMatch(/holding until 60 sales/);
    expect(what(facts({ now: 9999n, minSales: 10, ep: { responseRoot: R1 } }))).toBe("close");
  });
  it("never closes an epoch the seller store has no records for", () => {
    expect(what(facts({ now: 9999n, storeRoot: null }))).toMatch(/no seller-store records/);
  });
});

describe("Closed epoch", () => {
  const closed = { status: 2, closedAt: 5000n, holdbackEnd: 12_200n, responseRoot: R1 };
  it("re-commits a changed root only inside COMMIT_GRACE", () => {
    expect(what(facts({ now: 5100n, storeRoot: `0x${"2".repeat(64)}`, ep: closed }))).toBe("commit");
    expect(what(facts({ now: 5700n, storeRoot: `0x${"2".repeat(64)}`, ep: { ...closed, claimant: WATCHDOG } }))).toBe("requestRandomness");
  });
  it("waits for the claim window without a claim, for COMMIT_GRACE with one", () => {
    expect(what(facts({ now: 6000n, ep: closed }))).toMatch(/claim window/);
    expect(what(facts({ now: 5100n, ep: { ...closed, claimant: WATCHDOG } }))).toMatch(/COMMIT_GRACE/);
    expect(what(facts({ now: 12_200n, ep: closed }))).toBe("requestRandomness");
  });
  it("waits for a pending VRF request, retries a stale one, fulfils on a fork", () => {
    const pending = { ...closed, claimant: WATCHDOG, vrfRequestId: 7n, requestedAt: 6000n };
    expect(what(facts({ now: 7000n, ep: pending }))).toMatch(/VRF request 7 pending/);
    expect(what(facts({ now: 7000n, ep: pending, simulateVrf: true }))).toBe("fulfilVrf");
    expect(what(facts({ now: 6000n + 86_400n, ep: pending }))).toBe("requestRandomness");
  });
  it("releases an unclaimed, unaudited epoch after holdback", () => {
    const w = { ...closed, wordSet: true };
    expect(what(facts({ now: 12_000n, ep: w }))).toMatch(/holdback: release in/);
    expect(what(facts({ now: 12_200n, ep: w }))).toBe("release");
    expect(what(facts({ now: 12_200n, ep: { ...w, released: true } }))).toMatch(/^done/);
  });
  it("draws, discloses, then files (all disclosed or window over)", () => {
    const w = { ...closed, wordSet: true, claimant: WATCHDOG };
    expect(what(facts({ now: 7000n, ep: w }))).toBe("drawSample");
    expect(what(facts({ now: 7000n, ep: { ...w, audited: true, claimant: ZERO } }))).toBe("drawSample");
    const s = { ...w, sampledAt: 7000n };
    expect(what(facts({ now: 7001n, ep: s, disclosable: 7 }))).toBe("disclose");
    expect(what(facts({ now: 7001n, ep: s, disclosable: 0, primariesUndisclosed: 0 }))).toBe("file");
    expect(what(facts({ now: 7001n, ep: s, disclosable: 0, primariesUndisclosed: 2 }))).toMatch(/disclosure window/);
    expect(what(facts({ now: 7600n, ep: s, disclosable: 0, primariesUndisclosed: 2 }))).toBe("file");
  });
});

describe("after filing", () => {
  it("court -> distribute -> release -> done", () => {
    expect(what(facts({ ep: { status: 3, sampledAt: 7000n, wordSet: true } }))).toBe("court");
    expect(what(facts({ ep: { status: 4, liable: 2, decided: 5 } }))).toBe("distribute");
    expect(what(facts({ ep: { status: 5, paidOut: 80_000n } }))).toBe("release");
    expect(what(facts({ ep: { status: 5, paidOut: 200_000n } }))).toBe("release"); // fully refunded: release(0) marks it released
    expect(what(facts({ ep: { status: 5, revenue: 0n, paidOut: 0n } }))).toMatch(/^done/); // closed with no sales: nothing to do
    expect(what(facts({ ep: { status: 5, paidOut: 200_000n, released: true } }))).toMatch(/^done/);
    expect(what(facts({ ep: { status: 5, paidOut: 80_000n, released: true } }))).toMatch(/^done/);
  });
  it("expires after COURT_TIMEOUT or VRF_TIMEOUT", () => {
    expect(what(facts({ now: 7000n + 30n * 86_400n, ep: { status: 3, sampledAt: 7000n, wordSet: true } }))).toBe("expire");
    expect(what(facts({ now: 12_200n + 7n * 86_400n, ep: { status: 2, closedAt: 5000n, holdbackEnd: 12_200n, claimant: WATCHDOG, vrfRequestId: 3n, requestedAt: 13_000n } }))).toBe(
      "expire",
    );
  });
});

describe("night-1 epochs are followed, never filed", () => {
  it("blocks commit/close/sample/disclose/file/VRF but allows court and payout", () => {
    const n1 = { night1: true, storeRoot: null };
    expect(what(facts({ ...n1, now: 9999n, storeRoot: R1 }))).toMatch(/night-1 epoch .*follow only, not commit/);
    expect(what(facts({ ...n1, ep: { status: 2, closedAt: 1n, holdbackEnd: 2n, wordSet: true, claimant: WATCHDOG, sampledAt: 3n }, primariesUndisclosed: 0 }))).toMatch(/follow only, not file/);
    expect(what(facts({ ...n1, ep: { status: 3, sampledAt: 7000n, wordSet: true } }))).toBe("court");
    expect(what(facts({ ...n1, ep: { status: 4, liable: 1, decided: 1 } }))).toBe("distribute");
    expect(what(facts({ ...n1, ep: { status: 5, paidOut: 0n } }))).toBe("release");
  });
});

describe("security review fixes (docs/security/w2-review.md)", () => {
  const sampled = { status: 2, closedAt: 1000n, holdbackEnd: 3000n, sampledAt: 5000n, wordSet: true, audited: true, responseRoot: R1 };
  it("W2-R4: window over, all primaries disclosed, a spare still disclosable -> file (a failing spare cannot wedge filing)", () => {
    expect(what(facts({ now: 5000n + 600n, ep: sampled, primariesUndisclosed: 0, disclosable: 1 }))).toBe("file");
    expect(what(facts({ now: 5000n + 601n, ep: sampled, primariesUndisclosed: 2, disclosable: 3 }))).toBe("file");
  });
  it("W2-R4: inside the window, disclosable slots are still disclosed first", () => {
    expect(what(facts({ now: 5100n, ep: sampled, primariesUndisclosed: 0, disclosable: 1 }))).toBe("disclose");
    expect(what(facts({ now: 5100n, ep: sampled, primariesUndisclosed: 0, disclosable: 0 }))).toBe("file");
  });
  it("F2: a Closed epoch with no seller-store record gets no VRF request and no filing", () => {
    const closed = { status: 2, closedAt: 1000n, holdbackEnd: 1900n, audited: true };
    expect(what(facts({ now: 5000n, ep: closed, storeRoot: null }))).toMatch(/^wait: no seller-store record.*VRF/);
    expect(what(facts({ now: 5000n, ep: closed, storeRoot: null, fileForeign: true }))).toBe("requestRandomness");
    expect(what(facts({ now: 5000n + 600n, ep: { ...sampled, responseRoot: ROOT }, storeRoot: null }))).toMatch(/^wait: no seller-store record.*court fees/);
    expect(what(facts({ now: 5000n + 600n, ep: { ...sampled, responseRoot: ROOT }, storeRoot: null, fileForeign: true }))).toBe("file");
    // our own epochs are unaffected
    expect(what(facts({ now: 5000n, ep: closed }))).toBe("requestRandomness");
  });
  it("N2-M1: an unclaimed foreign epoch of a never-audited vault gets its VRF word (then release), not a VRF_TIMEOUT fail-safe", () => {
    const closed = { status: 2, closedAt: 1000n, holdbackEnd: 1900n };
    expect(what(facts({ now: 5000n, ep: closed, storeRoot: null, auditBps: 0 }))).toBe("requestRandomness");
    // with a word and no audit it is released to the seller
    expect(what(facts({ now: 5000n, ep: { ...closed, wordSet: true }, storeRoot: null, auditBps: 0 }))).toBe("release");
    // audited vaults and claimed epochs keep the F2 rule (court fees would follow)
    expect(what(facts({ now: 5000n, ep: closed, storeRoot: null, auditBps: 10_000 }))).toMatch(/^wait: no seller-store record.*VRF/);
    expect(what(facts({ now: 5000n, ep: { ...closed, claimant: WATCHDOG }, storeRoot: null, auditBps: 0 }))).toMatch(/^wait: no seller-store record.*VRF/);
    expect(what(facts({ now: 5000n, ep: closed, storeRoot: null }))).toMatch(/^wait: no seller-store record.*VRF/);
  });
});
