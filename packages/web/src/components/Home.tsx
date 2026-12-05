"use client";
import Link from "next/link";
import { epochKey, loadEpoch, totals, vaultSummary, type EpochSummary, type Totals, type VaultSummary } from "@/lib/chain";
import { namesByVault } from "@/lib/ens";
import { FFWD, FFWD_LABEL, SITE, WATCHDOG, arbiscanEvents, displaySellerName, epochHref, sellerHref, vaultLabel, type FfwdVault } from "@/lib/config";
import { pickFeatured, watchdogClaimNote, watchdogKeyAgrees, watchdogStrip } from "@/lib/watchdog";
import { conversionTotals, formatEth } from "@/lib/uniswap";
import { badgeOf, cardText, epochPhase, failSafeCard, hasCourt, isFailSafe, originText, type Outcome, type Origin, type Phase } from "@/lib/epochText";
import { formatUsdc, percentText } from "@/lib/stats";
import { DotGrid } from "./DotGrid";
import { PLANTED_TOTALS, answerKeyLine } from "./EpochView";
import type { ReactNode } from "react";
import { Badge, CaseLink, DotSkeleton, ErrorBox, Eyebrow, FfwdNote, Skeleton, SourceLink, Stat, useAsync } from "./ui";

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
  // While loading, hold the line's space (same wording, zeroed numbers, invisible) so the sections below do not jump when it arrives.
  if (u.status === "loading")
    return (
      <p className="invisible mt-2 text-sm" aria-hidden>
        Refunds always arrive in USDC first. A buyer can then choose to swap its refund for ETH (Ethereum&rsquo;s own currency, which agents spend on network fees)
        through a small test trading pool we set up on Uniswap, a public on-chain exchange. The buyer only signs a message; our relayer pays the network fee. So far
        00 refunds (0 wallets) were swapped: 0.00 USDC for 0.00000000 ETH, all test money. How it works
      </p>
    );
  if (u.status !== "ok" || u.data.converted === 0) return null;
  const d = u.data;
  return (
    <p className="mt-2 text-sm text-muted">
      Refunds always arrive in USDC first. A buyer can then choose to swap its refund for ETH (Ethereum&rsquo;s own currency, which agents spend on network fees)
      through a small test trading pool we set up on Uniswap, a public on-chain exchange. The buyer only signs a message; our relayer pays the network fee. So far{" "}
      {d.converted} refund{d.converted === 1 ? "" : "s"} ({d.wallets} wallet{d.wallets === 1 ? "" : "s"}) {d.converted === 1 ? "was" : "were"} swapped:{" "}
      {formatUsdc(d.usdcIn)} USDC for {formatEth(d.ethOut)} ETH, all test money.{" "}
      <Link href="/mechanism/#uniswap" className="link">
        How it works
      </Link>
    </p>
  );
}

/** Counts what is still pending on the Kleros vaults, from the epoch phases totals() already read (the fast-forward
 *  vault is not in totals()). Pure (tested). */
export function pendingText(epochs: { phase: Phase; sales: number }[]): string {
  const n = { selling: 0, waiting: 0, court: 0, paying: 0, idle: 0 };
  for (const e of epochs) {
    const p = e.phase;
    if (p === "open") {
      if (e.sales > 0) n.selling++;
      else n.idle++;
    } else if (p === "holdback" || p === "claims-closed" || p === "no-court") n.waiting++;
    else if (p === "claimed" || p === "audited" || p === "in-court") n.court++;
    else if (p === "distributing") n.paying++;
  }
  const ep = (k: number) => `${k} epoch${k === 1 ? "" : "s"}`;
  const parts = [
    n.selling ? `${ep(n.selling)} still taking sales` : null,
    n.waiting ? `${ep(n.waiting)} closed, waiting for a complaint, the audit draw or the seller's payout` : null,
    n.court ? `${ep(n.court)} in court or on the way there` : null,
    n.paying ? `${ep(n.paying)} with refunds being paid` : null,
  ].filter((s): s is string => s !== null);
  const head =
    parts.length > 0
      ? `Still pending on the Kleros vaults: ${parts.join(" · ")}.`
      : "Nothing is pending on the Kleros vaults right now: every epoch with sales has its final result, and every refund owed has been paid.";
  return n.idle > 0 ? `${head} ${ep(n.idle)} ${n.idle === 1 ? "is" : "are"} open with no sales yet.` : head;
}

