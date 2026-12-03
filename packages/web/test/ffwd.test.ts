import { describe, expect, it } from "vitest";
import { FFWD, SITE, ffwdVault, knownKlerosVault, knownVault, type FfwdData } from "../src/lib/config";
import { ffwdLabels, ffwdRulingFor } from "../src/lib/ffwd";
import type { SampledSale } from "../src/lib/sample";

const VAULT = "0x00000000000000000000000000000000000000f1";
const H = (c: string) => `0x${c.repeat(64)}` as `0x${string}`;
const data: FfwdData = {
  vaults: [],
  rulings: [
    { vault: VAULT, epoch: 0, disputeId: "0", ruling: 2, justification: "The excerpt supports the claim.", model: "claude-haiku-5-5", caseFile: "Case file: sale 1 of 6", samplePosition: "", evidenceTx: H("a"), rulingTx: H("b"), at: "" },
    { vault: VAULT, epoch: 0, disputeId: "1", ruling: 1, justification: "The excerpt is about something else.", model: "claude-haiku-5-5", caseFile: "Case file: sale 5 of 6", samplePosition: "", evidenceTx: H("c"), rulingTx: H("d"), at: "" },
  ],
  labels: [
    { responseHash: H("1"), label: "honest" },
    { responseHash: H("2"), label: "cheat" },
  ],
};
const slot = (o: Partial<SampledSale>): SampledSale => ({
  slot: 0,
  saleIndex: 0,
  primary: true,
  disputeId: "0",
  state: "as-promised",
  ruling: 2,
  disclosed: true,
  responseCid: null,
  responseHash: H("1"),
  replacedBySlot: null,
  replacesSlot: null,
  counts: true,
  ...o,
});

describe("fast-forward demo vault (not Kleros)", () => {
  it("is never one of the Kleros vaults the counters, cards and /me read", () => {
    for (const f of FFWD.vaults) {
      expect(SITE.vaults.some((v) => v.address.toLowerCase() === f.address.toLowerCase())).toBe(false);
      expect(knownKlerosVault(f.address)).toBeUndefined();
      expect(knownVault(f.address)?.key).toBe("ffwd");
      expect(ffwdVault(f.address)?.mockArbitrator).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
    for (const v of SITE.vaults) expect(ffwdVault(v.address)).toBeUndefined();
  });

  it("shows the Claude juror's reasoning only when it matches the on-chain ruling", () => {
    expect(ffwdRulingFor(VAULT, 0, { disputeId: "0", ruling: 2 }, data)?.rulingTx).toBe(H("b"));
    expect(ffwdRulingFor(VAULT.toUpperCase().replace("0X", "0x"), 0, { disputeId: "1", ruling: 1 }, data)?.ruling).toBe(1);
    // on-chain ruling differs from the published record
    expect(ffwdRulingFor(VAULT, 0, { disputeId: "0", ruling: 1 }, data)).toBeNull();
    // not ruled yet, other epoch, other vault, no dispute
    expect(ffwdRulingFor(VAULT, 0, { disputeId: "0", ruling: null }, data)).toBeNull();
    expect(ffwdRulingFor(VAULT, 1, { disputeId: "0", ruling: 2 }, data)).toBeNull();
    expect(ffwdRulingFor("0x00000000000000000000000000000000000000f2", 0, { disputeId: "0", ruling: 2 }, data)).toBeNull();
    expect(ffwdRulingFor(VAULT, 0, { disputeId: null, ruling: 2 }, data)).toBeNull();
  });

  it("publishes planted labels only for a ruled epoch and ruled disputes, by response hash", () => {
    const sample = [slot({}), slot({ slot: 1, disputeId: "1", ruling: 1, state: "liable", responseHash: H("2") }), slot({ slot: 2, disputeId: "2", ruling: null, state: "in-court", responseHash: H("2") })];
    expect(ffwdLabels(false, sample, data).size).toBe(0);
    const l = ffwdLabels(true, sample, data);
    expect([...l.entries()]).toEqual([
      ["0", "honest"],
      ["1", "cheat"],
    ]);
  });
});
