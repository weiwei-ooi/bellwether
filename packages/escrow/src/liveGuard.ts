// Guard for every real-network send made by scripts/live.ts and scripts/deploy.ts (the run: docs/showcase.md, escrow rail section): Wei Wei's go (ESCROW_LIVE=go,
// spec §11) and never inside class D's window, so the escrow class shares no block range or funding key with it.
import type { EscrowNet } from "./config.js";

/** Class D (vault A epoch 2): Sat 5 Dec 2026, 12:00 to 15:30 UTC (rehearsal, funding, sales, court, publish). */
export const CLASS_D_WINDOW = [Date.parse("2026-12-05T12:00:00Z"), Date.parse("2026-12-05T15:30:00Z")] as const;

export const inClassDWindow = (now: number) => now >= CLASS_D_WINDOW[0] && now < CLASS_D_WINDOW[1];

/** Why a send must be refused, or null when it may go. A fork always may. */
export function liveSendRefusal(net: Pick<EscrowNet, "isFork">, what: string, env: Record<string, string | undefined> = process.env, now = Date.now()): string | null {
  if (net.isFork) return null;
  if (env.ESCROW_LIVE !== "go") return `${what} refused: set ESCROW_LIVE=go only after Wei Wei's go (spec §11). Nothing was sent.`;
  if (inClassDWindow(now)) return `${what} refused: inside class D's window (Sat 5 Dec 12:00-15:30 UTC). Nothing was sent.`;
  return null;
}