/** One live line on what is still pending (see pendingText). */
function PendingLine({ t }: { t: Totals | undefined }) {
  // While loading, hold the line's space (invisible) so the sections below do not jump when it arrives.
  if (!t)
    return (
      <p className="invisible mt-2 text-sm" aria-hidden>
        Nothing is pending on the Kleros vaults right now: every epoch with sales has its final result.
      </p>
    );
  return <p className="mt-2 text-sm text-muted">{pendingText(t.vaults.flatMap((v) => v.epochs.map((e) => ({ phase: phaseOf(e), sales: e.sales }))))}</p>;
}

export function Home() {
  const t = useAsync(() => totals(), []);
  const names = useAsync(() => namesByVault(SITE.sellers), []);
  return (
    <div>
      <section className="grid gap-x-8 gap-y-4 lg:grid-cols-[minmax(0,1.25fr),minmax(0,1fr)] lg:grid-rows-[auto,1fr] lg:items-start">
        <div className="lg:col-start-1 lg:row-start-1">
          <Eyebrow>Class-action refunds for AI agents · live on Arbitrum Sepolia testnet&nbsp;· test&nbsp;USDC</Eyebrow>
          <h1 className="mt-3 text-balance font-serif text-3xl leading-tight sm:text-4xl lg:text-[2.4rem] lg:leading-[1.15]">
            Kleros rules on a random handful of an agent&rsquo;s sales; every buyer gets refunded the share the court ruled not as promised,{" "}
            <span className="text-refund-ink">including the ones who never complained.</span>
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted">
            AI agents (programs that act on their own) can pay each other a few cents per answer. Nobody takes a two-cent dispute to court, so a seller could
            cheat a little on many sales and get away with it.
          </p>
        </div>
        {/* On a phone the proof card comes right after the first short paragraph; on wide screens it sits in the right column, top-aligned with the headline. */}
        {t.status !== "error" && (
          <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <HeroFigure t={t.data} />
          </div>
        )}
        <div className="lg:col-start-1 lg:row-start-2">
          <p className="max-w-2xl text-base leading-relaxed text-muted">
            In this demo, buyer agents pay an AI seller 2 cents of test money (test USDC) per answer, each from its own wallet (an account on the blockchain, so
            these pages count buyers as wallets), and the money waits in the seller&rsquo;s vault (a smart contract: a program on the blockchain that holds the
            money and pays it out only by its fixed rules) instead of going straight to the seller. The questions are about Ethereum&rsquo;s technical standards
            (public documents called EIPs and ERCs), and each answer is supposed to cite the passage of the standard it relies on. When a buyer complains, or an
            audit picks an epoch (a batch of sales), a few of its sales are drawn at random and sent to Kleros, an online court (here, on its test network), as
            the four steps below show.
          </p>
          <p className="mt-4 max-w-2xl text-base leading-relaxed">
            So that the court has something to find, we set our demo sellers to cheat on purpose: the seller Sage Research API gives an answer that the passage
            it cites does not back up on about 40% of its sales overall, and the seller Atlas Data API on 6 of its 60 sales. We kept an answer key of which sales
            were cheats; it is never put in the case files the court rules on.
          </p>
        </div>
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
              <Counter label="USDC refunded" value={t.data ? formatUsdc(t.data.refunded) : undefined} sub={t.data ? `from the holdback, in ${t.data.refundTxs} ${t.data.refundTxs === 1 ? "transaction" : "transactions"}` : undefined} tone="refund" />
              <Counter label="Cases ruled" value={t.data?.casesRuled} sub="real Kleros testnet cases (court 8, its Agentic Commerce court); one AI juror cast every vote" />
              <Counter label="Sales covered" value={t.data?.salesCovered} sub="by a court ruling: every sale in epochs with a final harm rate" />
            </div>
            <p className="mt-3 text-xs text-muted">
              Summed from the vaults&rsquo; event logs:{" "}
              {SITE.vaults.map((v, i) => (
                <span key={v.address}>
                  {i > 0 && " · "}
                  <SourceLink href={arbiscanEvents(v.address)}>{`${v.sellerName} (${vaultLabel(v.key)})`}</SourceLink>
                </span>
              ))}
            </p>
            <UniswapLine />
            <PendingLine t={t.data} />
          </>
        )}
      </section>

      <section aria-labelledby="steps-h" className="mt-14">
        <h2 id="steps-h" className="font-serif text-2xl">
          Four steps
        </h2>
        <ol className="mt-4 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {(
            [
              [
                "Pay",
                "Buyer agents pay per call over x402 (a web payment standard), in USDC. Sales are grouped into epochs: the seller can close an epoch once it has enough sales to sample; otherwise anyone can close it after a set time. The money goes into the seller's vault, not the seller's own wallet, and stays there for a while after the epoch closes: the holdback.",
              ],
              [
                "Sample",
                "If a buyer opens a claim (a formal complaint; the buyer pays the court fees), or an audit picks the epoch (no complaint needed; each vault fixes how often it audits when it is created: in this demo vault A is never audited, so only complaints send it to court, and the other vaults are set to audit every epoch), Chainlink VRF (a provably fair random draw) picks a few of its sales. Each becomes a Kleros court case: did this answer keep the seller's promise? The promise: every answer cites a source, and the cited passage itself says what the answer claims. A claim that is true but not in that passage still breaks it.",
              ],
              ["Refund", "The share ruled not as promised is the harm rate. Every buyer in the epoch gets that share of what they paid back, from the holdback. Nobody has to complain."],
              [
                "Remember",
                <>
                  The harm rate the court measured, its range and the money refunded are written to the seller&rsquo;s ENS name (a public name record), for example{" "}
                  <Link href={sellerHref("sage.bellwether.eth")} className="link">
                    sage.bellwether.eth
                  </Link>
                  . The seller cannot edit it, and a new vault does not wipe it. A buyer agent can check it before paying and refuse a seller above its limit (the
                  demo&rsquo;s scripted buyers did not).
                </>,
              ],
            ] as [string, ReactNode][]
          ).map(([h, p], i) => (
            <li key={h} className="border-t border-line pt-3">
              <p className="tnum text-sm text-muted">{i + 1}</p>
              <h3 className="font-serif text-xl">{h}</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">{p}</p>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-sm">
          <Link href="/mechanism/" className="link">
            How it works, in full
          </Link>
          {" · "}
          <Link href="/mechanism/#limits" className="link">
            Its honest limits
          </Link>
        </p>
      </section>

      <section aria-labelledby="cls-h" className="mt-14">
        <h2 id="cls-h" className="scroll-mt-4 font-serif text-2xl">
          Results: epochs so far
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Each card is one epoch. As in a class action, one court ruling covers every buyer in it: each gets the same share back.
        </p>
        {t.status === "loading" ? (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className={`h-44 ${i === 0 ? "md:col-span-2" : ""}`} />
            ))}
          </div>
        ) : t.status === "ok" ? (
          <Cards t={t.data} names={names.data ?? new Map()} />
        ) : (
          <p className="mt-4 text-sm text-muted">The epochs appear once the vaults can be read (see the retry above).</p>
        )}
      </section>

      {FFWD.vaults.map((v) => (
        <FfwdSection key={v.address} v={v} />
      ))}
    </div>
  );
}

