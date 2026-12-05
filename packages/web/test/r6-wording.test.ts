// Round 6: the home hero's answer-key aside is scoped to the watchdog's purchases (#2), and a seller's own "random
// audit" wording gets a correction for a vault that never audits or audits every epoch (#4).
import { describe, expect, it } from "vitest";
import { SITE, agentContextAuditNote, type WatchdogPurchase } from "../src/lib/config";
import { watchdogKeyAside } from "../src/lib/watchdog";

const A = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";
const p = (verdict: "unsupported" | "supported") => ({ verdict }) as unknown as WatchdogPurchase;

describe("watchdogKeyAside (#2)", () => {
  const note = { vault: A, epoch: 1, purchases: [p("unsupported"), p("unsupported"), p("unsupported"), p("unsupported"), p("supported")] };
  it("says the 4 flags match the cheats among its 5 purchases, and the one it passed was honest", () => {
    expect(watchdogKeyAside(note)).toBe(" (our answer key confirms these 4 were exactly the ones we had set to cheat among its 5 purchases, and the one it passed was honest)");
  });
  it("never reads as every cheat in the epoch", () => {
    expect(watchdogKeyAside(note)).not.toMatch(/the rest were honest/);
    expect(watchdogKeyAside(note)).toMatch(/among its 5 purchases/);
  });
  it("is empty when the key does not cover the note or the counts changed", () => {
    expect(watchdogKeyAside(null)).toBe("");
    expect(watchdogKeyAside({ ...note, epoch: 2 })).toBe("");
    expect(watchdogKeyAside({ ...note, purchases: note.purchases.slice(0, 4) })).toBe("");
  });
});

describe("agentContextAuditNote (#4)", () => {
  const live =
    "Sage Research API: answers questions ... If a buyer complains or a random audit picks the batch, a random sample of its answers goes to a Kleros court";
  it("vault A (never audited) says only a claim sends an epoch to court", () => {
    const a = SITE.vaults.find((v) => v.key === "A")!;
    expect(a.auditBps).toBe(0);
    expect(agentContextAuditNote(live, a.auditBps)).toMatch(/never audited: only a buyer’s claim/);
  });
  it("vault B (every epoch) says no random draw decides it", () => {
    const b = SITE.vaults.find((v) => v.key === "B")!;
    expect(b.auditBps).toBe(10000);
    expect(agentContextAuditNote(live, b.auditBps)).toMatch(/audits every epoch, so no random draw decides/);
  });
  it("is silent when the wording has no random audit, the vault is unknown, or it runs a real lottery", () => {
    expect(agentContextAuditNote("If a buyer complains, a random sample goes to court", 0)).toBeNull();
    expect(agentContextAuditNote(live, undefined)).toBeNull();
    expect(agentContextAuditNote(live, null)).toBeNull();
    expect(agentContextAuditNote(live, 2500)).toBeNull();
    expect(agentContextAuditNote(null, 0)).toBeNull();
  });
});
