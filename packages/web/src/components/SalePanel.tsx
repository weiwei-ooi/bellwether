"use client";
// Side panel for one sampled sale: the question, the seller's answer, the cited excerpt (from the Case file
// evidence on chain), and each juror's justification (DisputeKitClassic VoteCast). Everything is text.
import { useEffect, useRef } from "react";
import type { CaseEvidence, Justification, KlerosStatus, SaleRow } from "@/lib/chain";
import { periodName, RULING_TEXT, type SampledSale } from "@/lib/sample";
import type { Label } from "@/lib/groundTruth";
import { agreesWithLabel } from "@/lib/sample";
import { ipfsGatewayUrl, safeCitationUrl } from "@/lib/safe";
import { formatUsdc } from "@/lib/stats";
import { AddrLink, Badge, CaseLink, Skeleton, SourceLink, TxLink } from "./ui";
import { RulingBadge } from "./RulingBadge";

type Props = {
  slot: SampledSale;
  sale: SaleRow | undefined;
  totalSales: number;
  primaryCount: number;
  kleros: KlerosStatus | undefined;
  fileTx: string | undefined;
  evidence: { status: "loading" | "ok" | "error"; data?: CaseEvidence | undefined };
  votes: { status: "loading" | "ok" | "error"; data?: Justification[] };
  label: Label | undefined;
  onClose: () => void;
  onRetry: () => void;
};

export function SalePanel(p: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    // A modal dialog: Esc closes, Tab cycles inside the panel, the page behind does not scroll.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return p.onClose();
      if (e.key !== "Tab" || !panelRef.current) return;
      const f = [...panelRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      const inside = panelRef.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.slot.slot]);

  const s = p.slot;
  const cf = p.evidence.data?.caseFile ?? null;
  const citation = safeCitationUrl(cf?.citationUrl);
  const responseUrl = ipfsGatewayUrl(s.responseCid ? `/ipfs/${s.responseCid}` : null);
  const agree = p.label ? agreesWithLabel(s.ruling, p.label) : null;
  const pos = s.primary ? `sample slot ${s.slot + 1} of ${p.primaryCount}` : `spare slot ${s.slot - p.primaryCount + 1}`;

  return (
    <>
      <div className="fixed inset-0 z-30 bg-ink/30" aria-hidden onClick={p.onClose} />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="panel-title"
        className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[34rem] flex-col border-l border-line bg-surface shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.12em] text-muted">
              Sale {s.saleIndex + 1} of {p.totalSales} · {pos}
            </p>
            <h2 id="panel-title" className="mt-1 font-serif text-xl">
              {s.disputeId ? <CaseLink id={s.disputeId}>Kleros case #{s.disputeId}</CaseLink> : "Not filed"}
            </h2>
          </div>
          <button ref={closeRef} type="button" onClick={p.onClose} className="shrink-0 rounded border border-line px-2.5 py-1 text-sm hover:bg-sunken">
            Close
          </button>
        </div>
        <div className="flex-1 space-y-6 overflow-y-auto px-4 py-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <RulingBadge s={s} />
            {p.kleros && (
              <Badge tone="pending">
                Kleros: {p.kleros.ruled ? "ruled" : periodName(p.kleros.period)} · current ruling {RULING_TEXT[p.kleros.currentRuling] ?? p.kleros.currentRuling}
              </Badge>
            )}
            {p.label && (
              <Badge tone="neutral">
                planted label: {p.label}
                {agree === null ? "" : agree ? " · court agreed" : " · court disagreed"}
              </Badge>
            )}
          </div>

          <dl className="tnum grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
            <dt className="text-muted">Buyer</dt>
            <dd className="min-w-0 truncate">{p.sale ? <AddrLink address={p.sale.buyer} /> : "…"}</dd>
            <dt className="text-muted">Paid</dt>
            <dd>{p.sale ? `${formatUsdc(p.sale.amount)} USDC` : "…"}</dd>
            {p.sale?.txHash && (
              <>
                <dt className="text-muted">Sale tx</dt>
                <dd>
                  <TxLink hash={p.sale.txHash} />
                </dd>
              </>
            )}
            {p.fileTx && (
              <>
                <dt className="text-muted">Filed</dt>
                <dd>
                  <TxLink hash={p.fileTx} />
                </dd>
              </>
            )}
            {p.evidence.data && (
              <>
                <dt className="text-muted">Case file</dt>
                <dd>
                  <TxLink hash={p.evidence.data.txHash} />
                </dd>
              </>
            )}
            <dt className="text-muted">Response</dt>
            <dd>{responseUrl ? <SourceLink href={responseUrl}>signed file on IPFS</SourceLink> : s.disclosed ? "disclosed" : "not disclosed (counts as liable)"}</dd>
          </dl>

          <section aria-labelledby="q-h">
            <h3 id="q-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Question
            </h3>
            {p.evidence.status === "loading" ? <Skeleton className="mt-2 h-5 w-3/4" /> : <p className="mt-1 font-serif text-lg leading-snug">{cf?.question ?? "Not in the case file."}</p>}
          </section>

          <section aria-labelledby="a-h">
            <h3 id="a-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Seller&rsquo;s answer
            </h3>
            {p.evidence.status === "loading" ? (
              <Skeleton className="mt-2 h-20 w-full" />
            ) : (
              <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{cf?.answer ?? "Not in the case file."}</p>
            )}
            {cf?.citationTitle && (
              <p className="mt-2 text-muted">
                Cites:{" "}
                {citation ? (
                  <a href={citation} target="_blank" rel="noopener noreferrer" className="link">
                    {cf.citationTitle}
                  </a>
                ) : (
                  cf.citationTitle
                )}
              </p>
            )}
          </section>

          <section aria-labelledby="x-h">
            <h3 id="x-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Cited excerpt (from the Case file)
            </h3>
            {p.evidence.status === "loading" ? (
              <Skeleton className="mt-2 h-24 w-full" />
            ) : cf?.excerpt ? (
              <>
                <blockquote className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-line bg-sunken/60 px-3 py-2 font-mono text-xs leading-relaxed">
                  {cf.excerpt}
                </blockquote>
                {cf.excerptSource && <p className="mt-1 text-xs text-muted">Pinned excerpt, {cf.excerptSource}.</p>}
              </>
            ) : (
              <p className="mt-1 text-muted">{p.evidence.status === "error" ? "Could not read the evidence." : "No case file on chain for this dispute yet."}</p>
            )}
          </section>

          <section aria-labelledby="j-h">
            <h3 id="j-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Juror justification
            </h3>
            {p.votes.status === "loading" ? (
              <Skeleton className="mt-2 h-24 w-full" />
            ) : p.votes.status === "error" ? (
              <p className="mt-1">
                Could not read the votes.{" "}
                <button type="button" className="link underline" onClick={p.onRetry}>
                  Retry
                </button>
              </p>
            ) : p.votes.data && p.votes.data.length ? (
              <ul className="mt-2 space-y-3">
                {p.votes.data.map((v, i) => (
                  <li key={`${v.txHash}-${i}`} className="rounded border border-line p-3">
                    <p className="text-xs text-muted">
                      Juror <AddrLink address={v.juror} /> · {v.votes} vote{v.votes === 1 ? "" : "s"} · chose{" "}
                      <span className="font-medium text-ink">{RULING_TEXT[v.choice] ?? v.choice}</span> · <TxLink hash={v.txHash} />
                    </p>
                    <p className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed">{v.justification || "(no justification given)"}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-muted">{s.state === "in-court" ? "Votes are not revealed yet." : "No votes recorded."}</p>
            )}
          </section>
        </div>
      </aside>
    </>
  );
}
