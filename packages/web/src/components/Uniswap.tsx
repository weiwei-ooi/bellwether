"use client";
// The Uniswap layer on the dashboard: a refund taken in ETH through BellwetherRefundConverter and our hookless v4
// USDC/WETH9 pool, after the vault paid it in USDC. Everything here is read live (src/lib/uniswap.ts).
import type { ReactNode } from "react";
import type { RefundRow } from "@/lib/chain";
import { UNISWAP, arbiscanAddress } from "@/lib/config";
import { formatEth, poolState, usd, type Conversion } from "@/lib/uniswap";
import { formatUsdc } from "@/lib/stats";
import { shortAddr } from "@/lib/safe";
import { AddrLink, ErrorBox, Skeleton, SourceLink, TxLink, useAsync } from "./ui";

/** "pool 0xad77…7754", linked to the tx that created it (a v4 pool has no address of its own). */
export function PoolRef({ prefix = "pool " }: { prefix?: string }) {
  if (!UNISWAP) return null;
  const label = `${prefix}${UNISWAP.poolId.slice(0, 6)}…${UNISWAP.poolId.slice(-4)}`;
  return UNISWAP.initializeTx ? (
    <TxLink hash={UNISWAP.initializeTx} className="!font-sans">
      <span title={UNISWAP.poolId}>{label}</span>
    </TxLink>
  ) : (
    <span title={UNISWAP.poolId}>{label}</span>
  );
}

/** Effective price against Chainlink at the same block, e.g. "1,598.64 USDC/ETH; Chainlink 1,596.81 (11.4 bps worse)". */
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
          {bps !== null ? ` (${Math.abs(bps).toFixed(1)} bps ${bps >= 0 ? "worse" : "better"} for the buyer)` : ""}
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
        Refund taken as <span className="font-semibold text-ink">{formatEth(c.amountOut)} {c.asset}</span> via Uniswap v4 (<PoolRef />
        ), <PriceVsChainlink c={c} />. <TxLink hash={c.txHash} />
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
        Converted {when ? `on ${when}, ` : ""}after the vault paid the refund in USDC. Each buyer signed one gasless order; a relayer paid the gas.
        {fell.length > 0 ? ` ${fell.length} order${fell.length === 1 ? "" : "s"} fell back and kept USDC.` : ""}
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
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Live, from StateView and Chainlink on Arbitrum Sepolia</p>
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
          {row("Pool price", `${usd(s.data.price)} USDC/ETH (tick ${s.data.tick.toLocaleString("en-US")})`)}
          {row(
            "Chainlink ETH/USD",
            s.data.chainlink === null ? (
              "could not be read"
            ) : (
              <>
                {usd(s.data.chainlink)}
                {s.data.price !== null ? <span className="text-muted"> (pool {Math.abs(((s.data.price - s.data.chainlink) / s.data.chainlink) * 100).toFixed(2)}% {s.data.price >= s.data.chainlink ? "above" : "below"})</span> : null}
              </>
            ),
          )}
          {row("Active liquidity", `L = ${s.data.liquidity.toLocaleString("en-US")}`)}
          {row(
            "Refunds converted",
            <>
              {s.data.converted} ({formatUsdc(s.data.usdcIn)} USDC → {formatEth(s.data.ethOut)} ETH){s.data.fellBack ? `, ${s.data.fellBack} fell back to USDC` : ""}
            </>,
          )}
        </dl>
      )}
      <dl className="tnum mt-3 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 border-t border-line pt-3">
        {row("Pool", <span className="break-all font-mono text-xs" title={u.poolId}>{u.poolId}</span>)}
        {row("Key", `USDC/WETH9, fee ${u.poolKey.fee / 100} bps, tick spacing ${u.poolKey.tickSpacing}, no hooks`)}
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
    </div>
  );
}
