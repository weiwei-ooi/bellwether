"use client";
// Side panel for one sampled sale: the question, the seller's answer, the cited excerpt (from the Case file
// evidence on chain), and each juror's justification (DisputeKitClassic VoteCast). Everything is text. On the
// fast-forward demo vault (NOT Kleros) the dispute is MockArbitrator's and the reasoning is the Claude juror bot's,
// published in the repo and shown only when it matches the on-chain ruling.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { TESTNET_JUROR } from "@/lib/config";
import type { CaseEvidence, Justification, KlerosStatus, RefundRow, SaleRow } from "@/lib/chain";
import type { Conversion } from "@/lib/uniswap";
import { RULING_TEXT, type SampledSale } from "@/lib/sample";
import { MiniMarkdown, firstParagraph } from "@/lib/miniMarkdown";
import { labelText, type CheatKind, type Label } from "@/lib/groundTruth";
import type { FfwdRuling } from "@/lib/config";
import { FFWD_RULINGS_URL, ffwdNoReasoningText } from "@/lib/ffwd";
import { agreesWithLabel } from "@/lib/sample";
import { ipfsGatewayUrl, safeCitationUrl } from "@/lib/safe";
import { formatUsdc } from "@/lib/stats";
import { AddrLink, Badge, CaseLink, Skeleton, SourceLink, TxLink, parkFocus } from "./ui";
import { RulingBadge } from "./RulingBadge";
import { ConversionLine } from "./Uniswap";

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
  /** Class D: how a ruled cheat cheated (only ever set with its label, after the ruling). */
  cheatKind?: CheatKind;
  /** Set on the fast-forward demo vault only. */
  ffwd?: { mockArbitrator: string; ruling: FfwdRuling | null; recorded?: boolean } | null;
  /** An unlisted vault whose arbitrator is not KlerosCore: no Kleros case link (N2-L2). */
  external?: boolean;
  /** This sale's paid refund (if any), and what the buyer did with it on Uniswap v4 (if anything). */
  refund?: RefundRow;
  conversion?: Conversion;
  onClose: () => void;
  onRetry: () => void;
};

