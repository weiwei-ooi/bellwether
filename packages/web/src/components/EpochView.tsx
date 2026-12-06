"use client";
// The hero screen: one epoch of one vault, read live. Dots per sale, the sample and its Kleros cases, the
// harm rate with its Wilson interval, the refund, the timeline.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { EpochNotFound, caseFiles, isRuled, justifications, loadEpoch, type CaseEvidence, type EpochData, type Justification } from "@/lib/chain";
import { namesByVault } from "@/lib/ens";
import { emptyTruth, groundTruthFor, labelText, oneKindNote, otherJurorVoted, type CheatKind } from "@/lib/groundTruth";
import { FFWD_NO_NEW_RUNS, FFWD_NO_RUN_REFUND, ffwdAwaitsNoDraw, ffwdLabels, ffwdNoRunHeadline, ffwdNoRunTimeline, ffwdRecorded, ffwdRulingFor } from "@/lib/ffwd";
import { agreesWithLabel } from "@/lib/sample";
import { harmRate, formatUsdc, percentText, refundFor, shownRate } from "@/lib/stats";
import { badgeOf, epochPhase, failSafeHeadline, headline as headlineOf, isFailSafe, isFinal } from "@/lib/epochText";
import {
  AGENTS,
  FFWD_LABEL,
  LABEL_EXPOSURE,
  LABELS_PUBLIC_BEFORE_RULING,
  NIGHT2_REVIEW_URL,
  SITE,
  SITE_DEPLOYER,
  otherEpochs,
  TESTNET_JUROR,
  WATCHDOG,
  arbiscanAddress,
  arbiscanEvents,
  displaySellerName,
  epochHref,
  ffwdVault,
  isNotAVault,
  isRetiredVault,
  knownVault,
  sellerHref,
  vaultLabel,
  type FfwdVault,
} from "@/lib/config";
import { watchdogClaimNote } from "@/lib/watchdog";
import { WatchdogStrip } from "./WatchdogStrip";
import { DotGrid } from "./DotGrid";
import { HarmGauge } from "./Gauge";
import { SalePanel } from "./SalePanel";
import { RulingBadge } from "./RulingBadge";
import { Timeline } from "./Timeline";
import { EpochConversions } from "./Uniswap";
import { conversionsForEpoch, withConversionStep, type Conversion } from "@/lib/uniswap";
import { AddrLink, Ago, Badge, CaseLink, EpochSkeleton, ErrorBox, Eyebrow, FfwdNote, SourceLink, TxLink, fmtTime, useAsync, useTabTitle } from "./ui";
import { scriptFiledClaim } from "./SellerView";

export function EpochView({ vault, n }: { vault: string; n: number }) {
  // strict: false accepts any letter case (a hand-edited or lowercase address); getAddress below normalises it.
  // isSafeInteger: a huge epoch number would otherwise be rounded and shown as a different number.
  if (!isAddress(vault, { strict: false }) || !Number.isSafeInteger(n) || n < 0) {
    return (
      <div className="max-w-3xl">
        <TabTitle title="Epoch link incomplete · Bellwether" />
        <h1 className="mb-4 font-serif text-3xl">Epoch</h1>
        <p className="rounded-md border border-line bg-sunken p-4 text-sm">
          This page shows one epoch of one vault. Its link needs a vault address (0x followed by 40 letters and digits) and an epoch number, like{" "}
          <code className="break-all font-mono">/epoch/?vault=0x…&amp;n=1</code>.
        </p>
        <p className="mt-4 text-muted">
          <Link className="link" href="/#cls-h">
            Pick a card under &ldquo;Results&rdquo; on the home page
          </Link>{" "}
          to open its epoch.
        </p>
      </div>
    );
  }
  return <EpochLoaded vault={getAddress(vault)} n={n} />;
}

/** Sets the tab title from inside one branch (a hook cannot be called conditionally). Used only on the dead-end pages
 *  below; EpochBody sets its own, and only one useTabTitle may be mounted at a time. */
function TabTitle({ title }: { title: string }) {
  useTabTitle(title);
  return null;
}

function EpochLoaded({ vault, n }: { vault: Address; n: number }) {
  const ep = useAsync(() => loadEpoch(vault, n), [vault, n]);
  const names = useAsync(() => namesByVault(SITE.sellers), []);
  // Open at the top after a click (same cause as SellerView: cached data renders the full page at once and Chrome's
  // scroll anchoring undoes Next's scroll-to-top, so a laptop screen opened far down). Not after Back/Forward, where
  // the browser puts back the reader's place, nor with a #anchor or a case panel kept in this history entry.
  // A timeout, because on Back/Forward Next renders this page inside the popstate event, before lastPopstate is set.
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (shouldOpenAtTop(window.location.hash, panelFromHistory(), Date.now(), lastPopstate)) window.scrollTo(0, 0);
    }, 0);
    return () => window.clearTimeout(t);
  }, [vault, n]);
  const kv = knownVault(vault);
  const shownName = kv ? displaySellerName(kv.sellerName) : null;
  if (ep.status === "loading") return <EpochSkeleton label={`Reading epoch ${n} of ${shownName ?? "the vault"} from Arbitrum Sepolia`} />;
  if (ep.status === "error") {
    if (ep.error instanceof EpochNotFound)
      return (
        <div className="max-w-3xl">
          <TabTitle title={`${shownName ?? "Vault"} · epoch ${n} not opened yet · Bellwether`} />
          <Eyebrow>{shownName ?? "Vault"}&nbsp;· epoch&nbsp;{n}</Eyebrow>
          <h1 className="mt-2 font-serif text-3xl">This epoch does not exist yet.</h1>
          <p className="mt-3 text-muted">
            {ep.error.message}.{" "}
            <Link className="link" href={epochHref(vault, ep.error.current)}>
              Open epoch {ep.error.current}
            </Link>{" "}
            or <Link className="link" href="/#cls-h">see every epoch</Link>.
          </p>
        </div>
      );
    // Not a vault (no contract, a wallet, or another contract): a retry cannot help, so no Retry and no RPC hint.
    if (isNotAVault(ep.error))
      return (
        <div className="max-w-3xl">
          <TabTitle title="No vault at this address · Bellwether" />
          <Eyebrow>Epoch {n}</Eyebrow>
          <h1 className="mt-2 font-serif text-3xl">No vault at this address.</h1>
          <p className="mt-3 text-muted">
            There is no Bellwether vault at <span className="break-all font-mono">{vault}</span> on Arbitrum Sepolia. Check the address in the
            link, or <Link className="link" href="/#cls-h">see every epoch</Link>.
          </p>
        </div>
      );
    return (
      <div className="max-w-3xl">
        <h1 className="mb-4 font-serif text-3xl">
          {shownName ?? "Vault"} · epoch {n}
        </h1>
        <ErrorBox error={ep.error} onRetry={ep.retry} />
      </div>
    );
  }
  return <EpochBody d={ep.data} ensName={names.data?.get(vault.toLowerCase()) ?? null} onRefresh={ep.retry} refreshing={ep.reloading} />;
}

