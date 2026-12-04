"use client";
// The Uniswap layer on the dashboard: a refund taken in ETH through BellwetherRefundConverter and our hookless v4
// USDC/WETH9 pool, after the vault paid it in USDC. Everything here is read live (src/lib/uniswap.ts).
import type { ReactNode } from "react";
import Link from "next/link";
import type { RefundRow } from "@/lib/chain";
import { UNISWAP, arbiscanAddress } from "@/lib/config";
import { fellBackText, formatEth, isFallbackTest, poolState, usd, type Conversion } from "@/lib/uniswap";
import { formatUsdc } from "@/lib/stats";
import { shortAddr } from "@/lib/safe";
import { AddrLink, ErrorBox, Skeleton, SourceLink, TxLink, useAsync } from "./ui";

/** "our Uniswap v4 pool", linked to /mechanism/#uniswap, which shows the pool's id, live price and the tx that created it
 *  (a v4 pool has no address, so Arbiscan has no page for it). */
export function PoolRef({ children = "our Uniswap v4 pool" }: { children?: ReactNode }) {
  if (!UNISWAP) return <>{children}</>;
  return (
    <Link href="/mechanism/#uniswap" className="link" title={`Uniswap v4 pool id ${UNISWAP.poolId}`}>
      {children}
    </Link>
  );
}

/** "(0.11% worse for the buyer than the Chainlink price)" from a bps figure; "" when unknown. Pure (tested). */
export function vsChainlinkText(bps: number | null): string {
  if (bps === null) return "";
  if (Math.abs(bps) < 0.5) return " (about the same as the Chainlink price)";
  return ` (${(Math.abs(bps) / 100).toFixed(2)}% ${bps >= 0 ? "worse" : "better"} for the buyer than the Chainlink price)`;
}

/** Why the pool's price (USDC per ETH) can sit away from Chainlink's and, when a buyer would now get more than 5% less
 *  ETH than Chainlink implies, that the buyer kit's guard (packages/uniswap/src/plan.ts, maxWorseBps 500) would refuse
 *  a new order. Null when either price is unknown or the gap is under 1%. Pure (tested). */
export function poolGapNote(pool: number | null, chainlink: number | null): string | null {
  if (pool === null || chainlink === null || !(pool > 0) || !(chainlink > 0)) return null;
  if (Math.abs(pool - chainlink) / chainlink < 0.01) return null;
  const base =
    "Nobody arbitrages this test pool, so its price does not follow the market: it moves only when someone trades in it, while Chainlink tracks ETH. Each past conversion is compared with Chainlink at its own block on the epoch page.";
  const worse = 1 - chainlink / pool; // share less ETH than Chainlink implies (before the 0.01% pool fee)
  return worse > 0.05
    ? `${base} At the current gap a buyer would get about ${(worse * 100).toFixed(1)}% less ETH than Chainlink implies, so our buyer kit, which refuses any order more than 5% worse than Chainlink, would not convert a new refund until the pool is brought back near Chainlink.`
    : base;
}

/** Effective price against Chainlink at the same block, e.g. "1,598.64 USDC/ETH vs Chainlink 1,596.81 (0.11% worse for the buyer than the Chainlink price)". */
export function PriceVsChainlink({ c }: { c: Conversion }) {
  if (c.effective === null) return null;
  const bps = c.bpsWorse;
  return (
    <>
      effective price {usd(c.effective)} USDC/ETH
      {c.chainlink !== null ? (
        <>
          {" "}
          vs Chainlink {usd(c.chainlink)}
          {vsChainlinkText(bps)}
        </>
      ) : (
        " (Chainlink at that block could not be read)"
      )}
    </>
  );
}

/** One sentence for one conversion. */
export function ConversionLine({ c }: { c: Conversion }) {
  if (c.kind === "converted")
    return (
      <>
        Refund taken as <span className="font-semibold text-ink">{formatEth(c.amountOut)} {c.asset}</span> via <PoolRef />, <PriceVsChainlink c={c} />.{" "}
        <TxLink hash={c.txHash} />
      </>
    );
  if (isFallbackTest(c))
    return (
      <>
        Kept in USDC, on purpose: we sent this order as a test of the safety net, asking for a minimum ETH amount no swap could meet. The swap was refused (
        {c.reasonName ?? "reverted"}) and the {formatUsdc(c.usdc)} USDC went back to the buyer in the same transaction. <TxLink hash={c.txHash} />
      </>
    );
  return (
    <>
      Kept in USDC: the buyer asked for ETH, the swap failed ({c.reasonName ?? "reverted"}) and the {formatUsdc(c.usdc)} USDC went back to the buyer in the same
      transaction. <TxLink hash={c.txHash} />
    </>
  );
}

