"use client";
import Link from "next/link";
import { totals, isRuled, type EpochSummary, type Totals, type VaultSummary } from "@/lib/chain";
import { namesByVault } from "@/lib/ens";
import { SITE, arbiscanEvents, epochHref, sellerHref } from "@/lib/config";
import { formatUsdc, harmRate, percentText } from "@/lib/stats";
import { Badge, ErrorBox, Eyebrow, Skeleton, SourceLink, Stat, useAsync } from "./ui";

export function Home() {
  const t = useAsync(() => totals(), []);
  const names = useAsync(() => namesByVault(SITE.sellers), []);
  return (
    <div>
      <section className="max-w-3xl">
        <Eyebrow>Bellwether · live on Arbitrum Sepolia</Eyebrow>
        <h1 className="mt-3 text-balance font-serif text-3xl leading-tight sm:text-5xl sm:leading-[1.1]">
          Kleros rules on a random handful of an agent&rsquo;s sales; every buyer gets refunded the share the court found bad, including the ones who never complained.
        </h1>
      </section>

      <section aria-labelledby="ctr-h" className="mt-10">
        <h2 id="ctr-h" className="sr-only">
          Live counters
        </h2>
        {t.status === "error" ? (
          <ErrorBox error={t.error} onRetry={t.retry} />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-x-6 gap-y-6 md:grid-cols-4">
              <Counter label="Sales covered by a ruling" value={t.data?.salesCovered} sub="in epochs the court has ruled" />
              <Counter label="Cases ruled" value={t.data?.casesRuled} sub="Kleros court 8, real jurors" />
              <Counter label="Wallets refunded" value={t.data?.walletsRefunded} sub={t.data ? `in ${t.data.refundTxs} transactions` : undefined} />
              <Counter label="USDC refunded" value={t.data ? formatUsdc(t.data.refunded) : undefined} sub="pushed to buyers from the holdback" />
            </div>
            <p className="mt-3 text-xs text-muted">
              Summed from the vaults&rsquo; event logs:{" "}
              {SITE.vaults.map((v, i) => (
                <span key={v.address}>
                  {i > 0 && " · "}
                  <SourceLink href={arbiscanEvents(v.address)}>vault {v.key}</SourceLink>
                </span>
              ))}
            </p>
          </>
        )}
      </section>

      <section aria-labelledby="steps-h" className="mt-14">
        <h2 id="steps-h" className="font-serif text-2xl">
          Three steps
        </h2>
        <ol className="mt-4 grid gap-6 md:grid-cols-3">
          {[
            ["Pay", "Buyer agents pay per call over x402. The USDC goes into the seller's vault, not the seller's wallet, and is held for a while after the epoch closes."],
            ["Sample", "If a buyer claims, or the audit lottery picks the epoch, Chainlink VRF draws k sales. Each becomes a Kleros case: did this answer keep the seller's promise?"],
            ["Refund", "The share ruled not as promised is the harm rate. Every buyer in the epoch gets that share of what they paid back, from the holdback. Nobody has to complain."],
          ].map(([h, p], i) => (
            <li key={h} className="border-t border-line pt-3">
              <p className="tnum text-sm text-muted">{i + 1}</p>
              <h3 className="font-serif text-xl">{h}</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">{p}</p>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-sm">
          <Link href="/mechanism/" className="link">
            Why it works, and its limits
          </Link>
        </p>
      </section>

      <section aria-labelledby="cls-h" className="mt-14">
        <h2 id="cls-h" className="font-serif text-2xl">
          Classes
        </h2>
        <p className="mt-1 text-sm text-muted">Each card is one epoch of one seller&rsquo;s vault, newest first.</p>
        {t.status === "loading" ? (
          <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-44" />
            ))}
          </div>
        ) : t.status === "ok" ? (
          <Cards t={t.data} names={names.data ?? new Map()} />
        ) : (
          <p className="mt-4 text-sm text-muted">The classes appear once the vaults can be read (see the retry above).</p>
        )}
      </section>
    </div>
  );
}

function Counter({ label, value, sub }: { label: string; value: number | string | undefined; sub?: string }) {
  return <Stat label={label} value={value === undefined ? <Skeleton className="h-8 w-20" /> : value} sub={sub} />;
}

function Cards({ t, names }: { t: Totals; names: Map<string, string> }) {
  const items: { v: VaultSummary; e: EpochSummary }[] = [];
  for (const v of t.vaults) for (const e of v.epochs) if (e.sales > 0) items.push({ v, e });
  items.sort((a, b) => (b.e.openedAt || 0) - (a.e.openedAt || 0));
  if (!items.length) return <p className="mt-4 text-muted">No sales yet.</p>;
  return (
    <ul className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
      {items.map(({ v, e }) => {
        const ens = names.get(v.address.toLowerCase());
        const ruled = isRuled(e.status) && e.decided > 0;
        const h = ruled ? harmRate(e.liable, e.decided) : null;
        const origin = e.claimant ? "buyer claim" : e.audited ? "random audit" : e.wordSet ? "no court" : null;
        return (
          <li key={`${v.address}-${e.n}`} className="flex flex-col rounded-lg border border-line bg-surface p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-[0.12em] text-muted">
                  {v.key === "smoke" ? "smoke test" : `vault ${v.key ?? "?"}`} · epoch {e.n}
                </p>
                <h3 className="mt-1 truncate font-serif text-xl">{v.sellerName}</h3>
                {ens && (
                  <Link href={sellerHref(ens)} className="link text-sm text-muted">
                    {ens}
                  </Link>
                )}
              </div>
              <StatusBadge e={e} />
            </div>
            <dl className="tnum mt-4 grid grid-cols-3 gap-2 text-sm">
              <div>
                <dt className="text-xs text-muted">sales</dt>
                <dd className="font-serif text-2xl">{e.sales}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">sampled</dt>
                <dd className="font-serif text-2xl">{e.court.primary || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">liable</dt>
                <dd className={`font-serif text-2xl ${h && h.liable > 0 ? "text-liable-ink" : ""}`}>{h ? `${h.liable}/${h.decided}` : "—"}</dd>
              </div>
            </dl>
            <p className="mt-3 text-sm text-muted">
              {ruled && e.liable > 0
                ? `Every buyer refunded ${percentText(e.liable, e.decided)}.`
                : ruled
                  ? "All sampled sales as promised: no refunds."
                  : e.status === "InCourt"
                    ? "In court now."
                    : e.status === "Open"
                      ? "Open: taking sales."
                      : "Holdback: waiting for a claim or the audit lottery."}
              {origin ? ` Origin: ${origin}.` : ""}
            </p>
            <Link href={epochHref(v.address, e.n)} className="mt-auto pt-4 text-sm font-medium underline underline-offset-4">
              Open the epoch<span className="sr-only">: {v.sellerName}, vault {v.key}, epoch {e.n}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function StatusBadge({ e }: { e: EpochSummary }) {
  if (e.status === "InCourt") return <Badge tone="pending">In court</Badge>;
  if (isRuled(e.status) && e.decided > 0) return e.liable > 0 ? <Badge tone="refund">Refunded</Badge> : <Badge tone="neutral">Ruled</Badge>;
  return <Badge tone="pending">{e.status}</Badge>;
}
