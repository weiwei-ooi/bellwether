import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { planClaim, type ChainReader, type EpochView } from "../src/claim.js";

const ME = "0x00000000000000000000000000000000000000b1" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const COST = 10n ** 15n;
function reader(ep: Partial<EpochView>, o: { n?: bigint; k?: bigint; now?: bigint; buyer?: boolean } = {}): ChainReader {
  const view: EpochView = { openedAt: 0n, closedAt: 1000n, holdbackEnd: 8200n, status: 2, claimant: ZERO, wordSet: false, requestedAt: 0n, vrfRequestId: 0n, ...ep };
  return {
    epochView: async () => view,
    salesCount: async () => o.n ?? 60n,
    k: async () => o.k ?? 5n,
    arbitrationCost: async () => COST,
    isBuyer: async () => o.buyer ?? true,
    now: async () => o.now ?? 2000n,
  };
}
const cap = { maxBond: 10n ** 17n };

describe("claim guard", () => {
  it("bond is exactly min(k, n) x live arbitrationCost", async () => {
    expect((await planClaim(reader({}), 1n, ME, cap)).bond).toBe(5n * COST);
    const p = await planClaim(reader({}, { n: 3n }), 1n, ME, cap);
    expect(p.ok).toBe(true);
    expect(p.bond).toBe(3n * COST);
  });
  it("waits while Open, refuses after holdbackEnd, after the word, if claimed, if not a buyer, above the cap", async () => {
    expect((await planClaim(reader({ status: 1 }), 1n, ME, cap)).state).toBe("wait");
    expect((await planClaim(reader({}, { now: 8190n }), 1n, ME, cap)).reason).toMatch(/too late/);
    expect((await planClaim(reader({ wordSet: true }), 1n, ME, cap)).reason).toMatch(/VRF word/);
    expect((await planClaim(reader({ requestedAt: 5n }), 1n, ME, cap)).reason).toMatch(/randomness/);
    expect((await planClaim(reader({ claimant: ME }), 1n, ME, cap)).reason).toMatch(/already claimed/);
    expect((await planClaim(reader({}, { buyer: false }), 1n, ME, cap)).reason).toMatch(/not a buyer/);
    expect((await planClaim(reader({ status: 3 }), 1n, ME, cap)).state).toBe("never");
    expect((await planClaim(reader({}), 1n, ME, { maxBond: COST })).reason).toMatch(/exceeds the cap/);
  });
});