/** The epoch page's card: who took their refund in ETH, and each conversion. */
export function EpochConversions({ conv, refunds }: { conv: Map<number, Conversion>; refunds: Map<number, RefundRow> }) {
  const rows = [...conv.values()].sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1));
  const done = rows.filter((r) => r.kind === "converted");
  const fell = rows.filter((r) => r.kind === "fell-back");
  const wallets = new Set(done.map((r) => r.buyer.toLowerCase())).size;
  const refundWallets = new Set([...refunds.values()].map((r) => r.buyer.toLowerCase())).size;
  const usdcIn = done.reduce((a, r) => a + r.usdc, 0n);
  const ethOut = done.reduce((a, r) => a + r.amountOut, 0n);
  const times = rows.map((r) => r.time).filter((t): t is number => t !== null);
  const when = times.length ? new Date(Math.min(...times) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : null;
  return (
    <section aria-labelledby="uni-h" className="rounded-lg border border-line bg-surface p-4">
      <h2 id="uni-h" className="flex items-center gap-2 text-sm font-semibold">
        <span className="dot-wrap inline-block w-3.5" data-refunded="true" data-converted="eth" aria-hidden>
          <span className="dot" />
        </span>
        Refunds taken in ETH (Uniswap v4)
      </h2>
      {done.length > 0 ? (
        <p className="tnum mt-2 text-sm">
          {wallets} of {refundWallets} refunded wallet{refundWallets === 1 ? "" : "s"} took {done.length === 1 ? "its refund" : `${done.length} refunds`} in ETH: {formatUsdc(usdcIn)} USDC →{" "}
          <span className="font-semibold">{formatEth(ethOut)} ETH</span>.
        </p>
      ) : (
        <p className="mt-2 text-sm">No refund of this epoch was converted.</p>
      )}
      <p className="mt-1 text-xs leading-5 text-muted">
        Converted {when ? `on ${when}, ` : ""}after the vault paid the refund in USDC. Each conversion was one order signed with the buyer wallet&rsquo;s own
        key (our script did the signing, since these are test wallets we run), so the buyer paid no gas; a relayer paid it.
        {fell.length > 0 ? ` ${fellBackText(rows)}.` : ""}
      </p>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-xs font-medium">Each conversion ({rows.length})</summary>
        <ul className="mt-2 space-y-2">
          {rows.map((r) => (
            <li key={`${r.txHash}-${r.logIndex}`} className="tnum border-t border-line pt-2 text-xs leading-5">
              <span className="font-medium">Sale {r.index + 1}</span> · <AddrLink address={r.buyer} />
              <br />
              <span className="text-muted">
                <ConversionLine c={r} />
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** /mechanism: the pool's live price and liquidity (StateView) next to Chainlink, and what the converter did. */
export function PoolCard() {
  const s = useAsync(() => poolState(), [], "uni:");
  const u = UNISWAP;
  if (!u) return null;
  const row = (label: string, value: ReactNode) => (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0">{value}</dd>
    </>
  );
  return (
    <div className="mt-4 rounded-lg border border-line bg-surface p-4 text-sm">
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Read live from the pool and Chainlink on Arbitrum Sepolia</p>
      {s.status === "loading" ? (
        <div role="status" aria-label="Reading the pool" className="mt-3 space-y-2">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
        </div>
      ) : s.status === "error" ? (
        <div className="mt-3">
          <ErrorBox error={s.error} onRetry={s.retry} what="the pool" />
        </div>
      ) : (
        <dl className="tnum mt-3 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
          {row("Pool price", `${usd(s.data.price)} USDC/ETH`)}
          {row(
            "Chainlink ETH/USD",
            s.data.chainlink === null ? (
              "could not be read"
            ) : (
              <>
                {usd(s.data.chainlink)}
                {s.data.price !== null ? <span className="text-muted"> (pool {Math.abs(((s.data.price - s.data.chainlink) / s.data.chainlink) * 100).toFixed(2)}% {s.data.price >= s.data.chainlink ? "above" : "below"})</span> : null}
                {poolGapNote(s.data.price, s.data.chainlink) ? <span className="mt-1 block text-xs leading-5 text-muted">{poolGapNote(s.data.price, s.data.chainlink)}</span> : null}
              </>
            ),
          )}
          {row(
            "Refunds converted",
            <>
              {s.data.converted} ({formatUsdc(s.data.usdcIn)} USDC → {formatEth(s.data.ethOut)} ETH)
              {s.data.fellBackTest ? `, plus ${s.data.fellBackTest} test order${s.data.fellBackTest === 1 ? "" : "s"} refused on purpose (kept USDC)` : ""}
              {s.data.fellBack - s.data.fellBackTest ? `, ${s.data.fellBack - s.data.fellBackTest} fell back to USDC` : ""}
            </>,
          )}
        </dl>
      )}
      <details className="mt-3 border-t border-line pt-3">
        <summary className="cursor-pointer text-xs font-medium">Technical details (pool id, tick, liquidity, contracts)</summary>
        <dl className="tnum mt-2 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
        {s.status === "ok" ? row("Tick", s.data.tick.toLocaleString("en-US")) : null}
        {s.status === "ok" ? row("Active liquidity", `L = ${s.data.liquidity.toLocaleString("en-US")}`) : null}
        {row("Pool", <span className="break-all font-mono text-xs" title={u.poolId}>{u.poolId}</span>)}
        {row("Key", `USDC/WETH9, fee ${u.poolKey.fee / 10000}%, tick spacing ${u.poolKey.tickSpacing}, no hooks`)}
        {row(
          "Created",
          <>
            {u.initializeTx ? <TxLink hash={u.initializeTx} /> : "—"}
            {u.seedChainlink ? <span className="text-muted"> at Chainlink {usd(u.seedChainlink)}</span> : null}
          </>,
        )}
        {row(
          "Seeded",
          <>
            {u.mintTx ? <TxLink hash={u.mintTx} /> : "—"}
            {u.lpTokenId ? <span className="text-muted"> LP NFT {u.lpTokenId}, WETH only, ticks {u.tickLower?.toLocaleString("en-US")} to {u.tickUpper?.toLocaleString("en-US")}</span> : null}
          </>,
        )}
        {row(
          "Converter",
          <SourceLink href={arbiscanAddress(u.converter)} className="font-mono" title={u.converter}>
            BellwetherRefundConverter {shortAddr(u.converter)}
          </SourceLink>,
        )}
        </dl>
      </details>
    </div>
  );
}
