"use client";
// One dot per sale. A ring is a sale paid into the vault; a filled dot is a sale refunded. Sampled sales are
// squares: they open the side panel and carry the court's mark once judged. The refund story plays when the grid
// comes on screen: first the squares show their rulings one by one (the court sees only them), then the refund
// radiates from the squares to every dot, with a counter of wallets and USDC. With prefers-reduced-motion it jumps
// to the end state. Plain sale dots are links to their Arbiscan tx but are left out of the Tab order (the
// "N sales" events link reaches them); the squares and the case chips are the keyboard stops.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { KlerosStatus, RefundRow, SaleRow } from "@/lib/chain";
import type { SampledSale } from "@/lib/sample";
import { votedRuling } from "@/lib/epochText";
import { arbiscanTx } from "@/lib/config";
import { formatUsdc } from "@/lib/stats";
import { shortAddr } from "@/lib/safe";
import { formatEth, isFallbackTest, type Conversion } from "@/lib/uniswap";
import { RulingBadge } from "./RulingBadge";

type Props = {
  sales: SaleRow[];
  /** Paid refunds only (amount > 0). */
  refunds: Map<number, RefundRow>;
  sample: SampledSale[];
  kleros?: Map<string, KlerosStatus>;
  onSelect?: (slot: number) => void;
  selectedSlot?: number | null;
  /** Read-only, small dots, no links, hover line, legend or case strip (the home hero). */
  compact?: boolean;
  /** Card heading, rendered left of the Replay button. */
  header?: ReactNode;
  /** "ffwd": the fast-forward demo vault, whose disputes are MockArbitrator's (not Kleros cases). */
  court?: "kleros" | "ffwd" | "external";
  /** Refunds the buyer later took in ETH via Uniswap v4 (or tried to: a fallback), by sale index. */
  conversions?: Map<number, Conversion>;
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

type Stage = "idle" | "reveal" | "wave" | "done";
const REVEAL_GAP = 250;
const WAVE_MAX = 2500;
const FILL_MS = 600;

const NO_CONV = new Map<number, Conversion>();

/** " · refund taken as 0.00001 ETH via Uniswap v4" (or the fallback), for the hover line and the dot's label. */
const convText = (c: Conversion | undefined) =>
  !c
    ? ""
    : c.kind === "converted"
      ? `, then taken as ${formatEth(c.amountOut)} ${c.asset} via Uniswap v4`
      : isFallbackTest(c)
        ? ", then used for our safety-net test: swap refused on purpose, kept in USDC"
        : ", ETH asked for but the swap failed: kept in USDC";

/** Columns for the compact (home hero) grid: as many 10px cells (plus the 4px gap) as fit, then the dots spread evenly
 *  over the rows, so no lone dot sits on a last row. null before the width is known. Pure (tested). */
export function compactColumns(n: number, width: number | null): number | null {
  if (!width || n <= 0) return null;
  const fit = Math.max(1, Math.floor((width + 4) / 14));
  return Math.ceil(n / Math.ceil(n / fit));
}

export function DotGrid({ sales, refunds, sample, kleros, onSelect, selectedSlot = null, compact = false, header, court = "kleros", conversions = NO_CONV }: Props) {
  const caseNoun = court === "ffwd" ? "mock case (not Kleros)" : court === "external" ? "dispute (external arbitrator)" : "Kleros case";
  const bySale = useMemo(() => {
    const m = new Map<number, SampledSale>();
    // A sale drawn into a slot that was never filed (unused spare) is not marked.
    for (const s of sample) if (s.state !== "unused-spare") m.set(s.saleIndex, s);
    return m;
  }, [sample]);
  const hasRefunds = refunds.size > 0;
  // Squares whose ruling is revealed in phase 1, in slot order.
  const judged = useMemo(() => sample.filter((s) => s.state === "liable" || s.state === "as-promised").sort((a, b) => a.slot - b.slot), [sample]);
  const revealRank = useMemo(() => new Map(judged.map((s, i) => [s.saleIndex, i])), [judged]);
  const present = useMemo(() => {
    const p = new Set<string>();
    for (const s of bySale.values()) {
      const a = rulingAttr(s);
      if (a) p.add(a);
      if (a === "pending" && s.disputeId && votedRuling(kleros?.get(s.disputeId)) !== null) p.add("voted");
    }
    return p;
  }, [bySale, kleros]);

  const animated = hasRefunds;
  const [stage, setStage] = useState<Stage>(animated ? "idle" : "done");
  const [revealed, setRevealed] = useState(animated ? 0 : Number.MAX_SAFE_INTEGER);
  const [delays, setDelays] = useState<number[] | null>(null);
  const [waveStart, setWaveStart] = useState<number | null>(null);
  const [instant, setInstant] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const started = useRef(false);

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => clearTimers, []);

  // Home hero (compact): the grid's width, measured, because the figure's width changes with the screen.
  const [listWidth, setListWidth] = useState<number | null>(null);
  useEffect(() => {
    const ul = listRef.current;
    if (!compact || !ul || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setListWidth(ul.clientWidth));
    ro.observe(ul);
    return () => ro.disconnect();
  }, [compact]);

  /** Grid distance (in cells) from each dot to the nearest judged square, read from the laid-out grid. */
  const computeDelays = useCallback((): number[] => {
    const ul = listRef.current;
    const lis = ul ? [...ul.children].filter((c): c is HTMLElement => c instanceof HTMLElement) : [];
    if (!lis.length) return sales.map(() => 0);
    const cell = Math.max(1, lis[0].offsetWidth);
    const pos = lis.map((li) => [li.offsetLeft + li.offsetWidth / 2, li.offsetTop + li.offsetHeight / 2]);
    const seeds = judged.map((s) => pos[s.saleIndex]).filter(Boolean);
    if (!seeds.length) return sales.map((s) => s.index * Math.min(14, 1400 / sales.length));
    const dist = pos.map(([x, y]) => Math.min(...seeds.map(([sx, sy]) => Math.hypot(x - sx, y - sy))) / cell);
    const maxD = Math.max(1, ...dist);
    const per = Math.min(70, WAVE_MAX / maxD);
    return dist.map((d) => Math.round(d * per));
  }, [sales, judged]);

  const start = useCallback(() => {
    clearTimers();
    if (!animated) return;
    if (reducedMotion()) {
      setRevealed(Number.MAX_SAFE_INTEGER);
      setDelays(null);
      setWaveStart(null);
      setStage("done");
      return;
    }
    setStage("reveal");
    setRevealed(0);
    judged.forEach((_, i) => timers.current.push(setTimeout(() => setRevealed(i + 1), 200 + i * REVEAL_GAP)));
    const waveAt = 200 + judged.length * REVEAL_GAP + 350;
    timers.current.push(
      setTimeout(() => {
        const d = computeDelays();
        setDelays(d);
        setWaveStart(performance.now());
        setStage("wave");
        timers.current.push(setTimeout(() => setStage("done"), Math.max(0, ...d) + FILL_MS + 50));
      }, waveAt),
    );
  }, [animated, judged, computeDelays]);

  // Start when the grid is on screen (so it can be filmed after a scroll), not when the data arrives.
  useEffect(() => {
    if (!animated || started.current) return;
    const ul = listRef.current;
    const go = () => {
      if (started.current) return;
      started.current = true;
      start();
    };
    if (reducedMotion()) return go();
    if (!ul || typeof IntersectionObserver === "undefined") {
      const t = setTimeout(go, 450);
      return () => clearTimeout(t);
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.isIntersecting && (e.intersectionRatio >= 0.6 || e.intersectionRect.height >= 0.5 * window.innerHeight)) {
            io.disconnect();
            go();
          }
      },
      { threshold: [0, 0.25, 0.5, 0.6, 0.8, 1] },
    );
    io.observe(ul);
    return () => io.disconnect();
  }, [animated, start]);

  function replay() {
    clearTimers();
    setInstant(true);
    setStage("idle");
    setRevealed(0);
    setDelays(null);
    setWaveStart(null);
    timers.current.push(
      setTimeout(() => {
        setInstant(false);
        timers.current.push(setTimeout(start, 250));
      }, 60),
    );
  }

  const n = sales.length;
  const filled = stage === "wave" || stage === "done";
  const fitCols = compact ? compactColumns(n, listWidth) : null;
  const cols = compact
    ? fitCols
      ? `repeat(${fitCols}, minmax(0, 1fr))`
      : "repeat(auto-fill, minmax(10px, 1fr))"
    : `repeat(auto-fill, minmax(${n <= 12 ? 44 : n <= 80 ? 24 : 18}px, ${n <= 12 ? "52px" : "1fr"}))`;
  const h = hover !== null ? sales[hover] : null;
  const hs = hover !== null ? bySale.get(hover) : undefined;
  const hr = hover !== null ? refunds.get(hover) : undefined;
  const hc = hover !== null ? conversions.get(hover) : undefined;
  const convKinds = useMemo(() => new Set<string>([...conversions.values()].map((c) => (isFallbackTest(c) ? "fell-back-test" : c.kind))), [conversions]);

  // Counter data: refunds in the order the wave reaches them.
  const waveEvents = useMemo(() => {
    const ev = [...refunds.values()].map((r) => ({ at: delays?.[r.index] ?? 0, buyer: r.buyer.toLowerCase(), amount: r.amount }));
    return ev.sort((a, b) => a.at - b.at);
  }, [refunds, delays]);
  const totalWallets = useMemo(() => new Set([...refunds.values()].map((r) => r.buyer.toLowerCase())).size, [refunds]);
  const totalAmount = useMemo(() => [...refunds.values()].reduce((a, r) => a + r.amount, 0n), [refunds]);

  const grid = (
    <ul
      ref={listRef}
      className={`grid list-none p-0 ${compact ? "gap-1" : "gap-1.5"}`}
      style={{ gridTemplateColumns: cols }}
      aria-label={compact ? undefined : `${n} sales, one dot each`}
      aria-hidden={compact || undefined}
      onMouseLeave={() => setHover(null)}
    >
      {sales.map((s) => {
        const smp = bySale.get(s.index);
        const rf = refunds.get(s.index);
        const rank = revealRank.get(s.index);
        const cv = rf ? conversions.get(s.index) : undefined;
        const isRevealed = !smp || rank === undefined || stage === "wave" || stage === "done" || rank < revealed;
        const voted = smp && smp.state === "in-court" && smp.disputeId ? votedRuling(kleros?.get(smp.disputeId)) : null;
        const common = {
          className: `dot-wrap block rounded-sm ${compact ? "p-[1px]" : "p-[2px]"}`,
          "data-sampled": smp ? "true" : undefined,
          "data-ruling": smp ? rulingAttr(smp) : undefined,
          "data-revealed": isRevealed ? "true" : undefined,
          "data-voted": voted === 1 ? "liable" : voted === 2 ? "as-promised" : undefined,
          "data-refunded": filled && !!rf ? "true" : "false",
          "data-wave": animated && !filled ? "armed" : undefined,
          "data-highlight": highlight === s.index ? "true" : undefined,
          "data-converted": cv ? (cv.kind === "converted" ? "eth" : "fellback") : undefined,
          "data-instant": instant ? "" : undefined,
          style: { ["--d" as string]: `${delays?.[s.index] ?? 0}ms` },
          onMouseEnter: compact ? undefined : () => setHover(s.index),
          onFocus: compact ? undefined : () => setHover(s.index),
        };
        if (compact)
          return (
            <li key={s.index}>
              <span {...common}>
                <span className="dot" />
              </span>
            </li>
          );
        const label = `Sale ${s.index + 1}${smp ? `, sampled${smp.disputeId ? `, ${caseNoun} ${smp.disputeId}` : ""}, ${stateText(smp, voted)}` : ""}${rf ? `, refunded ${formatUsdc(rf.amount)} USDC${convText(cv)}` : ""}`;
        return (
          <li key={s.index}>
            {smp && onSelect ? (
              <button
                type="button"
                {...common}
                aria-label={`${label}. Open the case`}
                aria-haspopup="dialog"
                onClick={() => onSelect(smp.slot)}
                className={`${common.className} w-full ${selectedSlot === smp.slot ? "bg-sunken" : ""}`}
              >
                <span className="dot" />
              </button>
            ) : s.txHash ? (
              <a {...common} tabIndex={-1} href={arbiscanTx(s.txHash)} target="_blank" rel="noopener noreferrer" aria-label={`${label}. Sale transaction on Arbiscan`}>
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
  );

  if (compact)
    return (
      <div>
        {grid}
        {animated && <WaveCounter events={waveEvents} start={waveStart} stage={stage} totalWallets={totalWallets} totalAmount={totalAmount} small />}
      </div>
    );

  const chips = sample.filter((s) => s.state !== "unused-spare");
  return (
    <div>
      {(header || animated) && (
        <div className="mb-4 flex flex-col items-start gap-2 sm:flex-row sm:justify-between sm:gap-x-4">
          <div className="min-w-0 sm:flex-1">{header}</div>
          {animated && (
            <button type="button" onClick={replay} className="shrink-0 whitespace-nowrap rounded border border-line px-2.5 py-1 text-xs font-medium hover:bg-sunken">
              Replay: court, then refund
            </button>
          )}
        </div>
      )}
      {grid}
      {animated && <WaveCounter events={waveEvents} start={waveStart} stage={stage} totalWallets={totalWallets} totalAmount={totalAmount} />}
      {chips.length > 0 && onSelect && (
        <ul className="mt-4 flex list-none flex-wrap gap-2 p-0" aria-label={`The sampled sales and their ${caseNoun}s`}>
          {chips.map((s) => (
            <li key={s.slot}>
              <button
                type="button"
                aria-haspopup="dialog"
                onMouseEnter={() => setHighlight(s.saleIndex)}
                onMouseLeave={() => setHighlight(null)}
                onFocus={() => setHighlight(s.saleIndex)}
                onBlur={() => setHighlight(null)}
                onClick={() => onSelect(s.slot)}
                className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs hover:bg-sunken ${selectedSlot === s.slot ? "border-ink" : "border-line"}`}
              >
                <span className="tnum font-medium">{s.disputeId ? `#${s.disputeId}` : `sale ${s.saleIndex + 1}`}</span>
                <RulingBadge s={s} kleros={s.disputeId ? kleros?.get(s.disputeId) : undefined} bare />
                <span className="sr-only">: sale {s.saleIndex + 1}, open the case</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="tnum mt-3 min-h-[2.5rem] text-sm text-muted" aria-live="off">
        {h ? (
          <>
            Sale {h.index + 1} of {n} · buyer <span className="font-mono">{shortAddr(h.buyer)}</span> · paid {formatUsdc(h.amount)} USDC
            {hr ? ` · refunded ${formatUsdc(hr.amount)} USDC${hr.pushed ? "" : " (credited as a pull payment: claimOwed)"}${convText(hc)}` : ""}
            {hs ? ` · sampled: ${stateText(hs, hs.disputeId ? votedRuling(kleros?.get(hs.disputeId)) : null)}` : ""}
          </>
        ) : (
          <>
            <span className="[@media(hover:none)]:hidden">Hover a dot for its sale. Clicking a round dot opens its payment record on Arbiscan (a public blockchain explorer) in a new tab.</span>
            <span className="hidden [@media(hover:none)]:inline">Tapping a round dot opens its payment record on Arbiscan (a public blockchain explorer) in a new tab.</span>
            {` Squares are the sampled sales: open one, or a case above, for the ${caseNoun}.`}
          </>
        )}
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
        <Legend>paid</Legend>
        {hasRefunds && <Legend refunded>refunded</Legend>}
        {present.has("liable") && (
          <Legend ruling="liable" refunded={hasRefunds}>
            judged: not as promised
          </Legend>
        )}
        {present.has("as-promised") && (
          <Legend ruling="as-promised" refunded={hasRefunds}>
            judged: as promised
          </Legend>
        )}
        {present.has("pending") && <Legend ruling="pending">in court</Legend>}
        {present.has("voted") && (
          <Legend ruling="pending" voted>
            in court, votes in: not as promised
          </Legend>
        )}
        {present.has("refused") && <Legend ruling="refused">refused (replaced by a spare)</Legend>}
        {convKinds.has("converted") && (
          <Legend refunded converted="eth">
            refund then taken in ETH via Uniswap v4
          </Legend>
        )}
        {convKinds.has("fell-back") && (
          <Legend refunded converted="fellback">
            ETH asked for, swap failed: kept in USDC
          </Legend>
        )}
        {convKinds.has("fell-back-test") && (
          <Legend refunded converted="fellback">
            safety-net test: swap refused on purpose, kept in USDC
          </Legend>
        )}
      </div>
    </div>
  );
}

/** "Refunded k of n wallets · x USDC", counting up as the wave reaches each refunded dot. */
function WaveCounter({ events, start, stage, totalWallets, totalAmount, small }: { events: { at: number; buyer: string; amount: bigint }[]; start: number | null; stage: Stage; totalWallets: number; totalAmount: bigint; small?: boolean }) {
  const [k, setK] = useState(0);
  useEffect(() => {
    if (stage === "done") {
      setK(events.length);
      return;
    }
    if (stage !== "wave" || start === null) {
      setK(0);
      return;
    }
    let raf = 0;
    const tick = () => {
      const t = performance.now() - start;
      let i = 0;
      while (i < events.length && events[i].at + FILL_MS / 2 <= t) i++;
      setK(i);
      if (i < events.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [events, start, stage]);
  const done = stage === "done";
  const wallets = done ? totalWallets : new Set(events.slice(0, k).map((e) => e.buyer)).size;
  const amount = done ? totalAmount : events.slice(0, k).reduce((a, e) => a + e.amount, 0n);
  const lead = stage === "idle" ? "Waiting for the court" : stage === "reveal" ? "The court judges the squares" : "Refunded";
  return (
    <p className={`tnum mt-3 ${small ? "text-xs" : "text-sm"} ${stage === "wave" || done ? "text-refund-ink" : "text-muted"}`} aria-live="off">
      {stage === "idle" || stage === "reveal" ? (
        `${lead}…`
      ) : (
        <>
          Refunded <span className="font-semibold">{wallets}</span> of {totalWallets} wallet{totalWallets === 1 ? "" : "s"} · <span className="font-semibold">{formatUsdc(amount)}</span> USDC
        </>
      )}
    </p>
  );
}

function stateText(s: SampledSale, voted: 0 | 1 | 2 | null) {
  switch (s.state) {
    case "liable":
      return "ruled not as promised";
    case "as-promised":
      return "ruled as promised";
    case "refused":
      return "refused, replaced by a spare";
    case "in-court":
      return voted === 1 ? "in court, jurors voted not as promised" : voted === 2 ? "in court, jurors voted as promised" : "in court";
    case "not-filed":
      return "not filed yet";
    default:
      return "spare";
  }
}

function Legend({ ruling, refunded, voted, converted, children }: { ruling?: string; refunded?: boolean; voted?: boolean; converted?: "eth" | "fellback"; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        className="dot-wrap inline-block w-3.5"
        data-sampled={ruling ? "true" : undefined}
        data-ruling={ruling}
        data-revealed="true"
        data-voted={voted ? "liable" : undefined}
        data-refunded={refunded ? "true" : "false"}
        data-converted={converted}
        aria-hidden
      >
        <span className="dot" />
      </span>
      {children}
    </span>
  );
}
