import { describe, expect, it } from "vitest";
import { nextMode, type Mode } from "@/components/ThemeToggle";

// What the page looks like in each mode, given the OS scheme.
const shown = (m: Mode, systemDark: boolean) => (m === "system" ? (systemDark ? "dark" : "light") : m);

describe("theme toggle (sweep #27)", () => {
  for (const systemDark of [false, true]) {
    it(`every click changes the colours (OS ${systemDark ? "dark" : "light"})`, () => {
      for (const start of ["system", "light", "dark"] as Mode[]) {
        let m = start;
        for (let i = 0; i < 6; i++) {
          const n = nextMode(m, systemDark);
          expect(shown(n, systemDark)).not.toBe(shown(m, systemDark));
          m = n;
        }
      }
    });
  }
  it("cycles system -> opposite -> system", () => {
    expect(nextMode("system", false)).toBe("dark");
    expect(nextMode("dark", false)).toBe("system");
    expect(nextMode("system", true)).toBe("light");
    expect(nextMode("light", true)).toBe("system");
    // A saved choice that matches the OS still changes the colours on the next click.
    expect(nextMode("light", false)).toBe("dark");
    expect(nextMode("dark", true)).toBe("light");
  });
});
