// Round 7: vaults retired by harden.ts (smoke, B) get a note instead of "this vault audits every epoch" (#1), and
// the word "claim" is kept for the buyer's complaint: an answer "states" something, a cheat is a "false statement" (#5).
import { describe, expect, it } from "vitest";
import { RETIRED_VAULTS, SITE, agentContextAuditNote, isRetiredVault } from "../src/lib/config";
import { labelText } from "../src/lib/groundTruth";

const live =
  "Atlas: answers questions ... If a buyer complains or a random audit picks the batch, a random sample of its answers goes to a Kleros court";

describe("retired vaults (#1)", () => {
  it("only lists vaults this site knows, never vault A (class D runs on it), in lowercase", () => {
    const a = SITE.vaults.find((v) => v.key === "A")!;
    expect(isRetiredVault(a.address)).toBe(false);
    for (const addr of RETIRED_VAULTS) {
      expect(addr).toBe(addr.toLowerCase());
      expect(SITE.vaults.some((v) => v.address.toLowerCase() === addr && v.key !== "A")).toBe(true);
    }
  });
  it("the two addresses the class D runbook (section 6 item 4) adds are the smoke vault and vault B", () => {
    const planned = ["0x9d3e6724d53e875c08b9383958b5f6f05e97b7f9", "0x505dd72a254c5bd2d3375c558284b77b609b4734"];
    expect(planned.map((a) => SITE.vaults.find((v) => v.address.toLowerCase() === a)?.key)).toEqual(["smoke", "B"]);
  });
  it("isRetiredVault ignores case and missing addresses", () => {
    expect(isRetiredVault(null)).toBe(false);
    expect(isRetiredVault(undefined)).toBe(false);
    expect(isRetiredVault("")).toBe(false);
    for (const addr of RETIRED_VAULTS) expect(isRetiredVault(addr.toUpperCase().replace("0X", "0x"))).toBe(true);
  });
  it("a retired vault's note says it can no longer go to court, never that it audits every epoch", () => {
    const n = agentContextAuditNote(live, 10000, true)!;
    expect(n).toMatch(/retired on 5 Dec/);
    expect(n).toMatch(/none of its epochs can go to court any more/);
    expect(n).toMatch(/refunded in full, 7 days after its holdback ends/);
    expect(n).not.toMatch(/audits every epoch/);
    // also when the record's wording has no "random audit" in it
    expect(agentContextAuditNote("If a buyer complains, a sample goes to court", 10000, true)).toMatch(/retired on 5 Dec/);
  });
  it("not retired: the round 6 notes are unchanged; no record text: no note", () => {
    expect(agentContextAuditNote(live, 10000)).toMatch(/audits every epoch, so no random draw decides/);
    expect(agentContextAuditNote(live, 10000, false)).toMatch(/audits every epoch/);
    expect(agentContextAuditNote(null, 10000, true)).toBeNull();
  });
});

describe("claim vs statement (#5)", () => {
  it("labels a class D false-claim cheat as a false statement; the data key stays falseClaim", () => {
    expect(labelText("cheat", "falseClaim")).toBe("cheat (false statement)");
    expect(labelText("cheat", "falseClaim")).not.toMatch(/claim/);
  });
});
