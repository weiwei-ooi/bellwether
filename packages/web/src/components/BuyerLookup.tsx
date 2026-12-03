"use client";
// Paste an address, no wallet: sums the Refund events paid to it across every Bellwether vault.
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { buyerReport, type BuyerReport } from "@/lib/chain";
import { epochHref } from "@/lib/config";
import { formatUsdc } from "@/lib/stats";
import { ErrorBox, LoadingBlock, TxLink, useAsync } from "./ui";

export function BuyerLookup() {
  const id = useId();
  const [input, setInput] = useState("");
  const [addr, setAddr] = useState<Address | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("address");
      if (q && isAddress(q)) {
        setInput(q);
        setAddr(getAddress(q));
      }
    } catch {
      /* ignore */
    }
  }, []);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const v = input.trim();
    if (!isAddress(v, { strict: false })) {
      setErr("That is not an address: 0x followed by 40 hex characters.");
      return;
    }
    setErr(null);
    const a = getAddress(v);
    setAddr(a);
    try {
      const u = new URL(window.location.href);
      u.searchParams.set("address", a);
      window.history.replaceState(null, "", u.toString());
    } catch {
      /* ignore */
    }
  }

  return (
    <div className="max-w-3xl">
      <h1 className="font-serif text-3xl sm:text-4xl">Were you refunded?</h1>
      <p className="mt-2 text-muted">Paste a buyer address. No wallet connection: this only reads the vaults&rsquo; public Refund events.</p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-2 sm:flex-row" noValidate>
        <label htmlFor={`${id}-a`} className="sr-only">
          Buyer address
        </label>
        <input
          id={`${id}-a`}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="0x…"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={err ? true : undefined}
          aria-describedby={err ? `${id}-err` : undefined}
          className="min-w-0 flex-1 rounded border border-line bg-surface px-3 py-2 font-mono text-sm"
        />
        <button type="submit" className="rounded bg-ink px-4 py-2 text-sm font-medium text-bg hover:opacity-90">
          Look up
        </button>
      </form>
      {err && (
        <p id={`${id}-err`} role="alert" className="mt-2 text-sm text-liable-ink">
          {err}
        </p>
      )}
      <div className="mt-8">{addr && <Result addr={addr} />}</div>
    </div>
  );
}

function Result({ addr }: { addr: Address }) {
  const r = useAsync(() => buyerReport(addr), [addr]);
  if (r.status === "loading") return <LoadingBlock label="Reading Refund events" />;
  if (r.status === "error") return <ErrorBox error={r.error} onRetry={r.retry} />;
  return <Report addr={addr} r={r.data} />;
}

function Report({ addr, r }: { addr: Address; r: BuyerReport }) {
  const total = r.refunds.reduce((a, x) => a + x.amount, 0n);
  const classes = new Set(r.refunds.filter((x) => x.amount > 0n).map((x) => `${x.vault}:${x.epoch}`));
  const claimed = new Set(r.claims.map((c) => `${c.vault}:${c.epoch}`));
  const complainedInRefunded = [...classes].filter((c) => claimed.has(c)).length;
  const owed = r.refunds.filter((x) => !x.pushed);
  return (
    <section aria-live="polite">
      {total > 0n ? (
        <p className="font-serif text-2xl leading-snug sm:text-3xl">
          You were refunded <span className="tnum text-refund-ink">${formatUsdc(total)}</span> from {classes.size} class{classes.size === 1 ? "" : "es"}.{" "}
          {complainedInRefunded === 0 ? "You never complained." : `You opened the claim in ${complainedInRefunded} of them.`}
        </p>
      ) : r.purchases.length ? (
        <p className="font-serif text-2xl">No refunds yet for this address: its classes were found as promised or are not ruled yet.</p>
      ) : (
        <p className="font-serif text-2xl">This address has not bought from a Bellwether vault.</p>
      )}
      <p className="tnum mt-2 text-sm text-muted">
        {r.purchases.length} purchase{r.purchases.length === 1 ? "" : "s"} · {r.refunds.length} refund{r.refunds.length === 1 ? "" : "s"}
        {owed.length ? ` · ${owed.length} credited to claim (the push failed)` : ""} · <span className="break-all font-mono">{addr}</span>
      </p>
      {r.refunds.length > 0 && (
        <ul className="mt-6 divide-y divide-line rounded-lg border border-line bg-surface">
          {r.refunds.map((x) => (
            <li key={`${x.txHash}-${x.index}`} className="tnum flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm">
              <span>
                {x.sellerName} ·{" "}
                <Link href={epochHref(x.vault, x.epoch)} className="link">
                  epoch {x.epoch}
                </Link>{" "}
                · sale {x.index + 1}
              </span>
              <span>
                {formatUsdc(x.amount)} USDC · <TxLink hash={x.txHash} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
