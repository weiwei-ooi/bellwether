"use client";
// Small UI primitives. Every link built from chain/ENS/IPFS data goes through a sanitizer first.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { arbiscanAddress, arbiscanTx, klerosCase } from "@/lib/config";
import { safeSourceUrl, shortAddr, shortHash } from "@/lib/safe";
import { clearCache } from "@/lib/cache";
import { FFWD_README_URL } from "@/lib/ffwd";

/** External "source" link: only http(s) to the expected hosts; otherwise the label renders as plain text. */
export function SourceLink({ href, children, className = "", title }: { href: string | null | undefined; children: ReactNode; className?: string; title?: string }) {
  const safe = safeSourceUrl(href);
  if (!safe) return <span className={className}>{children}</span>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" className={`link ${className}`} title={title}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function TxLink({ hash, children, className }: { hash: string; children?: ReactNode; className?: string }) {
  return (
    <SourceLink href={arbiscanTx(hash)} className={`font-mono ${className ?? ""}`} title={hash}>
      {children ?? shortHash(hash)}
    </SourceLink>
  );
}

export function AddrLink({ address, children, className }: { address: string; children?: ReactNode; className?: string }) {
  return (
    <SourceLink href={arbiscanAddress(address)} className={`font-mono ${className ?? ""}`} title={address}>
      {children ?? shortAddr(address)}
    </SourceLink>
  );
}

export function CaseLink({ id, children, className }: { id: string; children?: ReactNode; className?: string }) {
  return (
    <SourceLink href={klerosCase(id)} className={className}>
      {children ?? `case #${id}`}
    </SourceLink>
  );
}

/** The fast-forward demo label and why it exists. Shown wherever the demo vault appears. */
export function FfwdNote({ mockArbitrator, className = "", headingLevel = 2 }: { mockArbitrator: string; className?: string; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <div role="note" className={`rounded-md border border-line bg-sunken p-3 text-sm ${className}`}>
      <H className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
        <Badge tone="neutral">Fast-forward (not Kleros)</Badge>
        <span>A demo vault, ruled by a Claude juror bot</span>
      </H>
      <p className="mt-2 leading-relaxed">
        This vault&rsquo;s arbitrator is a <AddrLink address={mockArbitrator}>MockArbitrator</AddrLink> contract. A Claude juror bot reads each case file
        and rules under the same policy the Kleros jurors get, so the whole loop (sales, audit, sample, case files, rulings, refunds) can be watched in
        minutes instead of a Kleros court&rsquo;s days. The real cases are on Kleros court 8. Nothing on this vault counts toward the home page&rsquo;s
        numbers or any ENS record.{" "}
        <a className="link" href={FFWD_README_URL} target="_blank" rel="noopener noreferrer">
          How the demo works
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </p>
    </div>
  );
}

export function Skeleton({ className = "", label }: { className?: string; label?: string }) {
  // A span (display:block), so it may sit inside <p> without breaking the HTML (and hydration).
  return <span className={`skeleton block ${className}`} aria-hidden={label ? undefined : true} role={label ? "status" : undefined} aria-label={label} />;
}

