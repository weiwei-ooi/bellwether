// Overnight round 3: logic changes behind wording fixes.
import { describe, expect, it } from "vitest";
import { auditDoneDetail } from "../src/lib/chain";
import { cardText, headline, type TextCtx } from "../src/lib/epochText";
import { harmReadingText } from "../src/components/SellerView";
import { lookupError } from "../src/components/BuyerLookup";
import { fellBackText } from "../src/lib/uniswap";
import { parkFocus } from "../src/components/ui";
import { guardDecision } from "../src/lib/guard";

const ctx: TextCtx = { liable: 0, decided: 0, sales: 10, sampled: 0, refundedSales: 0 };

describe("a 100% audit vault is never called a lottery (r3 issue 0)", () => {
  it("timeline Audit step", () => {
    expect(auditDoneDetail(10_000)).toMatch(/was set to audit every epoch/);
    expect(auditDoneDetail(10_000)).not.toMatch(/lottery/);
    expect(auditDoneDetail(2_500)).toMatch(/audit lottery/);
  });
  it("epoch headline in holdback and after the claim window", () => {
    for (const p of ["holdback", "claims-closed"] as const) {
      expect(headline(p, { ...ctx, auditBps: 10_000 })).not.toMatch(/lottery/);
      expect(headline(p, ctx)).toMatch(/lottery/);
      expect(headline(p, { ...ctx, auditBps: 500 })).toMatch(/lottery/);
    }
  });
  it("home card text", () => {
    for (const p of ["holdback", "audited", "claims-closed"] as const) {
      expect(cardText(p, { ...ctx, auditBps: 10_000 })).not.toMatch(/lottery/);
      expect(cardText(p, ctx)).toMatch(/lottery/);
    }
  });
});

describe("seller plain-words line (r3 issue 7)", () => {
  const base = { "eth.bellwether.harm-rate.ci95": "0.00-0.56", "eth.bellwether.failsafe-epochs": "0" };
  it("a 0% record says no refund was owed, not that buyers got a share back", () => {
    const s = harmReadingText({ ...base, "eth.bellwether.harm-rate": "0.00", "eth.bellwether.cases": "3", "eth.bellwether.epochs": "1" })!;
    expect(s).toMatch(/found every one as promised, so no buyer was owed a refund/);
    expect(s).not.toMatch(/got back/);
    expect(s).toMatch(/between 0% and 56%/);
  });
  it("one ruled epoch is named as one", () => {
    const s = harmReadingText({ ...base, "eth.bellwether.harm-rate": "0.60", "eth.bellwether.cases": "10", "eth.bellwether.epochs": "1" })!;
    expect(s).toMatch(/In the one ruled epoch, every buyer/);
    const m = harmReadingText({ ...base, "eth.bellwether.harm-rate": "0.60", "eth.bellwether.cases": "10", "eth.bellwether.epochs": "2" })!;
    expect(m).toMatch(/In each ruled epoch, every buyer/);
    expect(m).not.toMatch(/these epochs/);
  });
});

describe("buyer lookup names the ENS names it does take (r3 issue 11)", () => {
  it("lists the buyer agents for a seller name", () => {
    expect(lookupError("atlas.bellwether.eth", [{ name: "watchdog.bellwether.eth" }])).toBe(
      "This lookup takes a buyer's 0x address, not that ENS name. The only names it also takes are our buyer agents': watchdog.bellwether.eth. A seller's ENS name has its own page under Sellers.",
    );
  });
});

describe("timeline names the safety-net test briefly (r3 issue 42)", () => {
  it("short form for the timeline, full form for the card", () => {
    const TEST_TX = "0xae330ceebb0a6ff87e2128962d05696eacb8b2e0f8cf2ab119c45ff59a8a8298"; // vault A epoch 1, sale 6
    const rows = [{ kind: "fell-back", txHash: TEST_TX }];
    expect(fellBackText(rows)).toMatch(/minimum ETH amount no swap could meet/);
    expect(fellBackText(rows, true)).toBe("1 order was a deliberate safety-net test and stayed in USDC");
    expect(fellBackText([{ kind: "fell-back", txHash: "0x01" }], true)).toBe("1 order fell back and kept USDC");
  });
});

describe("guard messages in plain words (r3 issue 50)", () => {
  const g = (rate: string, cases: string) => ({ raw: { harmRate: rate, cases, failsafeEpochs: "0" }, payee: "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179", trustedResolver: true });
  it("has no code notation", () => {
    const msgs = [
      guardDecision(g("0.60", "10"), { maxHarmRate: 0.2 }),
      guardDecision(g("0.60", "10"), { maxHarmRate: 0.6 }),
      guardDecision(g("0.60", "10"), { maxHarmRate: 0.2, minCases: 11 }),
      guardDecision(g("0.60", "1"), { maxHarmRate: 0.2, minCases: 11 }),
    ].map((d) => d.message);
    for (const m of msgs) {
      expect(m).not.toMatch(/< min|ENS payee|\bmax\b/);
    }
    expect(msgs[3]).toMatch(/only 1 ruled case,/);
  });
});

describe("Retry parks keyboard focus on a part of the page that stays (r3 issue 22)", () => {
  function el(attrs: Record<string, string> = {}) {
    const a = new Map(Object.entries(attrs));
    const listeners: Record<string, () => void> = {};
    let focused = false;
    const e = {
      hasAttribute: (n: string) => a.has(n),
      setAttribute: (n: string, v: string) => void a.set(n, v),
      removeAttribute: (n: string) => void a.delete(n),
      getAttribute: (n: string) => a.get(n) ?? null,
      addEventListener: (t: string, f: () => void) => void (listeners[t] = f),
      focus: () => void (focused = true),
      get focused() {
        return focused;
      },
      fire: (t: string) => listeners[t]?.(),
      parentElement: null as unknown,
      closest: (_sel: string): unknown => null,
    };
    return e;
  }
  it("focuses the nearest section and cleans up its tabindex on blur", () => {
    const section = el();
    const box = el();
    box.closest = (sel: string) => (sel.includes("section") ? section : null);
    const button = el();
    button.parentElement = box;
    const got = parkFocus(button as unknown as HTMLElement);
    expect(got).toBe(section);
    expect(section.focused).toBe(true);
    expect(section.getAttribute("tabindex")).toBe("-1");
    section.fire("blur");
    expect(section.hasAttribute("tabindex")).toBe(false);
    expect(section.hasAttribute("data-parked-focus")).toBe(false);
  });
  it("keeps an existing tabindex and returns null with nowhere to go", () => {
    const main = el({ tabindex: "-1" });
    const box = el();
    box.closest = () => main;
    const button = el();
    button.parentElement = box;
    parkFocus(button as unknown as HTMLElement);
    main.fire("blur");
    expect(main.getAttribute("tabindex")).toBe("-1");
    expect(parkFocus(null)).toBeNull();
  });
});
