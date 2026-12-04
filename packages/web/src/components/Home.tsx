"use client";
import Link from "next/link";
import { epochKey, loadEpoch, totals, vaultSummary, type EpochSummary, type Totals, type VaultSummary } from "@/lib/chain";
import { namesByVault } from "@/lib/ens";
import { FFWD, FFWD_LABEL, SITE, WATCHDOG, arbiscanEvents, displaySellerName, epochHref, sellerHref, vaultLabel, type FfwdVault } from "@/lib/config";
import { pickFeatured, watchdogClaimNote } from "@/lib/watchdog";
import { conversionTotals, formatEth } from "@/lib/uniswap";
import { badgeOf, cardText, epochPhase, failSafeCard, hasCourt, isFailSafe, originText, type Outcome, type Origin, type Phase } from "@/lib/epochText";
import { formatUsdc, percentText } from "@/lib/stats";
import { DotGrid } from "./DotGrid";
import { Badge, DotSkeleton, ErrorBox, Eyebrow, FfwdNote, Skeleton, SourceLink, Stat, useAsync } from "./ui";

const originOf = (e: EpochSummary): Origin => (e.claimant ? "claim" : e.audited ? "audit" : e.wordSet ? "none" : "pending");
const phaseOf = (e: EpochSummary): Phase => epochPhase(e, originOf(e));

type Item = { v: VaultSummary; e: EpochSummary; phase: Phase };

/** Final audit: the fail-safe (or lapsed) outcome of a finalized epoch, from totals(); null for a court measurement. */
const failSafeOf = (t: Totals, v: { address: string }, n: number): Exclude<Outcome, "court"> | null => {
  const o = t.outcomes?.get(epochKey(v.address, n));
  return isFailSafe(o) ? o : null;
};

/** The epoch the hero shows (src/lib/watchdog.ts pickFeatured): a pinned epoch if the build set one, else the latest
 *  refunded epoch whose claim the watchdog agent opened (a published watchdog note exists for it), else the refunded
 *  epoch with the most sales. */
function featured(t: Totals): Item | null {
  const all: (Item & { vault: string; n: number; claimant: string | null; refunded: boolean; closedAt: number; sales: number; smoke: boolean })[] = [];
  for (const v of t.vaults)
    for (const e of v.epochs)
      if (e.sales > 0) {
        const phase = phaseOf(e);
        // Final audit: a fail-safe epoch is never the hero's "Kleros judged" example (unless the build pins it).
        all.push({ v, e, phase, vault: v.address, n: e.n, claimant: e.claimant, refunded: (phase === "refunded" || phase === "distributing") && !failSafeOf(t, v, e.n), closedAt: e.closedAt, sales: e.sales, smoke: v.key === "smoke" });
      }
  return pickFeatured(all, WATCHDOG, SITE.featured);
}

/** One line on the Uniswap layer, read live (hidden if nothing was converted or the read fails). */
function UniswapLine() {
  const u = useAsync(() => conversionTotals(), [], "uni:");
  if (u.status !== "ok" || u.data.converted === 0) return null;
  const d = u.data;
  return (
    <p className="mt-2 text-sm text-muted">
      Refunds arrive in USDC; {d.converted} of them ({d.wallets} wallet{d.wallets === 1 ? "" : "s"}) were then taken in ETH through a Uniswap v4 pool, {formatUsdc(d.usdcIn)} USDC
      to {formatEth(d.ethOut)} ETH, gasless for the buyer.{" "}
      <Link href="/mechanism/#uniswap" className="link">
        How
      </Link>
    </p>
  );
}

