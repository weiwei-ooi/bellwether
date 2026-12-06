"use client";
// Small UI primitives. Every link built from chain/ENS/IPFS data goes through a sanitizer first.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { arbiscanAddress, arbiscanTx, klerosCase } from "@/lib/config";
import { safeSourceUrl, shortAddr, shortHash } from "@/lib/safe";
import { clearCache } from "@/lib/cache";
import { FFWD_README_URL } from "@/lib/ffwd";

/** Sets the browser tab title for a page whose title is only known in the browser (/seller/?name=…, /epoch/?…, the
 *  404 page). Next.js commits the layout's static "Bellwether" title after hydration, which would overwrite a plain
 *  effect run once on mount, so this re-applies the title whenever <head> changes while the page is shown. A layout
 *  effect, so the observer is disconnected inside the commit that leaves the page (before the next page's title lands). */
export function useTabTitle(title: string) {
  useLayoutEffect(() => {
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    const obs = new MutationObserver(apply);
    obs.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => obs.disconnect();
  }, [title]);
}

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
export function FfwdNote({ mockArbitrator, className = "", headingLevel = 2, badge = true }: { mockArbitrator: string; className?: string; headingLevel?: 2 | 3; badge?: boolean }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <div role="note" className={`rounded-md border border-line bg-sunken p-3 text-sm ${className}`}>
      <H className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
        {badge && <Badge tone="neutral">Fast-forward (not Kleros)</Badge>}
        <span>A sped-up vault, ruled by a Claude juror bot instead of Kleros jurors</span>
      </H>
      <p className="mt-2 leading-relaxed">
        <strong className="font-medium">What is real:</strong> the test-USDC payments, the Chainlink random pick of which sales go to court, and the refunds are
        real transactions on the Arbitrum Sepolia testnet, as on the Kleros vaults.
      </p>
      <p className="mt-2 leading-relaxed">
        <strong className="font-medium">What is different:</strong> the judge. Instead of Kleros jurors, a Claude bot that we (the Bellwether team) run reads
        each case file and rules within seconds, under the same written policy the Kleros jurors get. On chain, the judge is a stand-in contract (
        <AddrLink address={mockArbitrator}>MockArbitrator</AddrLink>). The six answers sold here are prepared examples (three keep the promise, three
        deliberately do not), and the vault was set to audit every epoch (send it to the judge even when no buyer complains), so its demo run went through the whole loop in minutes (epoch 0, 3 Dec) instead of the hour or more that each real Kleros case
        takes on the testnet (a mainnet Kleros court usually takes days).      </p>
      <p className="mt-2 leading-relaxed">
        The real cases are on Kleros court 8. Nothing on this vault counts toward the home page&rsquo;s numbers or any ENS record.{" "}
        <a className="link" href={FFWD_README_URL} target="_blank" rel="noopener noreferrer">
          Technical details (GitHub)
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
/** Moves keyboard focus off a control that is about to unmount (an error box's Retry) to the nearest part of the page
 *  that stays: a section, a figure or <main>. Without it the browser drops focus to <body> and a keyboard or
 *  screen-reader user starts again at "Skip to content". A host that is not focusable gets tabindex=-1 until it loses
 *  focus. Returns the element focused (null if none). Tested with a stand-in element. */
export function parkFocus(from: HTMLElement | null): HTMLElement | null {
  const host = from?.parentElement?.closest<HTMLElement>("section, figure, main") ?? null;
  if (!host) return null;
  if (!host.hasAttribute("tabindex")) {
    host.setAttribute("tabindex", "-1");
    host.setAttribute("data-parked-focus", "");
    host.addEventListener(
      "blur",
      () => {
        host.removeAttribute("tabindex");
        host.removeAttribute("data-parked-focus");
      },
      { once: true },
    );
  }
  host.focus({ preventScroll: true });
  return host;
}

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
  // This box (and its Retry button) disappears while the read runs again: park keyboard focus first (see parkFocus).
  const retry = (e: MouseEvent<HTMLButtonElement>) => {
    parkFocus(e.currentTarget);
    onRetry?.();
  };
  return (
    <div role="alert" className="rounded-md border border-liable/50 bg-liable-soft p-4 text-sm">
      <p className="font-semibold text-liable-ink">Could not read {what}.</p>
      <p className="mt-1 break-words text-ink/80">{msg.slice(0, 300)}</p>
      {onRetry && hint && <p className="mt-1 text-muted">{hint}</p>}
      {onRetry && (
        <button type="button" onClick={retry} className="mt-3 rounded border border-line bg-surface px-3 py-1.5 font-medium hover:bg-sunken">
          Retry
        </button>
      )}
    </div>
  );
}

export type Async<T> = { status: "loading"; data?: undefined; error?: undefined } | { status: "ok"; data: T; error?: undefined } | { status: "error"; error: unknown; data?: undefined };

/** Runs `fn` on mount and when `deps` change; `retry` drops the cache (prefix) and runs again. A retry of the same read
 *  keeps the current answer on screen (with `reloading` true) until the new one arrives; a change of deps (another
 *  epoch, another address) never shows the old answer: it goes back to "loading". */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], cachePrefix = ""): Async<T> & { retry: () => void; reloading: boolean } {
  const [state, setState] = useState<Async<T>>({ status: "loading" });
  const [reloading, setReloading] = useState(false);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const lastDeps = useRef<unknown[] | null>(null);
  useEffect(() => {
    let alive = true;
    const sameRead = sameDeps(lastDeps.current, deps);
    lastDeps.current = deps;
    if (sameRead) setState((s) => (s.status === "ok" ? s : { status: "loading" }));
    else setState({ status: "loading" });
    setReloading(sameRead);
    fnRef
      .current()
      .then((data) => {
        if (!alive) return;
        setState({ status: "ok", data });
        setReloading(false);
      })
      .catch((error) => {
        if (!alive) return;
        console.warn(error);
        setState({ status: "error", error });
        setReloading(false);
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
  return { ...state, retry, reloading: reloading && state.status === "ok" };
}

/** True when a re-run of useAsync reads the same thing as the last run (a retry), not something new. Pure (tested). */
export function sameDeps(prev: readonly unknown[] | null, next: readonly unknown[]): boolean {
  return prev !== null && prev.length === next.length && prev.every((v, i) => Object.is(v, next[i]));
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

/** "12s ago" that keeps counting while the page stays open (re-renders every 5 s). Hover shows the exact time. */
export function Ago({ ms }: { ms: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(id);
  }, []);
  return <span title={new Date(ms).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC")}>{ago(ms)}</span>;
}