export function LoadingBlock({ label = "Reading the chain" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <p className="flex min-w-0 items-center gap-2 text-sm text-muted">
        <span className="skeleton inline-block h-2 w-2 shrink-0 rounded-full !bg-muted" aria-hidden />
        <span className="truncate">{label}…</span>
      </p>
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

/** Placeholder dot grid: gray "paid" rings in the grid's own template, so the first frame already looks like the epoch. */
export function DotSkeleton({ count = 120, compact = false }: { count?: number; compact?: boolean }) {
  return (
    <ul
      aria-hidden
      className={`grid list-none p-0 ${compact ? "gap-1" : "gap-1.5"}`}
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${compact ? 10 : 18}px, 1fr))` }}
    >
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className={`dot-wrap ${compact ? "p-[1px]" : "p-[2px]"} opacity-60`}>
          <span className="dot" />
        </li>
      ))}
    </ul>
  );
}

/** The epoch page while it loads, laid out like the real page (header, grid card, two aside cards). */
export function EpochSkeleton({ label }: { label: string }) {
  return (
    <div>
      <p role="status" aria-live="polite" className="flex min-w-0 items-center gap-2 text-xs text-muted">
        <span className="skeleton inline-block h-2 w-2 shrink-0 rounded-full !bg-muted" aria-hidden />
        <span className="truncate">{label}…</span>
      </p>
      <div className="mt-4 max-w-3xl space-y-3" aria-hidden>
        <Skeleton className="h-3 w-48" />
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="h-5 w-1/2" />
      </div>
      <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr),22rem]" aria-hidden>
        <div className="rounded-lg border border-line bg-surface p-4">
          <Skeleton className="mb-4 h-6 w-3/4" />
          <DotSkeleton />
        </div>
        <div className="space-y-6">
          <Skeleton className="h-56 w-full rounded-lg" />
          <Skeleton className="h-44 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}

/** A failed read. The rate-limit hint shows only with a Retry button: a bad link or a non-vault address is not fixed by
 *  retrying, so those callers pass no onRetry (or hint={null}). */
export function ErrorBox({
  error,
  onRetry,
  what = "the chain",
  hint = "Public RPCs rate-limit; a retry usually works.",
}: {
  error: unknown;
  onRetry?: () => void;
  what?: string;
  hint?: string | null;
}) {
  const msg = error instanceof Error ? error.message.split("\n")[0] : String(error);
  return (
    <div role="alert" className="rounded-md border border-liable/50 bg-liable-soft p-4 text-sm">
      <p className="font-semibold text-liable-ink">Could not read {what}.</p>
      <p className="mt-1 break-words text-ink/80">{msg.slice(0, 300)}</p>
      {onRetry && hint && <p className="mt-1 text-muted">{hint}</p>}
      {onRetry && (
        <button type="button" onClick={onRetry} className="mt-3 rounded border border-line bg-surface px-3 py-1.5 font-medium hover:bg-sunken">
          Retry
        </button>
      )}
    </div>
  );
}

export type Async<T> = { status: "loading"; data?: undefined; error?: undefined } | { status: "ok"; data: T; error?: undefined } | { status: "error"; error: unknown; data?: undefined };

/** Runs `fn` on mount and when `deps` change; `retry` drops the cache (prefix) and runs again. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], cachePrefix = ""): Async<T> & { retry: () => void } {
  const [state, setState] = useState<Async<T>>({ status: "loading" });
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    fnRef
      .current()
      .then((data) => alive && setState({ status: "ok", data }))
      .catch((error) => {
        if (!alive) return;
        console.warn(error);
        setState({ status: "error", error });
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const retry = useCallback(() => {
    clearCache(cachePrefix);
    setTick((t) => t + 1);
  }, [cachePrefix]);
  return { ...state, retry };
}

export function Badge({ tone, children }: { tone: "liable" | "refund" | "neutral" | "pending"; children: ReactNode }) {
  const cls =
    tone === "liable"
      ? "border-liable/60 bg-liable-soft text-liable-ink"
      : tone === "refund"
        ? "border-refund/60 bg-refund-soft text-refund-ink"
        : tone === "pending"
          ? "border-line bg-sunken text-muted"
          : "border-line bg-surface text-ink";
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}>{children}</span>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{children}</p>;
}

export function Stat({ label, value, sub, href, tone }: { label: string; value: ReactNode; sub?: ReactNode; href?: string | null; tone?: "refund" }) {
  return (
    <div className="min-w-0 border-t border-line pt-3">
      <p className="text-xs uppercase tracking-[0.12em] text-muted">{label}</p>
      <p className={`tnum mt-1 font-serif text-3xl leading-tight ${tone === "refund" ? "text-refund-ink" : ""}`}>{href ? <SourceLink href={href}>{value}</SourceLink> : value}</p>
      {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
    </div>
  );
}

export function fmtTime(t: number | null | undefined): string {
  if (!t) return "";
  const d = new Date(t * 1000);
  return d.toISOString().replace("T", " ").replace(/:\d\d\.\d{3}Z$/, " UTC");
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}