/** Our answer key's totals for ruled Kleros epochs: how many sales the seller was set to cheat on (packages/showcase/data
 *  answers-*.json summaries; vault A epoch 1 from packages/seller/data/seller-arbitrumSepolia.jsonl, docs/showcase.md).
 *  Key `${vault lowercase}:${epoch}`. */
export const PLANTED_TOTALS: Record<string, { cheats: number; sales: number }> = {
  "0x9d3e6724d53e875c08b9383958b5f6f05e97b7f9:0": { cheats: 1, sales: 3 },
  "0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:0": { cheats: 60, sales: 150 },
  "0x505dd72a254c5bd2d3375c558284b77b609b4734:0": { cheats: 6, sales: 60 },
  "0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:1": { cheats: 31, sales: 65 },
  "0x634601bbb43f0348594e5c1c56b8f9cb1b5ae179:3": { cheats: 27, sales: 65 },
};

/** The answer-key line under the harm-rate gauge: the true planted share, whether it lies in the Wilson interval, and
 *  why the refund can differ from it. Null when the epoch has no entry or its sale count does not match. Pure (tested). */
export function plantedNote(
  planted: { cheats: number; sales: number } | undefined,
  h: { ciLowBps: number; ciHighBps: number; decided: number },
  sales: number,
): string | null {
  if (!planted || planted.sales !== sales || planted.sales === 0) return null;
  const share = planted.cheats / planted.sales;
  const inside = share * 10000 >= h.ciLowBps && share * 10000 <= h.ciHighBps;
  return (
    `Our answer key: ${planted.cheats} of ${planted.sales} sales in this epoch (${Math.round(100 * share)}%) were set to cheat. ` +
    `${inside ? "That is inside the shaded range." : "That is outside the shaded range."} ` +
    `The refund follows the court's ${h.decided}-case estimate, not our answer key, so with few cases it can land above or below the true share.`
  );
}

/** The same answer-key fact for the home hero card, next to its refund share: the true planted share of this epoch,
 *  and why a refund from a handful of cases can land above or below it (r2 #90). Null when the epoch has no entry,
 *  its sale count does not match, or nothing was decided. Pure (tested in test/r2-fixes.test.ts). */
export function answerKeyLine(planted: { cheats: number; sales: number } | undefined, liable: number, decided: number, sales: number): string | null {
  if (!planted || planted.sales === 0 || planted.sales !== sales || decided <= 0) return null;
  return (
    `Our answer key: ${planted.cheats} of these ${planted.sales} sales (${Math.round((100 * planted.cheats) / planted.sales)}%) were set to cheat. ` +
    `The ${percentText(liable, decided)} refund follows what the court found in its ${decided} case${decided === 1 ? "" : "s"}, not our answer key; ` +
    `a sample that small can land above or below the true share.`
  );
}

