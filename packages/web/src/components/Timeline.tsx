import type { TimelineStep } from "@/lib/chain";
import { TxLink, fmtTime } from "./ui";

const MARK: Record<TimelineStep["state"], string> = {
  done: "bg-ink border-ink",
  now: "bg-surface border-ink ring-2 ring-focus/40",
  pending: "bg-surface border-line",
  skipped: "bg-sunken border-line",
};
const STATE_TEXT: Record<TimelineStep["state"], string> = { done: "done", now: "in progress", pending: "not yet", skipped: "skipped" };

export function Timeline({ steps }: { steps: TimelineStep[] }) {
  return (
    <ol className="mt-4 border-l border-line pl-0">
      {steps.map((s) => (
        <li key={s.key} className="relative ml-4 pb-5 pl-4 last:pb-0">
          <span className={`absolute -left-[1.4rem] top-1.5 h-3 w-3 rounded-full border-2 ${MARK[s.state]}`} aria-hidden />
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className={`font-medium ${s.state === "skipped" || s.state === "pending" ? "text-muted" : ""}`}>{s.label}</h3>
            <span className="sr-only">({STATE_TEXT[s.state]})</span>
            {s.state === "now" && <span className="text-xs font-medium text-ink">now</span>}
            {s.time ? <span className="tnum text-xs text-muted">{fmtTime(s.time)}</span> : null}
          </div>
          <p className="text-sm text-muted">{s.detail}</p>
          {s.txs.length > 0 && (
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-2 text-xs leading-5">
              {s.txs.slice(0, 8).map((t, i) => (
                <span key={`${t.hash}-${i}`}>
                  {t.label ? <span className="text-muted">{t.label} </span> : null}
                  <TxLink hash={t.hash} />
                </span>
              ))}
              {s.txs.length > 8 && <span className="text-muted">+{s.txs.length - 8} more</span>}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}