export function Home() {
  const t = useAsync(() => totals(), []);
  const names = useAsync(() => namesByVault(SITE.sellers), []);
  return (
    <div>
      <section className="grid gap-8 lg:grid-cols-[minmax(0,1.25fr),minmax(0,1fr)] lg:items-center">
        <div>
          <Eyebrow>Bellwether · live on Arbitrum Sepolia testnet · test USDC</Eyebrow>
          <h1 className="mt-3 text-balance font-serif text-3xl leading-tight sm:text-4xl lg:text-[2.4rem] lg:leading-[1.15]">
            Kleros rules on a random handful of an agent&rsquo;s sales; every buyer gets refunded the share the court found bad,{" "}
            <span className="text-refund-ink">including the ones who never complained.</span>
          </h1>
        </div>
        {t.status !== "error" && <HeroFigure t={t.data} />}
      </section>

      <section aria-labelledby="ctr-h" className="mt-12">
        <h2 id="ctr-h" className="sr-only">
          Live counters
        </h2>
        {t.status === "error" ? (
          <ErrorBox error={t.error} onRetry={t.retry} />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-x-6 gap-y-6 md:grid-cols-4">
              <Counter label="Wallets refunded" value={t.data?.walletsRefunded} sub={t.data ? `${t.data.neverComplained} never complained (test wallets)` : undefined} tone="refund" />
              <Counter label="USDC refunded" value={t.data ? formatUsdc(t.data.refunded) : undefined} sub={t.data ? `from the holdback, in ${t.data.refundTxs} txs` : undefined} tone="refund" />
              <Counter label="Cases ruled" value={t.data?.casesRuled} sub="real Kleros testnet cases, court 8; one AI juror cast every vote" />
              <Counter label="Sales covered by a ruling" value={t.data?.salesCovered} sub="in epochs with a final harm rate" />
            </div>
            <p className="mt-3 text-xs text-muted">
              Summed from the vaults&rsquo; event logs:{" "}
              {SITE.vaults.map((v, i) => (
                <span key={v.address}>
                  {i > 0 && " · "}
                  <SourceLink href={arbiscanEvents(v.address)}>{vaultLabel(v.key)}</SourceLink>
                </span>
              ))}
            </p>
            <UniswapLine />
          </>
        )}
      </section>

      <section aria-labelledby="steps-h" className="mt-14">
        <h2 id="steps-h" className="font-serif text-2xl">
          Three steps
        </h2>
        <ol className="mt-4 grid gap-6 md:grid-cols-3">
          {[
            ["Pay", "Buyer agents pay per call over x402 (a web payment standard), in USDC. Sales are grouped into epochs (fixed sales windows). The money goes into the seller's vault, not the seller's wallet, and stays there for a while after the epoch closes: the holdback."],
            ["Sample", "If a buyer claims, or the audit lottery picks the epoch, Chainlink VRF picks a few of its sales at random. Each becomes a Kleros case: did this answer keep the seller's promise?"],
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
          Refund classes
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          A class is everyone who bought from one seller in one epoch. As in a class action, one court ruling covers the whole class: every buyer in it gets the
          same share back. Each card is one class; refunded classes first, then the ones in court.
        </p>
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

      {FFWD.vaults.map((v) => (
        <FfwdSection key={v.address} v={v} />
      ))}
    </div>
  );
}

/** The fast-forward demo vault (NOT Kleros), apart from the classes and the counters above. */
function FfwdSection({ v }: { v: FfwdVault }) {
  const sum = useAsync(() => vaultSummary(v.address), [v.address]);
  const epochs = sum.status === "ok" ? sum.data.epochs.filter((e) => e.sales > 0) : [];
  return (
    <section aria-labelledby="ffwd-h" className="mt-14">
      <h2 id="ffwd-h" className="font-serif text-2xl">
        {FFWD_LABEL}: the whole loop in minutes
      </h2>
      <FfwdNote className="mt-4 max-w-3xl" mockArbitrator={v.mockArbitrator} headingLevel={3} />
      {sum.status === "loading" ? (
        <Skeleton className="mt-4 h-6 w-2/3" />
      ) : sum.status === "error" ? (
        <ErrorBox error={sum.error} onRetry={sum.retry} what="the fast-forward vault" />
      ) : epochs.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No sales on the fast-forward vault yet.</p>
      ) : (
        <ul className="mt-4 space-y-2 text-sm">
          {epochs.map((e) => {
            const phase = phaseOf(e);
            const text =
              phase === "refunded" || phase === "distributing"
                ? `${e.liable} of ${e.decided} ruled not as promised by the Claude juror; every buyer ${phase === "refunded" ? "was" : "is being"} refunded ${percentText(e.liable, e.decided)}`
                : cardText(phase, { liable: e.liable, decided: e.decided, sales: e.sales, sampled: e.court.primary, refundedSales: e.distributeCursor }).replace(/\.$/, "");
            return (
              <li key={e.n} className="tnum">
                <span className="font-medium">
                  {displaySellerName(v.sellerName)} (demo vault), epoch {e.n}:
                </span>{" "}
                {e.sales} sale{e.sales === 1 ? "" : "s"}, {text}.{" "}
                <Link href={epochHref(v.address, e.n)} className="link whitespace-nowrap font-medium">
                  Open the demo epoch<span className="sr-only">: fast-forward vault, epoch {e.n}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Counter({ label, value, sub, href, tone }: { label: string; value: number | string | undefined; sub?: string; href?: string | null; tone?: "refund" }) {
  return <Stat label={label} value={value === undefined ? <Skeleton className="h-8 w-20" /> : value} sub={sub} href={value === undefined ? null : href} tone={tone} />;
}

/** The mechanism in one picture: the featured epoch's real dot grid, compact, with live numbers. */
function HeroFigure({ t }: { t: Totals | undefined }) {
  const f = t ? featured(t) : null;
  const ep = useAsync(() => (f ? loadEpoch(f.v.address, f.e.n) : Promise.resolve(null)), [f?.v.address ?? "", f?.e.n ?? -1]);
  if (t && !f) return null;
  const r = f && t ? t.byEpoch.get(epochKey(f.v.address, f.e.n)) : undefined;
  const wallets = r?.wallets.size ?? 0;
  const never = f?.e.claimant ? [...(r?.wallets ?? [])].filter((w) => w !== f.e.claimant!.toLowerCase()).length : wallets;
  const agentNote = f ? watchdogClaimNote(f.v.address, f.e.n, f.e.claimant, WATCHDOG) : null;
  const fs = f && t ? failSafeOf(t, f.v, f.e.n) : null;
  return (
    <figure className="rounded-lg border border-line bg-surface p-4">
      {ep.status === "ok" && ep.data ? (
        <DotGrid sales={ep.data.sales} refunds={ep.data.refunds} sample={ep.data.sample} kleros={ep.data.kleros} compact />
      ) : ep.status === "error" ? (
        // Final audit: a failed read shows an error with a retry, never an endless skeleton.
        <ErrorBox error={ep.error} onRetry={ep.retry} what="this epoch's sales" />
      ) : (
        <DotSkeleton count={150} compact />
      )}
      <figcaption className="mt-3 text-sm leading-relaxed">
        {f ? (
          <>
            <span className="font-medium">
              {f.v.sellerName}, epoch {f.e.n}.
            </span>{" "}
            {agentNote ? (
              <>
                The watchdog agent bought {agentNote.purchases.length} answers, flagged {agentNote.purchases.filter((p) => p.verdict === "unsupported").length} as unsupported by the source they cite, and opened the
                claim.{" "}
              </>
            ) : null}
            {fs ? (
              <>{failSafeCard(fs)} </>
            ) : (
              <>
                Kleros judged the {f.e.decided} ringed sale{f.e.decided === 1 ? "" : "s"}; {f.e.liable}
                {f.e.liable > 0 ? " (ringed in red)" : ""} {f.e.liable === 1 ? "was" : "were"} not as promised.{" "}
              </>
            )}
            {fs ? null : f.phase === "refunded" ? (
              <>
                All {wallets} buyers got {percentText(f.e.liable, f.e.decided)} back; <span className="text-refund-ink">{never} never complained.</span>
              </>
            ) : (
              <>Every buyer is being refunded {percentText(f.e.liable, f.e.decided)}.</>
            )}{" "}
            <Link href={epochHref(f.v.address, f.e.n)} className="link whitespace-nowrap font-medium">
              Open this epoch →
            </Link>
          </>
        ) : (
          <Skeleton className="h-4 w-3/4" />
        )}
      </figcaption>
    </figure>
  );
}

function rank(x: Item): number {
  if (x.phase === "refunded" || x.phase === "distributing") return 0;
  if (x.phase === "in-court" || x.phase === "claimed" || x.phase === "audited") return 1;
  if (x.phase === "clean") return 2;
  return 3;
}

function Cards({ t, names }: { t: Totals; names: Map<string, string> }) {
  const items: Item[] = [];
  const smoke: Item[] = [];
  for (const v of t.vaults)
    for (const e of v.epochs) if (e.sales > 0) (v.key === "smoke" ? smoke : items).push({ v, e, phase: phaseOf(e) });
  // The hero's epoch leads the refunded cards; the rest by sales (refunded) or newest first (in court, clean).
  const f = featured(t);
  const isF = (x: Item) => (f && x.v.address === f.v.address && x.e.n === f.e.n ? 0 : 1);
  items.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? isF(a) - isF(b) || b.e.sales - a.e.sales : (b.e.openedAt || 0) - (a.e.openedAt || 0)));
  if (!items.length && !smoke.length) return <p className="mt-4 text-muted">No sales yet.</p>;
  return (
    <>
      <ul className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {items.map((x, i) => (
          <Card key={`${x.v.address}-${x.e.n}`} x={x} t={t} ens={names.get(x.v.address.toLowerCase())} lead={i === 0 && rank(x) === 0} />
        ))}
      </ul>
      {smoke.length > 0 && (
        <p className="mt-4 text-sm text-muted">
          {smoke.map((x, i) => {
            const r = t.byEpoch.get(epochKey(x.v.address, x.e.n));
            const fsx = failSafeOf(t, x.v, x.e.n);
            const text = fsx
              ? `${x.e.sales} sale${x.e.sales === 1 ? "" : "s"}, ${failSafeCard(fsx).replace(/\.$/, "").toLowerCase()}${r ? ` (${formatUsdc(r.total)} USDC)` : ""}`
              : x.phase === "refunded" || x.phase === "distributing"
                ? `${x.e.sales} sale${x.e.sales === 1 ? "" : "s"}, ${x.e.liable}/${x.e.decided} not as promised, every buyer refunded ${percentText(x.e.liable, x.e.decided)}${r ? ` (${formatUsdc(r.total)} USDC)` : ""}`
                : `${x.e.sales} sale${x.e.sales === 1 ? "" : "s"}, ${cardText(x.phase, { liable: x.e.liable, decided: x.e.decided, sales: x.e.sales, sampled: x.e.court.primary, refundedSales: x.e.distributeCursor }).replace(/\.$/, "").toLowerCase()}`;
            return (
              <span key={x.e.n}>
                {i > 0 && " · "}
                Smoke test, epoch {x.e.n}: {text} ·{" "}
                <Link href={epochHref(x.v.address, x.e.n)} className="link">
                  open<span className="sr-only"> the smoke test, epoch {x.e.n}</span>
                </Link>
              </span>
            );
          })}
        </p>
      )}
    </>
  );
}

function Card({ x, t, ens, lead }: { x: Item; t: Totals; ens: string | undefined; lead: boolean }) {
  const { v, e, phase } = x;
  const final = phase === "refunded" || phase === "distributing" || phase === "clean";
  const r = t.byEpoch.get(epochKey(v.address, e.n));
  const wallets = r?.wallets.size ?? 0;
  const never = e.claimant ? [...(r?.wallets ?? [])].filter((w) => w !== e.claimant!.toLowerCase()).length : wallets;
  const votes = t.votes.get(epochKey(v.address, e.n));
  // Final audit: a fail-safe or lapsed epoch is 1/1 by rule: never "judged" or "liable 1/1".
  const fs = failSafeOf(t, v, e.n);
  const badge = fs ? { text: fs === "lapsed" ? "Lapsed" : "Fail-safe", tone: "refund" as const } : badgeOf(phase);
  const origin = hasCourt(phase) && phase !== "claimed" && phase !== "audited" ? originText(originOf(e)) : null;
  const text = fs ? failSafeCard(fs) : cardText(phase, { liable: e.liable, decided: e.decided, sales: e.sales, sampled: e.court.primary, refundedSales: e.distributeCursor });
  return (
    <li className={`relative flex flex-col rounded-lg border border-line bg-surface p-4 transition-colors hover:border-ink/40 ${lead ? "md:col-span-2" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs uppercase tracking-[0.12em] text-muted">
            {vaultLabel(v.key)} · epoch {e.n}
          </p>
          <h3 className="mt-1 truncate font-serif text-xl">{v.sellerName}</h3>
          {ens && (
            <Link href={sellerHref(ens)} className="link relative z-10 text-sm text-muted">
              {ens}
            </Link>
          )}
        </div>
        <Badge tone={badge.tone}>{badge.text}</Badge>
      </div>
      {lead ? (
        <div className="mt-4">
          <p className="tnum font-serif text-3xl text-refund-ink">
            {percentText(e.liable, e.decided)} back to {phase === "refunded" ? `all ${wallets} buyers` : "every buyer"}
          </p>
          <p className="tnum mt-1 text-sm">
            {phase === "refunded" ? `${never} never complained · ` : `${e.distributeCursor} of ${e.sales} sales paid so far · `}
            {fs ? "fail-safe, not a court measurement" : `${e.liable} of ${e.decided} judged not as promised`} · {e.sales} sales
          </p>
        </div>
      ) : (
        <dl className="tnum mt-4 grid grid-cols-3 gap-2 text-sm">
          <div>
            <dt className="text-xs text-muted">sales</dt>
            <dd className="font-serif text-2xl">{e.sales}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">sampled</dt>
            <dd className="font-serif text-2xl">{e.court.primary || "—"}</dd>
          </div>
          {final && fs ? (
            <div>
              <dt className="text-xs text-muted">outcome</dt>
              <dd className="font-serif text-2xl">{fs === "lapsed" ? "lapsed" : "fail-safe"}</dd>
            </div>
          ) : final ? (
            <div>
              <dt className="text-xs text-muted">liable</dt>
              <dd className={`font-serif text-2xl ${e.liable > 0 ? "text-liable-ink" : ""}`}>
                {e.liable}/{e.decided}
              </dd>
            </div>
          ) : votes ? (
            <div>
              <dt className="text-xs text-muted">votes in</dt>
              <dd className="font-serif text-2xl">
                {votes.voted}/{votes.of}
              </dd>
            </div>
          ) : (
            <div>
              <dt className="text-xs text-muted">liable</dt>
              <dd className="font-serif text-2xl">—</dd>
            </div>
          )}
        </dl>
      )}
      <p className="mt-3 text-sm">
        {text}
        {origin ? ` Sent to court by ${origin}.` : ""}
      </p>
      <Link href={epochHref(v.address, e.n)} className="mt-auto pt-4 text-sm font-medium underline underline-offset-4 after:absolute after:inset-0 after:rounded-lg after:content-['']">
        Open {displaySellerName(v.sellerName)}, epoch {e.n} →<span className="sr-only"> ({vaultLabel(v.key)})</span>
      </Link>
    </li>
  );
}
