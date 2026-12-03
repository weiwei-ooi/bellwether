"use client";
// Side panel for one sampled sale: the question, the seller's answer, the cited excerpt (from the Case file
// evidence on chain), and each juror's justification (DisputeKitClassic VoteCast). Everything is text.
import { useEffect, useRef, useState } from "react";
import type { CaseEvidence, Justification, KlerosStatus, SaleRow } from "@/lib/chain";
import { RULING_TEXT, type SampledSale } from "@/lib/sample";
import { MiniMarkdown, firstParagraph } from "@/lib/miniMarkdown";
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
  const [showAll, setShowAll] = useState(false);
  // The verdict: the first paragraph of a justification that chose the ruling (or, in court, any vote so far).
  const vs = p.votes.data ?? [];
  const lead = vs.find((v) => s.ruling !== null && v.choice === s.ruling && v.justification) ?? vs.find((v) => v.justification);
  const pull = lead ? firstParagraph(lead.justification) : null;
  const tone = (s.state === "liable" || (s.state === "in-court" && lead?.choice === 1)) ? "border-liable" : "border-ink";
  const longExcerpt = (cf?.excerpt?.length ?? 0) > 600;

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
          <section aria-labelledby="v-h">
            <h3 id="v-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Verdict
            </h3>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <RulingBadge s={s} kleros={p.kleros} />
              {p.label && (
                <Badge tone="neutral">
                  planted label: {p.label}
                  {agree === null ? "" : agree ? " · court agreed" : " · court disagreed"}
                </Badge>
              )}
            </div>
            {p.votes.status === "loading" ? (
              <Skeleton className="mt-3 h-12 w-full" />
            ) : pull ? (
              <blockquote className={`mt-3 border-l-4 ${tone} pl-3 font-serif text-lg leading-snug`}>
                {pull}
                <footer className="mt-1 font-sans text-xs text-muted">
                  juror <AddrLink address={lead!.juror} />, voted {RULING_TEXT[lead!.choice] ?? lead!.choice}
                </footer>
              </blockquote>
            ) : (
              <p className="mt-2 text-muted">{s.state === "in-court" ? "No votes revealed yet." : "No juror justification recorded."}</p>
            )}
          </section>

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
                <blockquote
                  id="panel-excerpt"
                  className={`mt-2 ${showAll ? "" : "max-h-48"} overflow-hidden whitespace-pre-wrap break-words border-l-2 border-line bg-sunken/60 px-3 py-2 font-mono text-xs leading-relaxed`}
                >
                  {cf.excerpt}
                </blockquote>
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
                  {cf.excerptSource && <span>Pinned excerpt, {cf.excerptSource}.</span>}
                  {longExcerpt && (
                    <button type="button" className="link underline" aria-expanded={showAll} aria-controls="panel-excerpt" onClick={() => setShowAll((x) => !x)}>
                      {showAll ? "Show less" : "Show all"}
                    </button>
                  )}
                </p>
              </>
            ) : (
              <p className="mt-1 text-muted">{p.evidence.status === "error" ? "Could not read the evidence." : "No case file on chain for this dispute yet."}</p>
            )}
          </section>

          <section aria-labelledby="j-h">
            <h3 id="j-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Juror reasoning
            </h3>
            {p.votes.status === "loading" ? (
              <Skeleton className="mt-2 h-10 w-full" />
            ) : p.votes.status === "error" ? (
              <p className="mt-1">
                Could not read the votes.{" "}
                <button type="button" className="link underline" onClick={p.onRetry}>
                  Retry
                </button>
              </p>
            ) : vs.length ? (
              <ul className="mt-2 space-y-3">
                {vs.map((v, i) => (
                  <li key={`${v.txHash}-${i}`} className="rounded border border-line p-3">
                    <p className="text-xs text-muted">
                      Juror <AddrLink address={v.juror} /> · {v.votes} vote{v.votes === 1 ? "" : "s"} · chose{" "}
                      <span className="font-medium text-ink">{RULING_TEXT[v.choice] ?? v.choice}</span> · <TxLink hash={v.txHash} />
                    </p>
                    {v.justification ? (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-sm font-medium">Full juror reasoning</summary>
                        <div className="mt-2 max-h-[28rem] overflow-y-auto">
                          <MiniMarkdown text={v.justification} />
                        </div>
                      </details>
                    ) : (
                      <p className="mt-2 text-muted">(no justification given)</p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-muted">{s.state === "in-court" ? "Votes are not revealed yet." : "No votes recorded."}</p>
            )}
          </section>

          <section aria-labelledby="r-h">
            <h3 id="r-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              On-chain record
            </h3>
            <dl className="tnum mt-2 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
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
          </section>
        </div>
      </aside>
    </>
  );
}
