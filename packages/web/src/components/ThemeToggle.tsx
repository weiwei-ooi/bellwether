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
