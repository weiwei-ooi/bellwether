"use client";
import { useEffect, useState } from "react";

export type Mode = "system" | "light" | "dark";

/** The mode one click moves to. Every click changes the colours on screen: from "system" it goes to the opposite of
 *  the system scheme; an explicit choice that matches the system goes to the opposite, one that differs goes back to
 *  "system". So with the OS in light mode: system -> dark -> system; in dark mode: system -> light -> system. */
export function nextMode(m: Mode, systemDark: boolean): Mode {
  const opposite: Mode = systemDark ? "light" : "dark";
  if (m === "system") return opposite;
  return m === opposite ? "system" : opposite;
}

const systemDark = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true;

/** The phone toolbar colour (meta theme-color) for one of the layout's two metas, given its media query. A hand-picked
 *  mode sets both metas to that mode's background; "system" gives each meta the colour of its own media query.
 *  Colours match --bg in globals.css. Pure (tested). */
export function themeColorFor(m: Mode, media: string | null): string {
  const dark = m === "dark" || (m === "system" && (media ?? "").includes("dark"));
  return dark ? "#141412" : "#f7f6f2";
}

/** Keeps meta theme-color in step with the chosen mode. Writes only when a value differs (so the observer below
 *  does not loop). */
function syncThemeColor(m: Mode) {
  document.querySelectorAll('meta[name="theme-color"]').forEach((el) => {
    const c = themeColorFor(m, el.getAttribute("media"));
    if (el.getAttribute("content") !== c) el.setAttribute("content", c);
  });
}

export function ThemeToggle() {
  const [mode, setMode] = useState<Mode>("system");
  // Read after mount (not during render) so the prerendered label matches the first client render.
  const [sysDark, setSysDark] = useState(false);
  useEffect(() => {
    setSysDark(systemDark());
    try {
      const t = localStorage.getItem("bw-theme");
      if (t === "light" || t === "dark") setMode(t);
    } catch {
      /* storage blocked: follow the system */
    }
  }, []);
  // Next re-renders the metadata metas on client-side navigation, which resets their colour: re-apply it whenever the
  // head changes, not only on a click.
  useEffect(() => {
    syncThemeColor(mode);
    const obs = new MutationObserver(() => syncThemeColor(mode));
    obs.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["content"] });
    return () => obs.disconnect();
  }, [mode]);
  function apply(m: Mode) {
    setMode(m);
    const el = document.documentElement;
    if (m === "system") el.removeAttribute("data-theme");
    else el.setAttribute("data-theme", m);
    try {
      if (m === "system") localStorage.removeItem("bw-theme");
      else localStorage.setItem("bw-theme", m);
    } catch {
      /* ignore */
    }
  }
  const next = nextMode(mode, sysDark);
  return (
    <button
      type="button"
      onClick={() => apply(nextMode(mode, systemDark()))}
      className="rounded border border-line px-2.5 py-1 text-xs text-muted hover:text-ink"
      aria-label={`Theme: ${mode}. Switch to ${next}`}
    >
      Theme: {mode}
    </button>
  );
}
