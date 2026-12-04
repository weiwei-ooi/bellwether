import { describe, expect, it } from "vitest";
import { CLASS_D_WINDOW, inClassDWindow, liveSendRefusal } from "../src/liveGuard.js";

const live = { isFork: false };
const at = (iso: string) => Date.parse(iso);

describe("live send guard (scripts/live.ts)", () => {
  it("never refuses on a fork", () => {
    expect(liveSendRefusal({ isFork: true }, "fund", {}, at("2026-12-05T13:00:00Z"))).toBeNull();
  });
  it("refuses live without ESCROW_LIVE=go", () => {
    for (const v of [undefined, "", "1", "yes", "GO"]) expect(liveSendRefusal(live, "fund", { ESCROW_LIVE: v }, at("2026-12-05T16:00:00Z"))).toMatch(/ESCROW_LIVE=go/);
  });
  it("refuses live inside class D's window even with the go", () => {
    for (const t of ["2026-12-05T12:00:00Z", "2026-12-05T13:00:00Z", "2026-12-05T15:29:59Z"]) {
      expect(inClassDWindow(at(t))).toBe(true);
      expect(liveSendRefusal(live, "buy", { ESCROW_LIVE: "go" }, at(t))).toMatch(/class D/);
    }
  });
  it("allows live with the go outside the window", () => {
    for (const t of ["2026-12-04T09:00:00Z", "2026-12-05T11:59:59Z", "2026-12-05T15:30:00Z", "2026-12-06T08:00:00Z"]) {
      expect(inClassDWindow(at(t))).toBe(false);
      expect(liveSendRefusal(live, "fund", { ESCROW_LIVE: "go" }, at(t))).toBeNull();
    }
    expect(CLASS_D_WINDOW[1] - CLASS_D_WINDOW[0]).toBe(3.5 * 3600 * 1000);
  });
});
