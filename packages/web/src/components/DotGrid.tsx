"use client";
// One dot per sale. Sampled sales are squares with a ring and open the side panel; every other dot links to its
// Arbiscan transaction (the refund once paid, else the sale). The refund wave turns dots to the refund color one
// after another, left to right; with prefers-reduced-motion they switch at once.
import { useEffect, useMemo, useState } from "react";
import type { RefundRow, SaleRow } from "@/lib/chain";
import type { SampledSale } from "@/lib/sample";
import { arbiscanTx } from "@/lib/config";
import { formatUsdc } from "@/lib/stats";
import { shortAddr } from "@/lib/safe";

type Props = {
  sales: SaleRow[];
  refunds: Map<number, RefundRow>;
  sample: SampledSale[];
  onSelect: (slot: number) => void;
  selectedSlot: number | null;
};

const rulingAttr = (s: SampledSale) =>
  s.state === "liable" ? "liable" : s.state === "as-promised" ? "as-promised" : s.state === "refused" ? "refused" : s.state === "unused-spare" ? undefined : "pending";

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function DotGrid({ sales, refunds, sample, onSelect, selectedSlot }: Props) {
  const bySale = useMemo(() => {
    const m = new Map<number, SampledSale>();
    // A sale drawn into a slot that was never filed (unused spare) is not marked.
    for (const s of sample) if (s.state !== "unused-spare") m.set(s.saleIndex, s);
    return m;
  }, [sample]);
  const hasRefunds = useMemo(() => [...refunds.values()].some((r) => r.amount > 0n), [refunds]);
  const present = useMemo(() => new Set([...bySale.values()].map((s) => rulingAttr(s))), [bySale]);
  const [waved, setWaved] = useState(false);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    if (!hasRefunds) return;
    if (reducedMotion()) {
      setWaved(true);
      return;
    }
    const t = setTimeout(() => setWaved(true), 450);
    return () => clearTimeout(t);
  }, [hasRefunds]);

  function replay() {
    setWaved(false);
    if (reducedMotion()) {
      setTimeout(() => setWaved(true), 0);
      return;
    }
    setTimeout(() => setWaved(true), 350);
  }

  const n = sales.length;
  const step = n > 0 ? Math.min(14, 1400 / n) : 0;
  const h = hover !== null ? sales[hover] : null;
  const hs = hover !== null ? bySale.get(hover) : undefined;
  const hr = hover !== null ? refunds.get(hover) : undefined;

  return (
    <div>
      <ul
        className="grid list-none gap-1.5 p-0"
        style={{ gridTemplateColumns: "repeat(auto-fill, minmax(18px, 1fr))" }}
        aria-label={`${n} sales, one dot each`}
        onMouseLeave={() => setHover(null)}
      >
        {sales.map((s) => {
          const smp = bySale.get(s.index);
          const rf = refunds.get(s.index);
          const refunded = waved && !!rf && rf.amount > 0n;
          const common = {
            className: "dot-wrap block rounded-sm p-[2px]",
            "data-sampled": smp ? "true" : undefined,
            "data-ruling": smp ? rulingAttr(smp) : undefined,
            "data-refunded": refunded ? "true" : "false",
            "data-wave": hasRefunds && !waved ? "armed" : undefined,
            style: { ["--d" as string]: `${Math.round(s.index * step)}ms` },
            onMouseEnter: () => setHover(s.index),
            onFocus: () => setHover(s.index),
          };
          const label = `Sale ${s.index + 1}${smp ? `, sampled${smp.disputeId ? `, Kleros case ${smp.disputeId}` : ""}, ${stateText(smp)}` : ""}${rf ? `, refunded ${formatUsdc(rf.amount)} USDC` : ""}`;
          return (
            <li key={s.index}>
              {smp ? (
                <button
                  type="button"
                  {...common}
                  aria-label={`${label}. Open details`}
                  aria-pressed={selectedSlot === smp.slot}
                  onClick={() => onSelect(smp.slot)}
                  className={`${common.className} w-full ${selectedSlot === smp.slot ? "bg-sunken" : ""}`}
                >
                  <span className="dot" />
                </button>
              ) : rf?.txHash || s.txHash ? (
                <a {...common} href={arbiscanTx((rf?.txHash ?? s.txHash) as string)} target="_blank" rel="noopener noreferrer" aria-label={`${label}. Transaction on Arbiscan`}>
                  <span className="dot" />
                </a>
              ) : (
                <span {...common} role="img" aria-label={label}>
                  <span className="dot" />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="tnum mt-3 min-h-[2.5rem] text-sm text-muted" aria-live="off">
        {h ? (
          <>
            Sale {h.index + 1} of {n} · buyer <span className="font-mono">{shortAddr(h.buyer)}</span> · paid {formatUsdc(h.amount)} USDC
            {hr ? ` · refunded ${formatUsdc(hr.amount)} USDC${hr.pushed ? "" : " (credited, to claim)"}` : ""}
            {hs ? ` · sampled: ${stateText(hs)}` : ""}
          </>
        ) : (
          "Hover or focus a dot for its sale. Squares are the sampled sales: open one for its case."
        )}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
        <Legend kind="paid">paid</Legend>
        {hasRefunds && <Legend kind="refunded">refunded</Legend>}
        {/* Only the states this epoch has, drawn exactly as in the grid (a refunded sample keeps a refund ring). */}
        {present.has("as-promised") && (
          <Legend kind="as-promised" sampled refunded={hasRefunds}>
            sampled, as promised
          </Legend>
        )}
        {present.has("liable") && (
          <Legend kind="liable" sampled refunded={hasRefunds}>
            sampled, not as promised
          </Legend>
        )}
        {present.has("pending") && (
          <Legend kind="pending" sampled>
            sampled, in court
          </Legend>
        )}
        {present.has("refused") && (
          <Legend kind="refused" sampled>
            refused (replaced by a spare)
          </Legend>
        )}
        {hasRefunds && (
          <button type="button" onClick={replay} className="ml-auto rounded border border-line px-2 py-1 text-xs hover:bg-sunken">
            Replay refund wave
          </button>
        )}
      </div>
    </div>
  );
}

function stateText(s: SampledSale) {
  switch (s.state) {
    case "liable":
      return "ruled not as promised";
    case "as-promised":
      return "ruled as promised";
    case "refused":
      return "refused, replaced by a spare";
    case "in-court":
      return "in court";
    case "not-filed":
      return "not filed yet";
    default:
      return "spare";
  }
}

function Legend({ kind, sampled, refunded, children }: { kind: string; sampled?: boolean; refunded?: boolean; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        className="dot-wrap inline-block w-3"
        data-sampled={sampled ? "true" : undefined}
        data-ruling={sampled ? kind : undefined}
        data-refunded={kind === "refunded" || refunded ? "true" : "false"}
        aria-hidden
      >
        <span className="dot" />
      </span>
      {children}
    </span>
  );
}
