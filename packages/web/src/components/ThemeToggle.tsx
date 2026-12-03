"use client";
import { useEffect, useState } from "react";

type Mode = "system" | "light" | "dark";
const NEXT: Record<Mode, Mode> = { system: "light", light: "dark", dark: "system" };

export function ThemeToggle() {
  const [mode, setMode] = useState<Mode>("system");
  useEffect(() => {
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
  return (
    <button
      type="button"
      onClick={() => apply(NEXT[mode])}
      className="rounded border border-line px-2.5 py-1 text-xs text-muted hover:text-ink"
      aria-label={`Theme: ${mode}. Switch to ${NEXT[mode]}`}
    >
      Theme: {mode}
    </button>
  );
}
