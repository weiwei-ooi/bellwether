// Harm-rate gauge: one axis 0..1, the Wilson 95% interval as a band, the point estimate as a marker.
import type { HarmRate } from "@/lib/stats";

export function HarmGauge({ h, pending }: { h: HarmRate | null; pending?: string }) {
  const W = 320;
  const pad = 12;
  const x = (v: number) => pad + v * (W - 2 * pad);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const desc = h
    ? `Harm rate ${h.rateText}, ${h.liable} of ${h.decided} ruled not as promised; Wilson 95% interval ${h.ciText.replace("-", " to ")}.`
    : pending ?? "No ruling yet.";
  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} 64`} className="h-auto w-full" role="img" aria-label={desc}>
        <line x1={x(0)} x2={x(1)} y1={26} y2={26} stroke="rgb(var(--line))" strokeWidth={2} strokeLinecap="round" />
        {h && (
          <>
            <rect x={x(h.lo)} y={18} width={Math.max(2, x(h.hi) - x(h.lo))} height={16} rx={4} fill="rgb(var(--liable) / 0.18)" stroke="rgb(var(--liable) / 0.55)" strokeWidth={1} />
            <line x1={x(h.rate)} x2={x(h.rate)} y1={10} y2={42} stroke="rgb(var(--surface))" strokeWidth={6} />
            <line x1={x(h.rate)} x2={x(h.rate)} y1={10} y2={42} stroke="rgb(var(--liable))" strokeWidth={3} strokeLinecap="round" />
          </>
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={44} y2={48} stroke="rgb(var(--muted))" strokeWidth={1} />
            <text x={x(t)} y={60} textAnchor={t === 0 ? "start" : t === 1 ? "end" : "middle"} fontSize={10} fill="rgb(var(--muted))" className="tnum">
              {t === 0 ? "0" : t === 1 ? "1" : t.toFixed(2)}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="sr-only">{desc}</figcaption>
    </figure>
  );
}
