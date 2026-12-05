// Round 8: epoch pages open at the top after a click (#0), and vaults B and smoke "were set to" audit every epoch (#6).
import { describe, expect, it } from "vitest";
import { shouldOpenAtTop } from "@/components/EpochView";
import { originText } from "@/lib/epochText";
import { auditDoneDetail } from "@/lib/chain";

describe("r8 #0: when an epoch page jumps to the top", () => {
  const now = 1_000_000;
  it("after a link click (no recent Back/Forward, no #anchor, no case panel)", () => {
    expect(shouldOpenAtTop("", null, now, 0)).toBe(true);
    expect(shouldOpenAtTop("", null, now, now - 5000)).toBe(true);
  });
  it("not right after Back/Forward, where the browser puts back the reader's place", () => {
    expect(shouldOpenAtTop("", null, now, now - 10)).toBe(false);
    expect(shouldOpenAtTop("", null, now, now - 1000)).toBe(false);
  });
  it("not with a #anchor or a case panel kept in this history entry", () => {
    expect(shouldOpenAtTop("#case-2", null, now, 0)).toBe(false);
    expect(shouldOpenAtTop("", 0, now, 0)).toBe(false);
  });
});

describe("r8 #6: past tense for a vault's audit setting (true before and after harden retires it)", () => {
  it("never says the vault audits every epoch in the present tense", () => {
    expect(originText("audit", 10000)).toBe("the audit (this vault was set to audit every epoch)");
    expect(auditDoneDetail(10_000)).not.toMatch(/vault audits every epoch/);
  });
});