export function SalePanel(p: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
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
  const ff = p.ffwd ?? null;
  const ffr = ff?.ruling ?? null;
  // No Claude juror text to show: still in court, not filed, ruled after this copy of the site was built (no record
  // baked in yet), or a baked record whose ruling differs from the chain's.
  const ffNone = ffwdNoReasoningText(s.state, ff?.recorded ?? false);
  const lead = vs.find((v) => s.ruling !== null && v.choice === s.ruling && v.justification) ?? vs.find((v) => v.justification);
  const pull = ffr ? firstParagraph(ffr.justification) : lead ? firstParagraph(lead.justification) : null;
  const tone = (s.state === "liable" || (s.state === "in-court" && lead?.choice === 1)) ? "border-liable" : "border-ink";
  const longExcerpt = (cf?.excerpt?.length ?? 0) > 600;

  return (
    <>
      <div className="fixed inset-0 z-30 bg-ink/30" aria-hidden onClick={p.onClose} />
      <div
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
              {s.disputeId ? ff ? `Mock case #${s.disputeId}` : p.external ? `Dispute #${s.disputeId} (external arbitrator, not Kleros)` : <CaseLink id={s.disputeId}>Kleros case #{s.disputeId}</CaseLink> : "Not filed"}
            </h2>
            {ff && <p className="mt-1 text-xs text-muted">Fast-forward (not Kleros): ruled by the Claude juror, a bot we run</p>}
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
            {!p.external && (
              <p className="mt-1 text-xs text-muted">
                The seller&rsquo;s promise: the cited passage below must itself say what the answer states. A statement that is true but not in that passage is ruled
                not as promised.
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <RulingBadge s={s} kleros={p.kleros} />
              {p.label && (
                <Badge tone="neutral">
                  planted label: {labelText(p.label, p.cheatKind)}
                  {agree === null ? "" : `${ff ? " · Claude juror" : " · testnet AI juror"} ${agree ? "agreed" : "disagreed"}`}
                </Badge>
              )}
            </div>
            {p.label && (
              <p className="mt-2 text-xs text-muted">
                Planted label: our answer key, never given to the juror. This is a demo, so we set the seller agent to give some answers that the source it cites
                does not back up, on purpose (&ldquo;cheat&rdquo;); the rest are &ldquo;honest&rdquo;.
              </p>
            )}
            {ff ? (
              ffr && pull ? (
                <blockquote className={`mt-3 border-l-4 ${tone} pl-3 font-serif text-lg leading-snug`}>
                  {pull}
                  <footer className="mt-1 font-sans text-xs text-muted">
                    Claude juror bot ({ffr.model}), ruled {RULING_TEXT[ffr.ruling] ?? ffr.ruling}
                  </footer>
                </blockquote>
              ) : (
                <p className="mt-2 text-muted">{ffNone}</p>
              )
            ) : p.votes.status === "loading" ? (
              <Skeleton className="mt-3 h-12 w-full" />
            ) : p.votes.status === "error" && !pull ? (
              <p className="mt-2 text-muted">Could not read the juror votes.</p>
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
            {p.evidence.status === "loading" ? (
              <Skeleton className="mt-2 h-5 w-3/4" />
            ) : p.evidence.status === "error" && !cf ? (
              <p className="mt-1 text-muted">Could not read the evidence.</p>
            ) : (
              <p className="mt-1 font-serif text-lg leading-snug">{cf?.question ?? "Not in the case file."}</p>
            )}
          </section>

          <section aria-labelledby="a-h">
            <h3 id="a-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Seller&rsquo;s answer
            </h3>
            {p.evidence.status === "loading" ? (
              <Skeleton className="mt-2 h-20 w-full" />
            ) : p.evidence.status === "error" && !cf ? (
              <p className="mt-1 text-muted">Could not read the evidence.</p>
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
                <p className="mt-1 text-xs text-muted">
                  Copied character for character, as the court saw it. The source is a Markdown text file, so marks such as #, * and ` are its formatting, not
                  errors.
                </p>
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
              <p className="mt-1 text-muted">{p.evidence.status === "error" ? "Could not read the evidence." : "No case file on chain for this case yet."}</p>
            )}
          </section>

          <section aria-labelledby="j-h">
            <h3 id="j-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              {ff ? "Claude juror reasoning" : "Juror reasoning"}
            </h3>
            {ff ? (
              ffr ? (
                <div className="mt-2 rounded border border-line p-3">
                  <p className="text-xs text-muted">
                    Claude juror bot · {ffr.model} · chose <span className="font-medium text-ink">{RULING_TEXT[ffr.ruling] ?? ffr.ruling}</span> · ruling{" "}
                    <TxLink hash={ffr.rulingTx} />
                  </p>
                  {pull && pull.replace(/\s+/g, " ").trim() === ffr.justification.replace(/\s+/g, " ").trim() ? (
                    <p className="mt-2 text-muted">The bot&rsquo;s full reasoning is the quote under Verdict above.</p>
                  ) : (
                    <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed">{ffr.justification}</p>
                  )}
                  <p className="mt-2 text-xs text-muted">
                    The bot&rsquo;s reasoning is published in the repo (
                    <a className="link" href={FFWD_RULINGS_URL} target="_blank" rel="noopener noreferrer">
                      ffwd-rulings.json
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                    ), not on chain. It is shown because it matches the vault&rsquo;s on-chain ruling for this case.
                  </p>
                </div>
              ) : (
                <p className="mt-1 text-muted">{ffNone}</p>
              )
            ) : p.votes.status === "loading" ? (
              <Skeleton className="mt-2 h-10 w-full" />
            ) : p.votes.status === "error" ? (
              <p className="mt-1">
                Could not read the votes.{" "}
                <button type="button" className="link underline" onClick={(e) => {
                  // The votes block turns back into a skeleton and this button unmounts: keep focus in this section of the dialog (parkFocus in ui.tsx).
                  parkFocus(e.currentTarget);
                  p.onRetry();
                }}>
                  Retry
                </button>
              </p>
            ) : vs.length ? (
              <>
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
              {/* Once, after the votes: who this juror is, for the one testnet AI juror account only (never for another juror). */}
              {vs.some((v) => v.juror.toLowerCase() === TESTNET_JUROR.toLowerCase()) && (
                <p className="mt-2 text-xs text-muted">
                  {vs.every((v) => v.juror.toLowerCase() === TESTNET_JUROR.toLowerCase()) && vs.reduce((a, v) => a + v.votes, 0) > 1
                    ? `This juror is one AI account on the Kleros testnet, holding all ${vs.reduce((a, v) => a + v.votes, 0)} seats on this case.`
                    : "This juror is one AI account on the Kleros testnet."}{" "}
                  It is a generic bot that rules on every case in this testnet court, run by a Kleros contributor, not by the Bellwether team.{" "}
                  <Link className="link" href="/mechanism/#one-juror">
                    Who runs it, and how far to trust it
                  </Link>
                </p>
              )}
              </>
            ) : (
              <p className="mt-1 text-muted">{s.state === "in-court" ? "Votes are not revealed yet." : "No votes recorded."}</p>
            )}
          </section>

          {p.refund && (
            <section aria-labelledby="rf-p-h">
              <h3 id="rf-p-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                This sale&rsquo;s refund
              </h3>
              <p className="tnum mt-1">
                Refunded {formatUsdc(p.refund.amount)} USDC{p.refund.pushed ? "" : " (credited as a pull payment: claimOwed)"} · <TxLink hash={p.refund.txHash} />
              </p>
              <p className="mt-1 text-xs text-muted">
                Every buyer in this epoch gets back the same share of what they paid. That share is set once for the whole epoch, not by this one sale&rsquo;s ruling.
              </p>
              {p.conversion && (
                <p className="tnum mt-1 leading-relaxed">
                  <ConversionLine c={p.conversion} />
                </p>
              )}
            </section>
          )}

          <section aria-labelledby="r-h">
            <h3 id="r-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              On-chain record
            </h3>
            <dl className="tnum mt-2 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
              {ff && (
                <>
                  <dt className="text-muted">Arbitrator</dt>
                  <dd className="min-w-0">
                    <AddrLink address={ff.mockArbitrator}>MockArbitrator</AddrLink> (not Kleros)
                  </dd>
                </>
              )}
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
              {p.evidence.data?.caseFile && (
                <>
                  <dt className="text-muted">Case file</dt>
                  <dd>
                    <TxLink hash={p.evidence.data.txHash} />
                  </dd>
                </>
              )}
              {ffr && (
                <>
                  <dt className="text-muted">Ruling</dt>
                  <dd>
                    <TxLink hash={ffr.rulingTx} />
                  </dd>
                </>
              )}
              <dt className="text-muted">Response</dt>
              <dd>{responseUrl ? <SourceLink href={responseUrl}>signed file on IPFS</SourceLink> : s.disclosed ? "disclosed" : "not disclosed (jurors are told to rule it not as promised)"}</dd>
            </dl>
          </section>
        </div>
      </div>
    </>
  );
}
