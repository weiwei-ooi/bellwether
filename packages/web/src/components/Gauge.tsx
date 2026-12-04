// Harm-rate gauge: one axis 0..1, the Wilson 95% interval as a band (its ends labelled), the point estimate as a
// marker. A clean result (0 liable) is drawn in ink, not in the liable colour. The numbers are in the visible text
// next to it and in the caption, so the drawing itself is hidden from screen readers.
import type { HarmRate } from "@/lib/stats";
import { bpsCeil, bpsFloor } from "@/lib/stats";

export function HarmGauge({ h, caption }: { h: HarmRate | null; caption?: React.ReactNode }) {
  const W = 320;
  const pad = 14;
  const x = (v: number) => pad + v * (W - 2 * pad);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const bad = !!h && h.liable > 0;
  const mark = bad ? "rgb(var(--liable))" : "rgb(var(--ink))";
  const band = bad ? "rgb(var(--liable) / 0.14)" : "rgb(var(--muted) / 0.15)";
  const bandEdge = bad ? "rgb(var(--liable) / 0.55)" : "rgb(var(--muted) / 0.5)";
  const lo = h ? x(h.lo) : 0;
  const hi = h ? x(h.hi) : 0;
  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} 80`} className="h-auto w-full max-w-sm" aria-hidden focusable="false">
        <line x1={x(0)} x2={x(1)} y1={38} y2={38} stroke="rgb(var(--line))" strokeWidth={2} strokeLinecap="round" />
        {h && (
          <>
            <rect x={lo} y={30} width={Math.max(2, hi - lo)} height={16} rx={4} fill={band} stroke={bandEdge} strokeWidth={1} />
            <text x={lo} y={22} textAnchor={lo < pad + 12 ? "start" : "middle"} fontSize={11} fill="rgb(var(--muted))" className="tnum">
              {bpsFloor(h.ciLowBps)}
            </text>
            <text x={hi} y={22} textAnchor={hi > W - pad - 12 ? "end" : "middle"} fontSize={11} fill="rgb(var(--muted))" className="tnum">
              {bpsCeil(h.ciHighBps)}
            </text>
            <line x1={x(h.rate)} x2={x(h.rate)} y1={26} y2={50} stroke="rgb(var(--surface))" strokeWidth={6} />
            <line x1={x(h.rate)} x2={x(h.rate)} y1={26} y2={50} stroke={mark} strokeWidth={3} strokeLinecap="round" />
          </>
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={56} y2={60} stroke="rgb(var(--muted))" strokeWidth={1} />
            <text x={x(t)} y={74} textAnchor={t === 0 ? "start" : t === 1 ? "end" : "middle"} fontSize={11} fill="rgb(var(--muted))" className="tnum">
              {t === 0 ? "0" : t === 1 ? "1" : t.toFixed(2)}
            </text>
          </g>
        ))}
      </svg>
      {caption && <figcaption className="mt-1 text-xs text-muted">{caption}</figcaption>}
    </figure>
  );
}