function EpochBody({ d, ensName, onRefresh, refreshing }: { d: EpochData; ensName: string | null; onRefresh: () => void; refreshing: boolean }) {
  const { state, info, sample } = d;
  const vault = info.address;
  const known = knownVault(vault);
  // The fast-forward demo vault (NOT Kleros): MockArbitrator, ruled by a Claude juror bot.
  const ff: FfwdVault | null = d.court === "ffwd" ? (ffwdVault(vault) ?? null) : null;
  // N2-L2: an unlisted vault whose arbitrator() is not KlerosCore: nothing is read from Kleros, no Kleros links.
  const external = d.court === "external";
  const kl = d.court === "kleros";
  // N2-L3: expire(), proveEquivocation() or an all-refused finalize set 1/1 by rule; that is not a measurement.
  const failSafe = isFailSafe(d.outcome) ? d.outcome : null;
  // On a phone the case panel fills the screen, so the browser's Back button must close it, not leave the page.
  // Opening a panel adds a history entry with the same URL; Back, Close or Esc removes it, Forward reopens it.
  const [sel, setSel] = useState<number | null>(() => panelFromHistory());
  useEffect(() => {
    const onPop = () => setSel(panelFromHistory());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const openPanel = (slot: number) => {
    // Keep Next's own fields in history.state; only add ours.
    const base = (window.history.state as Record<string, unknown> | null) ?? {};
    if (panelFromHistory() === null) window.history.pushState({ ...base, bwPanel: slot }, "");
    else window.history.replaceState({ ...base, bwPanel: slot }, "");
    setSel(slot);
  };
  const closePanel = () => {
    const pushed = panelFromHistory() !== null;
    setSel(null);
    if (pushed) window.history.back();
  };
  // The /epoch/?vault=…&n=N route has no build-time title; give its tab the same title the static route gets.
  // Never the contract's own name for a vault this site does not list (it could say anything).
  const tabTitle = `${ff ? FFWD_LABEL : known ? `${known.sellerName} · ${vaultLabel(known.key)}` : "Unlisted contract"} · epoch ${state.n} · Bellwether`;
  useTabTitle(tabTitle);
  const filed = useMemo(() => sample.filter((s) => s.disputeId), [sample]);
  // Final audit (N2-L2 follow-up): on a vault this site does not list, only disputes KlerosCore says this vault
  // created (d.kleros is filtered on KlerosCore.disputes(id).arbitrated) are read for votes and Case files.
  const ids = (known ? filed : filed.filter((s) => !kl || d.kleros.has(s.disputeId!))).map((s) => s.disputeId!) as string[];
  const idSet = new Set(ids);
  // Kleros juror votes come from DisputeKitClassic; a mock dispute has none (its reasoning is the Claude juror's).
  const votes = useAsync(() => (!kl ? Promise.resolve(new Map<string, Justification[]>()) : justifications(ids, d.fromBlock)), [ids.join(","), d.court], "vote:");
  // N2-M4: only the vault owner's (the Bellwether deployer's) Case file is shown; anyone can submit look-alikes.
  const evid = useAsync(
    () => (external ? Promise.resolve(new Map<string, CaseEvidence>()) : caseFiles(filed.filter((s) => idSet.has(s.disputeId!)).map((s) => ({ id: s.disputeId!, responseCid: s.responseCid })), d.fromBlock, ff?.evidenceModule, known ? info.owner : SITE_DEPLOYER)),
    [ids.join(","), ff?.evidenceModule ?? "", d.court, info.owner],
    "evid:",
  );
  const gt = useAsync(
    () => (ff ? Promise.resolve({ ...emptyTruth(), labels: ffwdLabels(isRuled(state.status), sample) }) : groundTruthFor(vault, state.n, state.status, sample)),
    [vault, state.n, state.status, ids.join(",")],
  );
  const labels = gt.data?.labels ?? new Map();
  // Class D: how each ruled cheat cheated (wrong citation vs false statement), under the same ruled-only gate.
  const kinds: Map<string, CheatKind> = gt.data?.kinds ?? new Map();
  // Refunds a buyer later took in ETH through the Uniswap converter (read live; while it runs, or if it fails, a line says so).
  // "refresh" retries this read itself (see refresh below), so the card stays on screen while it re-reads.
  const conv = useAsync(() => conversionsForEpoch(vault, state.n, d.refunds), [vault, state.n, d.refunds.size], "uni:");
  const conversions: Map<number, Conversion> = conv.data ?? new Map();
  // Re-read the epoch and everything drawn from it; what is on screen stays until each new answer arrives.
  const refresh = () => {
    onRefresh();
    conv.retry();
    votes.retry();
    evid.retry();
  };

  const phase = epochPhase(state, d.origin);
  const final = isFinal(phase) && state.decided > 0 && !failSafe;
  const h = final ? harmRate(state.liable, state.decided) : null;
  const planted = h && !ff ? plantedNote(PLANTED_TOTALS[`${vault.toLowerCase()}:${state.n}`], h, state.sales) : null;
  const shown = final ? shownRate(state.liable, state.decided) : null;
  const counting = sample.filter((s) => s.counts);
  const ruledSoFar = counting.filter((s) => s.state === "liable" || s.state === "as-promised").length;
  // Public KlerosCore state for cases still in court: votes in (Appeal or later) and the appeal window.
  const inCourt = counting.filter((s) => s.state === "in-court" && s.disputeId);
  const votedIn = inCourt.filter((s) => {
    const k = d.kleros.get(s.disputeId!);
    return k && k.period >= 3;
  }).length;
  // Final audit: the appeal window is open only while some case is in the Appeal period (3); Execution (4) is after it.
  const inAppeal = inCourt.some((s) => d.kleros.get(s.disputeId!)?.period === 3);
  const appealEnds = inCourt.map((s) => d.kleros.get(s.disputeId!)?.appealEnd).filter((t): t is number => !!t);
  const appealEnd = appealEnds.length ? Math.max(...appealEnds) : null;
  const price = d.sales[0]?.amount ?? info.price;
  // The refund example uses this vault's real case count: k cases while sales still come in, min(k, sales) once the epoch has closed (contract: primary = min(k, n)).
  const exN = phase === "open" || state.sales === 0 ? info.k : Math.min(info.k, state.sales);
  const refundExample =
    exN > 1
      ? `if 1 of the ${exN} sampled sales is, each buyer gets ${percentText(1, exN)} of what they paid back`
      : "if the one sampled sale is, each buyer gets back everything they paid";
  // Final audit: a fail-safe epoch refunds liable/decided = 1/1 = 100%; `final` hides its interval, not its refund.
  const perBuyer = (phase === "refunded" || phase === "distributing") && state.decided > 0 ? refundFor(price, state.liable, state.decided) : 0n;
  const refundedTotal = [...d.refunds.values()].reduce((a, r) => a + r.amount, 0n);
  const refundWallets = new Set([...d.refunds.values()].map((r) => r.buyer.toLowerCase()));
  const neverComplained = state.claimant ? [...refundWallets].filter((w) => w !== state.claimant!.toLowerCase()).length : refundWallets.size;
  const agreeable = filed.filter((s) => labels.has(s.disputeId!) && (s.ruling === 1 || s.ruling === 2));
  const agreed = agreeable.filter((s) => agreesWithLabel(s.ruling, labels.get(s.disputeId!)!)).length;
  // "One AI juror account held all the seats" holds only while every vote in these cases is by TESTNET_JUROR (the same test as SalePanel).
  const otherJuror = !ff && otherJurorVoted(agreeable.map((s) => s.disputeId!), votes.data, TESTNET_JUROR);
  const selSlot = sel !== null ? sample[sel] : null;
  const pct = percentText(state.liable, state.decided);
  const badge = badgeOf(phase);
  // Smoke and B were taken off the VRF subscription on 5 Dec (RETIRED_VAULTS): no epoch of theirs can reach court now.
  const retired = isRetiredVault(vault);
  // The fast-forward vault was taken off the same subscription on 5 Dec: an epoch of it with no random draw requested
  // will not get one (epoch 0, the completed run, has its draw and is unaffected).
  const ffNoDraw = !!ff && !failSafe && ffwdAwaitsNoDraw(d.timeline);
  const releasedTx = d.timeline.find((s) => s.key === "released")?.txs[0];
  // Only an epoch the watchdog agent itself claimed has a published note; vault A epoch 0 was claimed from the same
  // wallet by the night-1 ops scripts, so it stays a "buyer claim".
  const wdNote = watchdogClaimNote(vault, state.n, state.claimant, WATCHDOG);
  const wdName = AGENTS.find((a) => a.role === "watchdog" && a.address?.toLowerCase() === state.claimant?.toLowerCase())?.name ?? null;
  // Night-1 labels reached the public repo at 20:04 UTC on 3 Dec, before those rulings were final (N2-M5); later ones did not.
  const labelsEarly = !ff && agreeable.some((s) => LABELS_PUBLIC_BEFORE_RULING.has(s.disputeId!));
  const exposure = labelsEarly ? agreeable.map((s) => LABEL_EXPOSURE[s.disputeId!]).find(Boolean) : undefined;
  // The claim step names the watchdog agent when it opened the claim itself (same check as the header's "Sent to court
  // by"); vault A epoch 0, claimed from its wallet by an ops script, keeps "a buyer".
  const timeline = useMemo(
    () => {
      const steps = withConversionStep(d.timeline, [...conversions.values()]).map((s) =>
        s.key === "origin" && s.state === "done" && d.origin === "claim" && wdNote ? { ...s, detail: "the watchdog agent (one of the buyers) opened a claim and posted the court fees" } : s,
      );
      return ffNoDraw ? ffwdNoRunTimeline(steps) : steps;
    },
    [d.timeline, conversions, wdNote, d.origin, ffNoDraw],
  );

  const headline = failSafe
    ? failSafeHeadline(failSafe, state.status === "Settled")
    : ffNoDraw && phase === "open"
      ? ffwdNoRunHeadline(state.sales)
      : headlineOf(phase, { court: d.court, liable: state.liable, decided: state.decided, sales: state.sales, sampled: counting.length, refundedSales: d.refundedSales, auditBps: info.auditBps });
  const punch: React.ReactNode = failSafe
    ? phase === "distributing"
      ? `Refunds are being paid: ${d.refundedSales} of ${state.sales} sales so far.`
      : null
    : phase === "refunded"
      ? d.origin === "audit"
        ? ff
          ? `${refundWallets.size} buyers never complained; the epoch was audited anyway, so the Claude juror judged ${state.decided}.`
          : `${refundWallets.size} buyers never complained; ${info.auditBps >= 10000 ? "this vault was set to audit every epoch, so it went to court" : "the audit lottery sent it to court"}.`
        : `${neverComplained} of ${refundWallets.size} never complained. ${ff ? "The Claude juror" : external ? "The external arbitrator" : "Kleros"} judged ${state.decided}.`
      : phase === "distributing"
        ? `Refunds are being paid: ${d.refundedSales} of ${state.sales} sales so far.`
        : phase === "in-court" && ruledSoFar + votedIn > 0
          ? `${ff ? "The Claude juror" : external ? "The external arbitrator" : "Kleros"} has ruled on ${ruledSoFar} of ${counting.length}${votedIn ? `; jurors have voted on ${votedIn} more` : ""}${appealEnd ? `; the appeal window closes ${fmtTime(appealEnd)}` : ""}.`
          : null;
  const punchTone = phase === "refunded" || phase === "distributing" ? "text-refund-ink" : "text-ink";

  return (
    <div>
      <nav aria-label="Breadcrumb" className="text-xs text-muted">
        <Link href="/#cls-h" className="link">
          Results
        </Link>{" "}
        / {ff ? FFWD_LABEL : ensName ? <Link href={sellerHref(ensName)} className="link">{ensName}</Link> : known ? `${info.sellerName} (${vaultLabel(info.key)})` : "unlisted contract"}{" "}
        <span className="whitespace-nowrap">/ epoch {state.n}</span>
      </nav>

      {ff && <FfwdNote className="mt-4 max-w-3xl" mockArbitrator={ff.mockArbitrator} />}

      {!known && (
        <div role="note" className="mt-4 max-w-3xl rounded-md border border-liable/50 bg-liable-soft p-3 text-sm">
          <p className="font-semibold text-liable-ink">Not a Bellwether vault this site knows.</p>
          <p className="mt-1">
            <span className="font-mono">{vault}</span> is not one of the vaults deployed by Bellwether (packages/ops/deployments). Everything below is whatever
            that contract returns, including its name (&ldquo;{info.sellerName}&rdquo;) and any dispute ids.
          </p>
        </div>
      )}

      {retired && (
        <div role="note" className="mt-4 max-w-3xl rounded-md border border-line bg-surface p-3 text-sm">
          <p className="font-semibold">Retired on 5 Dec: this vault can no longer send an epoch to court.</p>
          <p className="mt-1">
            Before our 5 Dec run on vault A (epoch 3), it was taken off the shared Chainlink VRF subscription (the random draw) and its court-fee pool was withdrawn, so
            outsiders could not force court cases on it. Results ruled before then are unchanged. For any other epoch, the random draw, audit and court
            steps this page describes cannot happen: a sale paid into this vault now would be refunded in full, 7 days after its holdback ends.
          </p>
        </div>
      )}

      <header className="mt-3 max-w-3xl">
        <Eyebrow>
          {ff ? `${displaySellerName(info.sellerName)} · ${FFWD_LABEL}` : known ? `${info.sellerName} · ${vaultLabel(info.key)}` : "Unlisted contract"}&nbsp;· epoch&nbsp;{state.n}
        </Eyebrow>
        <h1 className="mt-2 text-balance font-serif text-3xl leading-tight sm:text-4xl">{headline}</h1>
        {punch && <p className={`mt-2 text-balance font-serif text-xl sm:text-2xl ${punchTone}`}>{punch}</p>}
        {known && info.key === "smoke" && (
          <p className="mt-2 text-sm text-muted">
            A smoke test is a small check that everything works: this vault ran 3 sales through the whole loop (sale, random pick, Kleros case, refund) on
            3&nbsp;Dec, alongside the first real runs (vault A and vault B, epoch 0). It uses the {info.sellerName} name but is not counted in that seller&rsquo;s
            ENS record; the home page totals do include it.
          </p>
        )}
        <dl className="tnum mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <div>
            <dt className="text-xs text-muted">Sales</dt>
            <dd>
              <SourceLink href={arbiscanEvents(vault)}>
                {state.sales} × {formatUsdc(price)} USDC
              </SourceLink>
            </dd>
          </div>
          {counting.length > 0 && (
            <div>
              <dt className="text-xs text-muted">Judged by {ff ? "the Claude juror (not Kleros)" : external ? "an external arbitrator (not Kleros)" : "Kleros"}</dt>
              <dd>
                {counting.length} of {state.sales}
              </dd>
            </div>
          )}
          {final && (
            <div>
              <dt className="text-xs text-muted">Not as promised</dt>
              <dd className={state.liable > 0 ? "font-semibold text-liable-ink" : ""}>{state.liable}</dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-muted">Sent to court by</dt>
            <dd>
              {d.origin === "claim" ? (
                d.claimTx ? (
                  <TxLink hash={d.claimTx.hash} className="!font-sans">
                    {wdNote ? "the watchdog agent's claim" : "buyer claim"}
                  </TxLink>
                ) : wdNote ? (
                  "the watchdog agent's claim"
                ) : (
                  "buyer claim"
                )
              ) : d.origin === "audit" ? (
                ff
                  ? "audit (every fast-forward epoch)"
                  : info.auditBps >= 10000
                    ? "the audit (this vault was set to audit every epoch)"
                    : `audit lottery (this vault audits ${(info.auditBps / 100).toFixed(0)}% of epochs)`
              ) : d.origin === "none" ? (
                <span className="text-muted">nobody: no claim, not audited</span>
              ) : phase === "empty" ? (
                <span className="text-muted">nobody: it closed with no sales</span>
              ) : (
                <span className="text-muted">{ffNoDraw ? "nobody (no new runs)" : "nobody yet"}</span>
              )}
            </dd>
          </div>
          <div className="flex flex-col justify-end gap-1 text-xs">
            <dt className="sr-only">Status</dt>
            <dd className="flex flex-wrap items-center gap-2">
              <Badge tone={badge.tone}>{badge.text}</Badge>
              <span className="text-muted">
                Vault <AddrLink address={vault} /> · read <Ago ms={d.readAt} />{" "}
                {/* aria-disabled, not disabled: a disabled button drops keyboard focus to the page. */}
                <button
                  type="button"
                  onClick={() => {
                    if (!refreshing) refresh();
                  }}
                  aria-disabled={refreshing || undefined}
                  className="link ml-1 underline aria-disabled:no-underline aria-disabled:opacity-70"
                >
                  {refreshing ? "refreshing…" : "refresh"}
                </button>
              </span>
            </dd>
          </div>
        </dl>
      </header>

      <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr),22rem]">
        <section aria-labelledby="grid-h" className="min-w-0 rounded-lg border border-line bg-surface p-4 lg:col-start-1 lg:row-start-1">
          {d.sales.length ? (
            <DotGrid
              sales={d.sales}
              refunds={d.refunds}
              sample={sample}
              kleros={d.kleros}
              court={d.court}
              conversions={conversions}
              onSelect={openPanel}
              selectedSlot={sel}
              header={
                <>
                  <h2 id="grid-h" className="text-balance font-serif text-xl">
                    {counting.length
                      ? `${ff ? "The Claude juror" : "The court"} sees only the squares. ${
                          phase === "clean"
                            ? "It found them all as promised, so no dot is refunded."
                            : phase === "refunded" || phase === "distributing"
                              ? "The refund reaches every dot."
                              : "Any refund will reach every dot."
                        }`
                      : "Every sale in the epoch."}
                  </h2>
                  <p className="text-sm text-muted">Every sale in the epoch · one dot per sale</p>
                </>
              }
            />
          ) : (
            <>
              <h2 id="grid-h" className="font-serif text-xl">
                Every sale in the epoch.
              </h2>
              <p className="mt-2 text-muted">{phase === "empty" ? "No sales: the epoch closed without any." : "No sales yet."}</p>
            </>
          )}
        </section>

        <aside className="space-y-6 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <section aria-labelledby="hr-h" className="rounded-lg border border-line bg-surface p-4">
            <h2 id="hr-h" className="text-sm font-semibold">
              {failSafe ? "Harm rate" : ff ? "Harm rate measured by the Claude juror (not Kleros)" : external ? "Harm rate (external arbitrator, not Kleros)" : "Court-measured harm rate"}
            </h2>
            {failSafe ? (
              <>
                <p className="tnum mt-1 font-serif text-6xl leading-none">
                  {d.finalizeTx ? <TxLink hash={d.finalizeTx.hash} className="!font-serif">Fail-safe</TxLink> : "Fail-safe"}
                </p>
                <p className="mt-2 text-sm">= 100% back to every buyer</p>
                <p className="mt-1 text-sm text-muted">
                  {failSafe === "expired"
                    ? "The vault expired this epoch after a timeout, so it counts as 1 of 1 by rule. No court measured it."
                    : failSafe === "equivocation"
                      ? "Someone proved the seller signed two different answers for one sale, so the vault rules the epoch 1 of 1. No court measured it."
                      : "Every case was refused, so the vault rules the epoch 1 of 1. No court measured it."}
                </p>
              </>
            ) : h ? (
              <>
                <p className="tnum mt-1 font-serif text-6xl leading-none">
                  {d.finalizeTx ? <TxLink hash={d.finalizeTx.hash} className="!font-serif">{shown!.text}</TxLink> : shown!.text}
                </p>
                <p className="mt-2 text-sm">{state.liable > 0 ? `= ${pct} back to every buyer` : "= nothing back: every judged sale as promised"}</p>
                {!shown!.exact && (
                  <p className="mt-1 text-xs text-muted">
                    Exactly {state.liable}/{state.decided}. {ff ? "A record would round it up to" : "The ENS record rounds it up to"} {shown!.stored}; the refund uses the exact share.
                  </p>
                )}
                <p className="tnum mt-1 text-sm text-muted">
                  {h.liable} of {h.decided} judged not as promised · 95% interval {h.ciText.replace("-", "–")} (Wilson)
                </p>
                <div className="mt-2">
                  <HarmGauge h={h} caption={`Shaded: the range the true rate plausibly lies in, given only ${h.decided} case${h.decided === 1 ? "" : "s"}.`} />
                </div>
                {planted && <p className="mt-2 text-xs text-muted">{planted}</p>}
                {ff && <p className="mt-2 text-xs text-muted">A fast-forward number: it is not written to ENS and is not part of any seller&rsquo;s record, which counts Kleros rulings only.</p>}
              </>
            ) : (
              <>
                <p className="mt-1 font-serif text-6xl leading-none text-muted">{counting.length ? "Pending" : "—"}</p>
                <p className="tnum mt-2 text-sm text-muted">
                  {phase === "released" || phase === "no-court"
                    ? "No court for this epoch, so no harm rate."
                    : phase === "empty"
                      ? "No sales, so no sample and no harm rate."
                      : retired && !counting.length
                        ? "Retired vault: no sample can be drawn, so no harm rate."
                      : ffNoDraw && !counting.length
                        ? "No new fast-forward runs, so no sample and no harm rate."
                    : counting.length
                      ? votedIn > 0
                        ? `Votes in on ${ruledSoFar + votedIn} of ${counting.length}${ruledSoFar ? ` (${ruledSoFar} ruled)` : ""} ${inAppeal ? " · appeal window open; the rate is final when Kleros executes the rulings." : " · appeal window closed; waiting for the rulings to be executed."}`
                        : `${ruledSoFar} of ${counting.length} cases ruled so far; the rate is set when all are in.`
                      : "No sample drawn yet."}
                </p>
                <div className="mt-3">
                  <HarmGauge h={null} />
                </div>
              </>
            )}
          </section>

          <section aria-labelledby="rf-h" className="rounded-lg border border-line bg-surface p-4">
            <h2 id="rf-h" className="text-sm font-semibold">
              Refund
            </h2>
            {phase === "refunded" || phase === "distributing" ? (
              <>
                <p className="tnum mt-1 flex flex-wrap items-baseline gap-x-1 font-serif text-5xl leading-none text-refund-ink">
                  <span>{formatUsdc(perBuyer)}</span>
                  <span className="font-sans text-base leading-snug text-muted">USDC back per {formatUsdc(price)} sale</span>
                </p>
                {phase === "refunded" ? (
                  <>
                    <p className="tnum mt-3 text-sm">
                      {pct} of what each buyer paid, to {refundWallets.size} wallet{refundWallets.size === 1 ? "" : "s"}; total{" "}
                      <SourceLink href={arbiscanEvents(vault)}>{formatUsdc(refundedTotal)} USDC</SourceLink>.
                    </p>
                    <p className="mt-2 text-sm text-ink">
                      {d.origin === "audit" ? (
                        ff
                          ? "None of them complained."
                          : info.auditBps >= 10000
                            ? "None of them complained: this vault was set to audit every epoch, so it went to court."
                            : "None of them complained: the audit lottery sent this epoch to court."
                      ) : (
                        <>
                          {neverComplained} of them never complained
                          {state.claimant ? (
                            <>
                              ; one buyer (<AddrLink address={state.claimant} />) opened the claim
                              {!wdNote && scriptFiledClaim(vault, state.n) ? " (the watchdog's wallet, used here by a Bellwether ops script, not the watchdog agent)" : ""}.
                            </>
                          ) : (
                            "."
                          )}
                        </>
                      )}
                    </p>
                  </>
                ) : (
                  <p className="tnum mt-3 text-sm">
                    Being paid now: {d.refundedSales} of {state.sales} sales so far ({formatUsdc(refundedTotal)} USDC). Every buyer gets {pct} of what they paid.
                  </p>
                )}
                {d.distributeTxs.length > 0 && (
                  <p className="mt-2 text-xs leading-6 text-muted">
                    Paid in{" "}
                    {d.distributeTxs.map((t, i) => (
                      <span key={t.hash}>
                        {i > 0 && ", "}
                        <TxLink hash={t.hash} />
                      </span>
                    ))}
                  </p>
                )}
              </>
            ) : phase === "clean" ? (
              <p className="mt-2 text-sm">
                No sampled sale was judged not as promised, so nothing is refunded. The seller {state.released ? "was paid" : "gets"} the epoch&rsquo;s revenue,{" "}
                {formatUsdc(state.revenue)} USDC
                {releasedTx ? (
                  <>
                    {" "}
                    (<TxLink hash={releasedTx.hash} className="!font-sans">released</TxLink>)
                  </>
                ) : null}
                .
              </p>
            ) : phase === "released" ? (
              <p className="mt-2 text-sm">
                No court: the seller was paid {formatUsdc(state.revenue)} USDC after the holdback
                {releasedTx ? (
                  <>
                    {" "}
                    (<TxLink hash={releasedTx.hash} className="!font-sans">Released tx</TxLink>)
                  </>
                ) : null}
                .
              </p>
            ) : phase === "no-court" ? (
              <p className="mt-2 text-sm">
                No claim and not audited: {formatUsdc(state.revenue)} USDC goes to the seller once the holdback ends
                {state.holdbackEnd ? ` (${fmtTime(state.holdbackEnd)})` : ""}.
              </p>
            ) : phase === "empty" ? (
              <p className="mt-2 text-sm">No sales, so nothing was held in the vault and nothing is refunded or paid out.</p>
            ) : retired && (phase === "open" || phase === "holdback" || phase === "claims-closed") ? (
              <p className="mt-2 text-sm text-muted">
                Sales so far ({formatUsdc(state.revenue)} USDC) are held in the vault, not paid to the seller. This vault is retired (see the note above), so no
                court can rule on them: every buyer would be refunded in full, 7 days after the holdback ends.
              </p>
            ) : ffNoDraw && phase === "open" && state.sales === 0 ? (
              <p className="mt-2 text-sm text-muted">{FFWD_NO_RUN_REFUND}</p>
            ) : phase === "open" ? (
              <p className="mt-2 text-sm text-muted">
                Sales so far ({formatUsdc(state.revenue)} USDC) are held in the vault, not paid to the seller. If {ff ? "the Claude juror (not Kleros)" : "a court"} later
                judges some of the sampled sales not as promised, that share (the harm rate) is refunded to every buyer: {refundExample}.
              </p>
            ) : (
              <p className="mt-2 text-sm text-muted">
                {formatUsdc(state.revenue)} USDC is held in the vault{" "}
                {phase === "holdback"
                  ? `through the holdback, and until ${ff ? "the Claude juror" : "the court"} rules if a buyer claims or the audit picks it`
                  : `until ${ff ? "the Claude juror" : "the court"} rules`}
                . The share of sampled sales judged not as promised (the harm rate) is refunded to every buyer: {refundExample}.
              </p>
            )}
          </section>
        </aside>
        {/* Under the dots on wide screens (fills the space beside the tall side column); after the side column on phones. */}
        {conversions.size > 0 && (
          <div className="min-w-0 lg:col-start-1 lg:row-start-2">
            <EpochConversions conv={conversions} refunds={d.refunds} />
          </div>
        )}
        {/* On a slow or rate-limited connection, say the Uniswap read is still running or failed, instead of showing nothing. */}
        {!ff && d.refunds.size > 0 && conversions.size === 0 && conv.status !== "ok" && (
          <div className="min-w-0 lg:col-start-1 lg:row-start-2">
            {conv.status === "loading" ? (
              <p className="text-sm text-muted" role="status">
                Checking whether any of these refunds were then taken in ETH via Uniswap v4&hellip;
              </p>
            ) : (
              <ErrorBox error={conv.error} onRetry={conv.retry} what="the Uniswap v4 swaps of these refunds" />
            )}
          </div>
        )}
      </div>

      {wdNote && (
        <WatchdogStrip note={wdNote} name={wdName} claimant={state.claimant} sales={d.sales} sample={sample} kleros={d.kleros} ruled={final} />
      )}

      <section aria-labelledby="smp-h" className="mt-10">
        <div>
          <h2 id="smp-h" className="font-serif text-2xl">
            The sample
          </h2>
          {agreeable.length > 0 && (
            <p className="mt-2 max-w-3xl text-sm">
              {ff ? (
                "The Claude juror agreed"
              ) : otherJuror ? (
                "The Kleros testnet jurors agreed"
              ) : (
                <>
                  The <SourceLink href={arbiscanAddress(TESTNET_JUROR)}>testnet AI juror</SourceLink> agreed
                </>
              )}{" "}
              with the planted label{" "}
              <span className="tnum font-semibold">
                {agreed}/{agreeable.length}
              </span>
              <span className="text-muted">
                {ff
                  ? " (the content plan with these labels was in the public repo before the ruling; the Claude juror saw only the case files)"
                  : otherJuror
                    ? " (more than one juror account voted in these cases; open a case below to see each juror's vote). This shows the pipeline ran end to end, not how accurate a court is."
                    : " (one AI juror account held all 3 seats; it rules on every court-8 testnet case). This shows the pipeline ran end to end, not how accurate a court is."}
                {!ff && (
                  <>
                    {" "}
                    <Link className="link" href="/mechanism/#one-juror">
                      Who runs this juror, and how far to trust it
                    </Link>
                    .
                  </>
                )}
                {!ff &&
                  (labelsEarly ? (
                    <>
                      {" "}
                      {exposure ?? "These labels were in our public repo before the rulings were final"} (see our{" "}
                      <a className="link" href={NIGHT2_REVIEW_URL} target="_blank" rel="noopener noreferrer">
                        security review, item N2-M5<span className="sr-only"> (opens in a new tab)</span>
                      </a>
                      ).
                    </>
                  ) : (
                    " Labels were published only after the rulings."
                  ))}
                {kinds.size > 0 && " Cheats are of two kinds: a wrong citation (a true statement citing a section that does not say it) or a false statement (the right section cited for a statement it contradicts)."}
                {oneKindNote(kinds)}
              </span>
            </p>
          )}
        </div>
        {labels.size > 0 && (
          <p className="mt-2 max-w-3xl text-sm text-muted">
            <strong className="font-medium text-ink">Planted label</strong> is our answer key. This is a demo, so we set the seller agent to give some answers
            that the source it cites does not back up, on purpose (&ldquo;cheat&rdquo;), and recorded which ones; the rest are &ldquo;honest&rdquo;. The labels
            were not in the case files the juror ruled on; they are shown here so you can check each ruling against them.
          </p>
        )}
        {sample.some((s) => !s.primary) && (
          <p className="mt-2 max-w-3xl text-sm text-muted">
            <strong className="font-medium text-ink">Spares</strong> are backup sales, drawn at random at the same time as the others. A spare goes to court only
            if a case ends with no verdict (the jurors refuse, tie, or nobody votes), and then it takes that case&rsquo;s place. An &ldquo;Unused spare&rdquo; has
            not been sent to court, so it does not count toward the refund.
          </p>
        )}
        {sample.length === 0 && phase === "empty" ? (
          <p className="mt-2 text-muted">No sample: the epoch closed with no sales, so there was nothing to draw.</p>
        ) : sample.length === 0 && retired ? (
          <p className="mt-2 text-muted">No sample drawn. This vault is retired (see the note above), so no sample can be drawn for this epoch.</p>
        ) : sample.length === 0 && ffNoDraw ? (
          <p className="mt-2 text-muted">{FFWD_NO_NEW_RUNS}</p>
        ) : sample.length === 0 ? (
          <p className="mt-2 text-muted">No sample drawn yet. Sales are drawn by Chainlink VRF after the epoch closes, and only if{" "}
            {ff
              ? "the epoch is audited, which every fast-forward epoch is"
              : info.auditBps >= 10000
                ? "a buyer claims or the epoch is audited (this vault audits every epoch)"
                : info.auditBps > 0
                  ? "a buyer claims or the audit lottery picks the epoch"
                  : "a buyer claims (this vault runs no audit lottery)"}
            .
          </p>
        ) : (
          <>
          {/* Phones: one card per slot, so the ruling and the label are never cut off by a scrolling table. */}
          <ul className="mt-4 divide-y divide-line rounded-lg border border-line bg-surface sm:hidden">
            {sample.map((s) => {
              const lab = s.disputeId ? labels.get(s.disputeId) : undefined;
              const ag = lab ? agreesWithLabel(s.ruling, lab) : null;
              return (
                <li key={s.slot} className="tnum flex items-start justify-between gap-3 px-3 py-3 text-sm">
                  <div className="min-w-0 space-y-1">
                    <p>
                      {s.disputeId ? ff ? <span>Mock case #{s.disputeId}</span> : external ? <span>Dispute #{s.disputeId}</span> : <CaseLink id={s.disputeId}>Case #{s.disputeId}</CaseLink> : <span className="text-muted">No case</span>}
                      <span className="text-muted">
                        {" "}
                        · sale {s.saleIndex + 1} of {state.sales}
                      </span>
                    </p>
                    <p className="text-xs text-muted">
                      {slotText(s, state.court.primary)}
                      {lab ? ` · planted label: ${labelText(lab, kinds.get(s.disputeId!))}${ag === null ? "" : ag ? ", agreed" : ", disagreed"}` : ""}
                    </p>
                    <RulingBadge s={s} kleros={s.disputeId ? d.kleros.get(s.disputeId) : undefined} />
                  </div>
                  {s.state !== "unused-spare" && (
                    <button type="button" onClick={() => openPanel(s.slot)} aria-haspopup="dialog" className="shrink-0 rounded border border-line px-3 py-1.5 text-xs hover:bg-sunken" aria-label={`Open sale ${s.saleIndex + 1}${s.disputeId ? `, ${ff ? "mock case" : "case"} ${s.disputeId}` : ""}`}>
                      Open
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="relative mt-4 hidden overflow-x-auto rounded-lg border border-line bg-surface sm:block">
            <table className="tnum w-full min-w-[36rem] text-left text-sm">
              <thead className="border-b border-line text-xs uppercase tracking-[0.08em] text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Slot</th>
                  <th scope="col" className="px-3 py-2 font-medium">Sale</th>
                  <th scope="col" className="px-3 py-2 font-medium">{ff ? "Mock case (not Kleros)" : external ? "Dispute (external arbitrator)" : "Kleros case"}</th>
                  <th scope="col" className="px-3 py-2 font-medium">Ruling</th>
                  {labels.size > 0 && <th scope="col" className="px-3 py-2 font-medium">Planted label</th>}
                  <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {sample.map((s) => {
                  const lab = s.disputeId ? labels.get(s.disputeId) : undefined;
                  const ag = lab ? agreesWithLabel(s.ruling, lab) : null;
                  return (
                    <tr key={s.slot} className="border-b border-line last:border-0">
                      <td className="whitespace-nowrap px-3 py-2 text-muted">{slotText(s, state.court.primary)}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {s.saleIndex + 1} of {state.sales}
                      </td>
                      <td className="px-3 py-2">{s.disputeId ? ff || external ? `#${s.disputeId}` : <CaseLink id={s.disputeId}>#{s.disputeId}</CaseLink> : <span className="text-muted">—</span>}</td>
                      <td className="px-3 py-2">
                        <RulingBadge s={s} kleros={s.disputeId ? d.kleros.get(s.disputeId) : undefined} />
                      </td>
                      {labels.size > 0 && (
                        <td className="px-3 py-2">{lab ? `${labelText(lab, kinds.get(s.disputeId!))}${ag === null ? "" : ag ? ", agreed" : ", disagreed"}` : <span className="text-muted">—</span>}</td>
                      )}
                      <td className="px-3 py-2 text-right">
                        {s.state !== "unused-spare" && (
                          <button type="button" onClick={() => openPanel(s.slot)} aria-haspopup="dialog" className="rounded border border-line px-2 py-1 text-xs hover:bg-sunken" aria-label={`Open sale ${s.saleIndex + 1}${s.disputeId ? `, ${ff ? "mock case" : "case"} ${s.disputeId}` : ""}`}>
                            Open
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      <section aria-labelledby="tl-h" className="mt-10">
        <h2 id="tl-h" className="font-serif text-2xl">
          Timeline
        </h2>
        <Timeline steps={timeline} refunds={phase === "refunded"} />
      </section>

      <p className="mt-10 text-sm text-muted">
        Other epochs of this vault:{" "}
        {otherEpochs(info.currentEpoch, state.n, !!known)
          .map((i, j) => (
            <span key={i}>
              {j > 0 && " · "}
              <Link className="link" href={epochHref(vault, i)}>
                epoch {i}
              </Link>
            </span>
          ))}
        {" · "}
        <SourceLink href={arbiscanAddress(vault)}>vault on Arbiscan</SourceLink>
      </p>

      {selSlot && (
        <SalePanel
          slot={selSlot}
          sale={d.sales[selSlot.saleIndex]}
          totalSales={state.sales}
          primaryCount={state.court.primary}
          kleros={selSlot.disputeId ? d.kleros.get(selSlot.disputeId) : undefined}
          fileTx={selSlot.disputeId ? d.fileTxs.get(selSlot.disputeId)?.hash : undefined}
          evidence={{ status: evid.status, data: selSlot.disputeId ? evid.data?.get(selSlot.disputeId) : undefined }}
          votes={{ status: votes.status, data: selSlot.disputeId ? votes.data?.get(selSlot.disputeId) : [] }}
          label={selSlot.disputeId ? labels.get(selSlot.disputeId) : undefined}
          cheatKind={selSlot.disputeId ? kinds.get(selSlot.disputeId) : undefined}
          ffwd={ff ? { mockArbitrator: ff.mockArbitrator, ruling: ffwdRulingFor(vault, state.n, selSlot), recorded: ffwdRecorded(vault, state.n, selSlot.disputeId) } : null}
          external={external}
          refund={d.refunds.get(selSlot.saleIndex)}
          conversion={conversions.get(selSlot.saleIndex)}
          onClose={closePanel}
          onRetry={() => {
            votes.retry();
            evid.retry();
          }}
        />
      )}
    </div>
  );
}

function slotText(s: { primary: boolean; slot: number; replacesSlot: number | null }, primary: number): string {
  return `${s.primary ? `primary ${s.slot + 1}` : `spare ${s.slot - primary + 1}`}${s.replacesSlot !== null ? ` (for ${s.replacesSlot + 1})` : ""}`;
}

// When the browser last went Back or Forward (see the scroll effect in EpochLoaded).
let lastPopstate = 0;
if (typeof window !== "undefined") window.addEventListener("popstate", () => (lastPopstate = Date.now()));

/** Whether an epoch page should jump to the top when it opens: yes after a link click, no after Back/Forward
 *  (a popstate within the last second), with a #anchor, or with a case panel kept in this history entry. */
export function shouldOpenAtTop(hash: string, panel: number | null, now: number, lastPop: number): boolean {
  return !hash && panel === null && now - lastPop > 1000;
}

// The open case panel's slot, stored in the current browser-history entry (see openPanel in EpochBody).
function panelFromHistory(): number | null {
  if (typeof window === "undefined") return null;
  const v = (window.history.state as { bwPanel?: unknown } | null)?.bwPanel;
  return typeof v === "number" ? v : null;
}