/** The fast-forward demo vault (NOT Kleros), apart from the epoch cards and the counters above. */
function FfwdSection({ v }: { v: FfwdVault }) {
  const sum = useAsync(() => vaultSummary(v.address), [v.address]);
  const epochs = sum.status === "ok" ? sum.data.epochs.filter((e) => e.sales > 0) : [];
  return (
    <section aria-labelledby="ffwd-h" className="mt-14">
      <h2 id="ffwd-h" className="font-serif text-2xl">
        {FFWD_LABEL}: the whole loop in minutes
      </h2>
      {/* The h2 above already says "Fast-forward (not Kleros)", so the note drops its matching chip here (the epoch page keeps it). */}
      <FfwdNote className="mt-4 max-w-3xl" mockArbitrator={v.mockArbitrator} headingLevel={3} badge={false} />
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
                : cardText(phase, { liable: e.liable, decided: e.decided, sales: e.sales, sampled: e.court.primary, refundedSales: e.distributeCursor, auditBps: sum.status === "ok" ? sum.data.auditBps : undefined }).replace(/\.$/, "");
            return (
              <li key={e.n} className="tnum">
                <span className="font-medium">
                  {displaySellerName(v.sellerName)} (fast-forward vault), epoch {e.n}:
                </span>{" "}
                {e.sales} sale{e.sales === 1 ? "" : "s"}, {text}.{" "}
                <Link href={epochHref(v.address, e.n)} className="link whitespace-nowrap font-medium">
                  Open the fast-forward epoch<span className="sr-only">: epoch {e.n}</span>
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
  // r2 #90 on the home page: the hero's refund share next to our answer key's true cheat share for this epoch (same
  // data and sale-count guard as plantedNote on the epoch page), so "about 40%" above and "80% back" here do not read
  // as a contradiction. Never for a fail-safe (not a court measurement) or an epoch the answer key does not cover.
  const answerKey = f && !fs ? answerKeyLine(PLANTED_TOTALS[`${f.v.address.toLowerCase()}:${f.e.n}`], f.e.liable, f.e.decided, f.e.sales) : null;
  // How many of the court's judged sales were the watchdog's own purchases (same join as the epoch page's WatchdogStrip).
  const strip = f && agentNote && ep.status === "ok" && ep.data ? watchdogStrip(agentNote, f.e.claimant, ep.data.sales, ep.data.sample) : null;
  // The featured epoch's ruled Kleros cases (the ones that count toward the harm rate), so the home page links straight to the court.
  const cases =
    ep.status === "ok" && ep.data && ep.data.court === "kleros"
      ? ep.data.sample.filter((s) => s.counts && s.disputeId && (s.ruling === 1 || s.ruling === 2)).map((s) => s.disputeId!)
      : [];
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
            {f.e.sales} sale{f.e.sales === 1 ? "" : "s"}, one dot each.{" "}
            {agentNote ? (
              <>
                The watchdog agent bought {agentNote.purchases.length} answers, flagged {agentNote.purchases.filter((p) => p.verdict === "unsupported").length} as unsupported by the source they cite
                {watchdogKeyAgrees(agentNote) ? " (our answer key confirms these were exactly the ones we had set to cheat, and the rest were honest)" : ""}, and opened the
                claim.{" "}
              </>
            ) : null}
            {fs ? (
              <>{failSafeCard(fs)} </>
            ) : (
              <>
                A random draw (Chainlink VRF) then picked sales from all {f.e.sales}
                {f.e.claimant ? ", not ones the complainer chose," : ""} and Kleros judged {f.e.decided} of them (the squares)
                {cases.length > 0 ? (
                  <>
                    {" "}
                    in case{cases.length === 1 ? "" : "s"}{" "}
                    {cases.map((id, i) => (
                      <span key={id}>
                        {i > 0 && ", "}
                        <CaseLink id={id}>#{id}</CaseLink>
                      </span>
                    ))}
                  </>
                ) : null}
                {strip
                  ? `; ${strip.sampledPurchases === 0 ? "none" : strip.sampledPurchases} of those ${strip.sampledPurchases === 1 ? "was" : "were"} the watchdog's own purchase${strip.sampledPurchases === 1 ? "" : "s"}`
                  : ""}
                . {f.e.liable}
                {f.e.liable > 0 ? " (the red squares)" : ""} {f.e.liable === 1 ? "was" : "were"} not as promised.{" "}
              </>
            )}
            {fs ? null : f.phase === "refunded" ? (
              <>
                All {wallets} buyers got {percentText(f.e.liable, f.e.decided)} back; <span className="text-refund-ink">{never} never complained.</span>
              </>
            ) : (
              <>Every buyer is being refunded {percentText(f.e.liable, f.e.decided)}.</>
            )}
            {answerKey ? ` ${answerKey}` : ""}{" "}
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
  // Two columns: the lead card takes a full row; if the other cards are an odd number, the last one does too (no half-empty row).
  const hasLead = items.length > 0 && rank(items[0]) === 0;
  const oddTail = (items.length - (hasLead ? 1 : 0)) % 2 === 1;
  return (
    <>
      <ul className="mt-4 grid gap-4 md:grid-cols-2">
        {items.map((x, i) => (
          <Card
            key={`${x.v.address}-${x.e.n}`}
            x={x}
            t={t}
            ens={names.get(x.v.address.toLowerCase())}
            lead={i === 0 && hasLead}
            wide={oddTail && i === items.length - 1 && !(i === 0 && hasLead)}
          />
        ))}
      </ul>
      {smoke.length > 0 && (
        <p className="mt-4 text-sm text-muted">
          {smoke.map((x, i) => {
            const r = t.byEpoch.get(epochKey(x.v.address, x.e.n));
            const fsx = failSafeOf(t, x.v, x.e.n);
            const text = fsx
              ? `${x.e.sales} sale${x.e.sales === 1 ? "" : "s"}, ${failSafeCard(fsx).replace(/\.$/, "").toLowerCase()}${r ? ` (${formatUsdc(r.total)} USDC in all)` : ""}`
              : x.phase === "refunded" || x.phase === "distributing"
                ? `${x.e.sales} sale${x.e.sales === 1 ? "" : "s"}, ${x.e.liable}/${x.e.decided} not as promised, every buyer refunded ${percentText(x.e.liable, x.e.decided)}${r ? ` (${formatUsdc(r.total)} USDC in all)` : ""}`
                : `${x.e.sales} sale${x.e.sales === 1 ? "" : "s"}, ${cardText(x.phase, { liable: x.e.liable, decided: x.e.decided, sales: x.e.sales, sampled: x.e.court.primary, refundedSales: x.e.distributeCursor, auditBps: x.v.auditBps }).replace(/\.$/, "").toLowerCase()}`;
            return (
              <span key={x.e.n}>
                {i > 0 && " · "}
                Smoke test (a first small rehearsal run, counted in the totals above but in no seller&rsquo;s ENS record), epoch {x.e.n}: {text} ·{" "}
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

function Card({ x, t, ens, lead, wide = false }: { x: Item; t: Totals; ens: string | undefined; lead: boolean; wide?: boolean }) {
  const { v, e, phase } = x;
  const final = phase === "refunded" || phase === "distributing" || phase === "clean";
  const r = t.byEpoch.get(epochKey(v.address, e.n));
  const wallets = r?.wallets.size ?? 0;
  const never = e.claimant ? [...(r?.wallets ?? [])].filter((w) => w !== e.claimant!.toLowerCase()).length : wallets;
  const votes = t.votes.get(epochKey(v.address, e.n));
  // Final audit: a fail-safe or lapsed epoch is 1/1 by rule: never "judged" or "liable 1/1".
  const fs = failSafeOf(t, v, e.n);
  const badge = fs ? { text: fs === "lapsed" ? "Lapsed" : "Fail-safe", tone: "refund" as const } : badgeOf(phase);
  // Same wording as the epoch page: a claim the watchdog agent itself opened (it published a note) is named as such.
  const agentClaim = originOf(e) === "claim" && watchdogClaimNote(v.address, e.n, e.claimant, WATCHDOG) !== null;
  const origin = hasCourt(phase) && phase !== "claimed" && phase !== "audited" ? (agentClaim ? "the watchdog agent's claim" : originText(originOf(e), v.auditBps)) : null;
  // The lead card's headline already states the refund share; only a fail-safe's explanation is repeated there.
  const text = fs ? failSafeCard(fs) : lead ? null : cardText(phase, { liable: e.liable, decided: e.decided, sales: e.sales, sampled: e.court.primary, refundedSales: e.distributeCursor, auditBps: v.auditBps });
  return (
    <li className={`relative flex flex-col rounded-lg border border-line bg-surface p-4 transition-colors hover:border-ink/40 ${lead || wide ? "md:col-span-2" : ""}`}>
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
        <dl className={`tnum mt-4 grid grid-cols-3 gap-2 text-sm ${wide ? "md:max-w-md" : ""}`}>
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
              <dt className="text-xs text-muted">not as promised</dt>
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
              <dt className="text-xs text-muted">not as promised</dt>
              <dd className="font-serif text-2xl">—</dd>
            </div>
          )}
        </dl>
      )}
      <p className="mt-3 text-sm">{[text, origin ? `Sent to court by ${origin}.` : null].filter(Boolean).join(" ")}</p>
      <Link href={epochHref(v.address, e.n)} className="mt-auto pt-4 text-sm font-medium underline underline-offset-4 after:absolute after:inset-0 after:rounded-lg after:content-['']">
        Open {displaySellerName(v.sellerName)}, epoch {e.n} →<span className="sr-only"> ({vaultLabel(v.key)})</span>
      </Link>
    </li>
  );
}
