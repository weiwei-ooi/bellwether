import type { TimelineStep } from "@/lib/chain";
import { durationText, spanText } from "@/lib/epochText";
import { TxLink, fmtTime } from "./ui";

const MARK: Record<TimelineStep["state"], string> = {
  done: "bg-ink border-ink",
  now: "bg-surface border-ink ring-2 ring-focus/40",
  pending: "bg-surface border-line",
  skipped: "bg-sunken border-line",
};
const STATE_TEXT: Record<TimelineStep["state"], string> = { done: "done", now: "in progress", pending: "not yet", skipped: "skipped" };
const SHOWN = 2;

/** "Epoch closed 19:12 UTC → every buyer refunded 2 h 9 min later", from the close and distributed steps. */
export function timelineSummary(steps: TimelineStep[], refunds: boolean): string | null {
  const close = steps.find((s) => s.key === "close" && s.state === "done" && s.time);
  if (!close?.time) return null;
  const dist = steps.find((s) => s.key === "distributed" && s.state === "done" && s.time);
  const ruled = steps.find((s) => s.key === "ruled" && s.state === "done" && s.time);
  const closed = `Epoch closed ${fmtTime(close.time)}`;
  if (dist?.time && refunds) return `${closed} → every buyer refunded ${spanText(close.time, dist.time)} later`;
  if (ruled?.time) return `${closed} → ruled ${spanText(close.time, ruled.time)} later`;
  return null;
}

export function Timeline({ steps, refunds }: { steps: TimelineStep[]; refunds: boolean }) {
  const summary = timelineSummary(steps, refunds);
  let prev: number | null = null;
  return (
    <>
      {summary && <p className="tnum mt-2 font-serif text-lg">{summary}</p>}
      <ol className="mt-4 border-l border-line pl-0">
        {steps.map((s) => {
          const rel = s.time && prev ? durationText(prev, s.time) : null;
          if (s.time) prev = prev === null ? s.time : Math.max(prev, s.time);
          return (
            <li key={s.key} className="relative ml-4 pb-4 pl-4 last:pb-0">
              <span className={`absolute -left-[1.4rem] top-1.5 h-3 w-3 rounded-full border-2 ${MARK[s.state]}`} aria-hidden />
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className={`font-medium ${s.state === "skipped" || s.state === "pending" ? "text-muted" : ""}`}>{s.label}</h3>
                <span className="sr-only">({STATE_TEXT[s.state]})</span>
                {s.state === "now" && <span className="text-xs font-medium text-ink">{s.key === "sales" && s.time ? "open since" : "now"}</span>}
                {s.time ? (
                  <span className="tnum text-xs text-muted">
                    {fmtTime(s.time)}
                    {rel && <span className="ml-2 text-ink">{rel}</span>}
                  </span>
                ) : null}
              </div>
              <p className="text-sm text-muted">{s.detail}</p>
              {s.txs.length > 0 && (
                <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs leading-5">
                  {s.txs.slice(0, SHOWN).map((t, i) => (
                    <span key={`${t.hash}-${i}`}>
                      {t.label ? <span className="text-muted">{t.label} </span> : null}
                      <TxLink hash={t.hash} />
                    </span>
                  ))}
                  {s.txs.length > SHOWN && (
                    <details className="group">
                      <summary className="cursor-pointer text-muted underline underline-offset-2">+{s.txs.length - SHOWN} more</summary>
                      <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                        {s.txs.slice(SHOWN).map((t, i) => (
                          <span key={`${t.hash}-m${i}`}>
                            {t.label ? <span className="text-muted">{t.label} </span> : null}
                            <TxLink hash={t.hash} />
                          </span>
                        ))}
                      </span>
                    </details>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
