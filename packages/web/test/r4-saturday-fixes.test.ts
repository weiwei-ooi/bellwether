// Round 4 fixes: the fast-forward case panel on a run ruled after the build, the "one AI juror held all the seats"
// line when another juror voted, and the watchdog strip naming a purchase drawn as an unused spare.
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { SITE, TESTNET_JUROR, watchdogNoteFor, type FfwdData } from "../src/lib/config";
import { ffwdNoReasoningText, ffwdRecorded } from "../src/lib/ffwd";
import { otherJurorVoted } from "../src/lib/groundTruth";
import type { SampledSale } from "../src/lib/sample";
import { unusedSpareRows, watchdogStrip } from "../src/lib/watchdog";

const VAULT = "0x00000000000000000000000000000000000000f1";
const H = (c: string) => `0x${c.repeat(64)}` as `0x${string}`;
const data: FfwdData = {
  vaults: [],
  rulings: [
    { vault: VAULT, epoch: 0, disputeId: "0", ruling: 2, justification: "ok", model: "m", caseFile: "", samplePosition: "", evidenceTx: H("a"), rulingTx: H("b"), at: "" },
  ],
  labels: [],
};

describe("fast-forward panel without baked reasoning", () => {
  it("knows whether this build has any record for the dispute", () => {
    expect(ffwdRecorded(VAULT.toUpperCase().replace("0X", "0x"), 0, "0", data)).toBe(true);
    expect(ffwdRecorded(VAULT, 1, "0", data)).toBe(false); // a new epoch, ruled after the build
    expect(ffwdRecorded(VAULT, 0, "3", data)).toBe(false);
    expect(ffwdRecorded(VAULT, 0, null, data)).toBe(false);
  });
  it("says 'ruled after this copy was built' for a ruled case with no record, not that the reasoning disagrees", () => {
    for (const st of ["liable", "as-promised", "refused"] as const) {
      const t = ffwdNoReasoningText(st, false);
      expect(t).toMatch(/after this copy of the site was built/);
      expect(t).not.toMatch(/matches/);
    }
  });
  it("keeps the mismatch text only when a baked record disagrees with the chain", () => {
    expect(ffwdNoReasoningText("liable", true)).toBe("No published reasoning matches this on-chain ruling.");
  });
  it("in court and never-filed sales get their own lines", () => {
    expect(ffwdNoReasoningText("in-court", false)).toBe("The Claude juror has not ruled yet.");
    expect(ffwdNoReasoningText("unused-spare", false)).toMatch(/not sent to the Claude juror/);
    expect(ffwdNoReasoningText("not-filed", true)).toMatch(/not sent to the Claude juror/);
  });
});

describe("otherJurorVoted", () => {
  const other = "0x0000000000000000000000000000000000000abc";
  it("is false while every vote is the testnet AI juror's (any address case)", () => {
    const votes = new Map([
      ["240", [{ juror: TESTNET_JUROR.toLowerCase() }]],
      ["241", [{ juror: TESTNET_JUROR }]],
    ]);
    expect(otherJurorVoted(["240", "241"], votes, TESTNET_JUROR)).toBe(false);
  });
  it("is true as soon as another account voted in one of the cases", () => {
    const votes = new Map([
      ["240", [{ juror: TESTNET_JUROR }]],
      ["241", [{ juror: TESTNET_JUROR }, { juror: other }]],
    ]);
    expect(otherJurorVoted(["240", "241"], votes, TESTNET_JUROR)).toBe(true);
    // a case outside the list does not count
    expect(otherJurorVoted(["240"], votes, TESTNET_JUROR)).toBe(false);
  });
  it("is false while votes are not loaded", () => {
    expect(otherJurorVoted(["240"], undefined, TESTNET_JUROR)).toBe(false);
    expect(otherJurorVoted(["240"], null, TESTNET_JUROR)).toBe(false);
  });
});

describe("unusedSpareRows: class C's sale 65", () => {
  const A = SITE.vaults.find((v) => v.key === "A")!.address;
  const WD = "0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95";
  const note = watchdogNoteFor(A, 1)!;
  const sales = note.purchases.map((p, i) => ({ index: 60 + i, buyer: WD as Address, nonce: p.nonce as Hex }));
  const slot = (o: Partial<SampledSale>): SampledSale => ({
    slot: 0,
    saleIndex: 0,
    primary: true,
    disputeId: null,
    state: "liable",
    ruling: 1,
    disclosed: true,
    responseCid: null,
    responseHash: null,
    replacedBySlot: null,
    replacesSlot: null,
    counts: true,
    ...o,
  });
  const sample = [
    slot({ slot: 0, saleIndex: 60, disputeId: "235" }),
    slot({ slot: 1, saleIndex: 20, disputeId: "236" }),
    slot({ slot: 2, saleIndex: 58, disputeId: "237" }),
    slot({ slot: 3, saleIndex: 50, disputeId: "238" }),
    slot({ slot: 4, saleIndex: 43, disputeId: "239", ruling: 2, state: "as-promised" }),
    slot({ slot: 5, saleIndex: 41, primary: false, counts: false, state: "unused-spare", ruling: null }),
    slot({ slot: 6, saleIndex: 64, primary: false, counts: false, state: "unused-spare", ruling: null }),
  ];
  it("names the watchdog purchase drawn only as an unused spare, and no other", () => {
    const st = watchdogStrip(note, WD, sales, sample)!;
    const spares = unusedSpareRows(st.rows, sample);
    expect(spares.map((r) => r.saleIndex)).toEqual([64]);
    // its row keeps slot = null (the home page's sampledPurchases and the counting join are unchanged)
    expect(spares[0].slot).toBeNull();
    expect(st.sampledPurchases).toBe(1);
  });
  it("is empty when no watchdog purchase was drawn as a spare", () => {
    const st = watchdogStrip(note, WD, sales, sample.slice(0, 6))!;
    expect(unusedSpareRows(st.rows, sample.slice(0, 6))).toEqual([]);
  });
});
