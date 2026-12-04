import { describe, expect, it } from "vitest";
import { planRefund, type RefundFacts } from "../src/plan.js";
import { preferenceFromEnsip31, NATIVE_SENTINEL, hdPref, loadPrefsFile } from "../src/prefs.js";
import { encodeInteropAddress } from "@bellwether/ens/src/resolve.js";
import { concat, type Address } from "viem";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const base: RefundFacts = { refund: 16_000n, pushed: true, converted: false, usdcBalance: 16_000n, pref: "eth", quote: 9_900_000_000_000n, oracle: 9_950_000_000_000n };

describe("planRefund", () => {
  it("signs a paid, unconverted refund the buyer still holds, at a fair quote", () => expect(planRefund(base)).toBe("sign"));
  it("skips a zero refund", () => expect(planRefund({ ...base, refund: 0n })).toBe("skip:zero"));
  it("skips a converted sale", () => expect(planRefund({ ...base, converted: true })).toBe("skip:already"));
  it("keeps USDC when that is the preference", () => expect(planRefund({ ...base, pref: "usdc" })).toBe("keep"));
  it("waits for claimOwed when the push failed", () => expect(planRefund({ ...base, pushed: false })).toBe("skip:owed"));
  it("skips when the buyer spent the refund", () => expect(planRefund({ ...base, usdcBalance: 15_999n })).toBe("skip:spent"));
  it("skips when the Quoter failed", () => expect(planRefund({ ...base, quote: null })).toBe("skip:quote"));
  it("skips when the quote is >5% worse than Chainlink", () => expect(planRefund({ ...base, quote: 9_400_000_000_000n })).toBe("skip:price"));
  it("signs WETH too", () => expect(planRefund({ ...base, pref: "weth" })).toBe("sign"));
});

describe("ENSIP-31 preference", () => {
  const USDC: Address = "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d";
  const WETH: Address = "0x980B62Da83eFf3D4576C647993b0c1D7faf17c73";
  const e = (a: Address, chain = 421614n) => encodeInteropAddress(chain, a);
  it("[ETH, USDC] -> eth (the watchdog record)", () => expect(preferenceFromEnsip31(concat([e(NATIVE_SENTINEL), e(USDC)]), 421614, USDC, WETH)).toBe("eth"));
  it("[USDC, WETH9] -> weth (first non-USDC entry)", () => expect(preferenceFromEnsip31(concat([e(USDC), e(WETH)]), 421614, USDC, WETH)).toBe("weth"));
  it("[USDC] -> usdc", () => expect(preferenceFromEnsip31(e(USDC), 421614, USDC, WETH)).toBe("usdc"));
  it("entries on other chains are ignored", () => expect(preferenceFromEnsip31(concat([e(WETH, 1n), e(USDC)]), 421614, USDC, WETH)).toBe("usdc"));
  it("an unknown asset means keep USDC", () =>
    expect(preferenceFromEnsip31(e("0x0000000000000000000000000000000000000abc"), 421614, USDC, WETH)).toBe("usdc"));
});

describe("refund-prefs.json", () => {
  it("class C demo mix: HD 3000-3004 take ETH, everything else keeps USDC; the watchdog reads its name", () => {
    const p = loadPrefsFile(join(fileURLToPath(new URL(".", import.meta.url)), "..", "config", "refund-prefs.json"));
    expect([2999, 3000, 3004, 3005].map((i) => hdPref(p, i))).toEqual(["usdc", "eth", "eth", "usdc"]);
    expect(p.named.find((n) => n.key === "WATCHDOG_PK")?.ens).toBe("watchdog.bellwether.eth");
  });
});
