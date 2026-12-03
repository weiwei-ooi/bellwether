"use client";
// The hero screen: one epoch of one vault, read live. Dots per sale, the sample and its Kleros cases, the
// harm rate with its Wilson interval, the refund, the timeline.
import Link from "next/link";
import { useMemo, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { EpochNotFound, caseFiles, justifications, loadEpoch, isRuled, statusText, type EpochData } from "@/lib/chain";
import { namesByVault } from "@/lib/ens";
import { labelsFor } from "@/lib/groundTruth";
import { agreesWithLabel } from "@/lib/sample";
import { harmRate, formatUsdc, percentText, refundFor } from "@/lib/stats";
import { SITE, arbiscanAddress, arbiscanEvents, epochHref, knownVault, sellerHref } from "@/lib/config";
import { DotGrid } from "./DotGrid";
import { HarmGauge } from "./Gauge";
import { SalePanel } from "./SalePanel";
import { RulingBadge } from "./RulingBadge";
import { Timeline } from "./Timeline";
import { AddrLink, Badge, CaseLink, ErrorBox, Eyebrow, LoadingBlock, SourceLink, TxLink, ago, useAsync } from "./ui";

export function EpochView({ vault, n }: { vault: string; n: number }) {
  if (!isAddress(vault) || !Number.isInteger(n) || n < 0) {
    return <ErrorBox error={new Error("This link needs a vault address (0x…) and an epoch number.")} what="this link" />;
  }
  return <EpochLoaded vault={getAddress(vault)} n={n} />;
}

function EpochLoaded({ vault, n }: { vault: Address; n: number }) {
  const ep = useAsync(() => loadEpoch(vault, n), [vault, n]);
  const names = useAsync(() => namesByVault(SITE.sellers), []);
  if (ep.status === "loading") return <LoadingBlock label={`Reading epoch ${n} of ${knownVault(vault)?.sellerName ?? "the vault"} from Arbitrum Sepolia`} />;
  if (ep.status === "error") {
    if (ep.error instanceof EpochNotFound)
      return (
        <div className="max-w-3xl">
          <Eyebrow>{knownVault(vault)?.sellerName ?? "Vault"} · epoch {n}</Eyebrow>
          <h1 className="mt-2 font-serif text-3xl">This epoch does not exist yet.</h1>
          <p className="mt-3 text-muted">
            {ep.error.message}.{" "}
            <Link className="link" href={epochHref(vault, ep.error.current)}>
              Open epoch {ep.error.current}
            </Link>{" "}
            or <Link className="link" href="/">see every class</Link>.
          </p>
        </div>
      );
    return <ErrorBox error={ep.error} onRetry={ep.retry} />;
  }
  return <EpochBody d={ep.data} ensName={names.data?.get(vault.toLowerCase()) ?? null} onRefresh={ep.retry} />;
}

function EpochBody({ d, ensName, onRefresh }: { d: EpochData; ensName: string | null; onRefresh: () => void }) {
  const { state, info, sample } = d;
  const vault = info.address;
  const [sel, setSel] = useState<number | null>(null);
  const filed = useMemo(() => sample.filter((s) => s.disputeId), [sample]);
  const ids = filed.map((s) => s.disputeId!) as string[];
  const votes = useAsync(() => justifications(ids, d.fromBlock), [ids.join(",")], "vote:");
  const evid = useAsync(() => caseFiles(filed.map((s) => ({ id: s.disputeId!, responseCid: s.responseCid })), d.fromBlock), [ids.join(",")], "evid:");
  const gt = useAsync(() => labelsFor(vault, state.n, state.status, sample), [vault, state.n, state.status, ids.join(",")]);
  const labels = gt.data ?? new Map();

  const ruled = isRuled(state.status) && state.decided > 0;
  const h = ruled ? harmRate(state.liable, state.decided) : null;
  const counting = sample.filter((s) => s.counts);
  const ruledSoFar = counting.filter((s) => s.state === "liable" || s.state === "as-promised").length;
  const price = d.sales[0]?.amount ?? info.price;
  const perBuyer = ruled ? refundFor(price, state.liable, state.decided) : 0n;
  const refundedTotal = [...d.refunds.values()].reduce((a, r) => a + r.amount, 0n);
  const refundWallets = new Set([...d.refunds.values()].filter((r) => r.amount > 0n).map((r) => r.buyer.toLowerCase()));
  const neverComplained = state.claimant ? [...refundWallets].filter((w) => w !== state.claimant!.toLowerCase()).length : refundWallets.size;
  const agreeable = filed.filter((s) => labels.has(s.disputeId!) && (s.ruling === 1 || s.ruling === 2));
  const agreed = agreeable.filter((s) => agreesWithLabel(s.ruling, labels.get(s.disputeId!)!)).length;
  const selSlot = sel !== null ? sample[sel] : null;

  const headline = (() => {
    if (state.status === "Open") return `Open: ${state.sales} sale${state.sales === 1 ? "" : "s"} so far.`;
    if (ruled && state.liable > 0) return `Every buyer was refunded ${percentText(state.liable, state.decided)} of what they paid.`;
    if (ruled) return "The court found every sampled sale as promised. No refunds.";
    if (state.status === "InCourt") return `In court: ${counting.length} of ${state.sales} sales are before Kleros jurors.`;
    if (state.status === "Closed") return d.origin === "claim" ? "Claimed: the sample is being drawn for court." : "Closed: in holdback, open to a claim and the audit lottery.";
    if (state.status === "Settled") return "Settled without court: the seller was paid after the holdback.";
    return `Epoch ${state.n}`;
  })();

  return (
    <div>
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link href="/" className="link">
          Classes
        </Link>{" "}
        / {ensName ? <Link href={sellerHref(ensName)} className="link">{ensName}</Link> : info.sellerName} / epoch {state.n}
      </nav>

      <header className="mt-4 max-w-3xl">
        <Eyebrow>
          {info.sellerName} · {info.key ? `vault ${info.key}` : "vault"} · epoch {state.n}
        </Eyebrow>
        <h1 className="mt-2 text-balance font-serif text-3xl leading-tight sm:text-4xl">{headline}</h1>
        <p className="tnum mt-3 text-muted">
          <SourceLink href={arbiscanEvents(vault)}>{state.sales} sales</SourceLink> at {formatUsdc(price)} USDC ·{" "}
          {counting.length > 0 ? `${counting.length} sampled for Kleros court 8` : `k = ${info.k}`}
          {ruled ? ` · ${state.liable} ruled not as promised` : ruledSoFar ? ` · ${ruledSoFar} of ${counting.length} ruled so far` : ""} ·{" "}
          {d.origin === "claim" ? (
            <>
              origin: <span className="text-ink">buyer claim</span>
              {d.claimTx && (
                <>
                  {" "}
                  (<TxLink hash={d.claimTx.hash} className="!font-sans">claim tx</TxLink>)
                </>
              )}
            </>
          ) : d.origin === "audit" ? (
            <>
              origin: <span className="text-ink">random audit</span> ({(info.auditBps / 100).toFixed(0)}% audit rate)
            </>
          ) : d.origin === "none" ? (
            "no claim, not audited"
          ) : (
            "origin: pending"
          )}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <Badge tone={state.status === "InCourt" ? "pending" : "neutral"}>status: {statusText(state.status)}</Badge>
          <span className="text-muted">
            Vault <AddrLink address={vault} /> · read {ago(d.readAt)}{" "}
            <button type="button" onClick={onRefresh} className="link ml-1 underline">
              refresh
            </button>
          </span>
        </div>
      </header>

      <div className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr),22rem]">
        <section aria-labelledby="grid-h" className="min-w-0 rounded-lg border border-line bg-surface p-4">
          <h2 id="grid-h" className="text-sm font-semibold">
            Every sale in the epoch
          </h2>
          <p className="mb-4 text-sm text-muted">One dot per sale. The court sees only the squares; the refund reaches every dot.</p>
          {d.sales.length ? (
            <DotGrid sales={d.sales} refunds={d.refunds} sample={sample} onSelect={setSel} selectedSlot={sel} />
          ) : (
            <p className="text-muted">No sales yet.</p>
          )}
        </section>

        <aside className="space-y-6">
          <section aria-labelledby="hr-h" className="rounded-lg border border-line bg-surface p-4">
            <h2 id="hr-h" className="text-sm font-semibold">
              Court-measured harm rate
            </h2>
            {h ? (
              <>
                <p className="tnum mt-2 font-serif text-4xl">
                  {d.finalizeTx ? <TxLink hash={d.finalizeTx.hash} className="!font-serif">{h.rateText}</TxLink> : h.rateText}
                </p>
                <p className="tnum text-sm text-muted">
                  {h.liable} of {h.decided} ruled not as promised · 95% interval {h.ciText.replace("-", "–")} (Wilson)
                </p>
                <div className="mt-3">
                  <HarmGauge h={h} />
                </div>
                <p className="mt-1 text-xs text-muted">Shaded: the range the true rate plausibly lies in, given only {h.decided} case{h.decided === 1 ? "" : "s"}.</p>
              </>
            ) : (
              <>
                <p className="mt-2 font-serif text-4xl text-muted">{counting.length ? "Pending" : "—"}</p>
                <p className="tnum text-sm text-muted">
                  {counting.length ? `${ruledSoFar} of ${counting.length} cases ruled so far; the rate is set when all are in` : "no sample drawn yet"}
                </p>
                <div className="mt-3">
                  <HarmGauge h={null} pending="No harm rate yet: the court has not ruled." />
                </div>
              </>
            )}
          </section>

          <section aria-labelledby="rf-h" className="rounded-lg border border-line bg-surface p-4">
            <h2 id="rf-h" className="text-sm font-semibold">
              Refund
            </h2>
            {ruled && state.liable > 0 ? (
              <>
                <p className="mt-2 font-serif text-2xl leading-snug">
                  Every buyer refunded <span className="text-refund-ink">{percentText(state.liable, state.decided)}</span> of what they paid
                </p>
                <p className="tnum mt-2 text-sm">
                  {formatUsdc(perBuyer)} USDC back on {formatUsdc(price)} paid, to {refundWallets.size} wallet{refundWallets.size === 1 ? "" : "s"}; total{" "}
                  <SourceLink href={arbiscanEvents(vault)}>{formatUsdc(refundedTotal)} USDC</SourceLink>.
                </p>
                <p className="mt-1 text-sm text-muted">
                  {neverComplained} of them never complained{state.claimant ? <>; one buyer (<AddrLink address={state.claimant} />) opened the claim.</> : "; the audit lottery sent this epoch to court."}
                </p>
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
            ) : ruled ? (
              <p className="mt-2 text-sm">0 liable: nothing to refund. The seller keeps the epoch&rsquo;s revenue ({formatUsdc(state.revenue)} USDC).</p>
            ) : (
              <p className="mt-2 text-sm text-muted">
                {formatUsdc(state.revenue)} USDC is held in the vault until the court rules. If it finds a share r of the sample not as promised, every buyer gets r of what they paid back.
              </p>
            )}
          </section>
        </aside>
      </div>

      <section aria-labelledby="smp-h" className="mt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="smp-h" className="font-serif text-2xl">
            The sample
          </h2>
          {agreeable.length > 0 && (
            <p className="text-sm">
              Court agreed with the planted label{" "}
              <span className="tnum font-semibold">
                {agreed}/{agreeable.length}
              </span>
              <span className="text-muted"> (labels published only after the ruling)</span>
            </p>
          )}
        </div>
        {sample.length === 0 ? (
          <p className="mt-2 text-muted">No sample drawn yet. Sales are drawn by Chainlink VRF after the epoch closes, and only if a buyer claims or the audit lottery picks the epoch.</p>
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
                      {s.disputeId ? <CaseLink id={s.disputeId}>Case #{s.disputeId}</CaseLink> : <span className="text-muted">No case</span>}
                      <span className="text-muted">
                        {" "}
                        · sale {s.saleIndex + 1} of {state.sales}
                      </span>
                    </p>
                    <p className="text-xs text-muted">
                      {slotText(s, state.court.primary)}
                      {lab ? ` · planted label: ${lab}${ag === null ? "" : ag ? ", agreed" : ", disagreed"}` : ""}
                    </p>
                    <RulingBadge s={s} />
                  </div>
                  {s.state !== "unused-spare" && (
                    <button type="button" onClick={() => setSel(s.slot)} className="shrink-0 rounded border border-line px-3 py-1.5 text-xs hover:bg-sunken" aria-label={`Open sale ${s.saleIndex + 1}${s.disputeId ? `, case ${s.disputeId}` : ""}`}>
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
                  <th scope="col" className="px-3 py-2 font-medium">Kleros case</th>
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
                      <td className="px-3 py-2">{s.disputeId ? <CaseLink id={s.disputeId}>#{s.disputeId}</CaseLink> : <span className="text-muted">—</span>}</td>
                      <td className="px-3 py-2">
                        <RulingBadge s={s} />
                      </td>
                      {labels.size > 0 && (
                        <td className="px-3 py-2">{lab ? `${lab}${ag === null ? "" : ag ? ", agreed" : ", disagreed"}` : <span className="text-muted">—</span>}</td>
                      )}
                      <td className="px-3 py-2 text-right">
                        {s.state !== "unused-spare" && (
                          <button type="button" onClick={() => setSel(s.slot)} className="rounded border border-line px-2 py-1 text-xs hover:bg-sunken" aria-label={`Open sale ${s.saleIndex + 1}${s.disputeId ? `, case ${s.disputeId}` : ""}`}>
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
        <Timeline steps={d.timeline} />
      </section>

      <p className="mt-10 text-sm text-muted">
        Other epochs of this vault:{" "}
        {Array.from({ length: info.currentEpoch + 1 }, (_, i) => i)
          .filter((i) => i !== state.n)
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
          onClose={() => setSel(null)}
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
