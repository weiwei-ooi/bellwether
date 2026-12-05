"use client";
// /mechanism: the break-even card. The court fee per case is read live from KlerosCore (testnet court 8, 3 jurors)
// and the ETH price from Chainlink; the reader can change every input. Pure math in src/lib/stats.ts breakEven.
import { useId, useState, type MouseEvent } from "react";
import { encodeAbiParameters, formatEther, parseAbi } from "viem";
import { arbClient } from "@/lib/chain";
import { cached, isBig } from "@/lib/cache";
import { KLEROS_CORE, KLEROS_COURT_ID, arbiscanAddress } from "@/lib/config";
import { BREAK_EVEN_MAX_K, breakEven } from "@/lib/stats";
import { chainlinkNow, usd } from "@/lib/uniswap";
import { SourceLink, parkFocus, useAsync } from "./ui";

const costAbi = parseAbi(["function arbitrationCost(bytes extraData) view returns (uint256)"]);
const JURORS = 3n;
/** The vaults' arbitrator extra data: court 8, 3 jurors, dispute kit 1 (packages/ops/lib/config.ts). */
const EXTRA = encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [BigInt(KLEROS_COURT_ID), JURORS, 1n]);

async function liveInputs(): Promise<{ feeWei: bigint; ethUsd: number | null }> {
  const [feeWei, ethUsd] = await Promise.all([
    cached("econ:cost8", { ttlMs: 10 * 60_000, validate: isBig }, () => arbClient().readContract({ address: KLEROS_CORE, abi: costAbi, functionName: "arbitrationCost", args: [EXTRA] })),
    chainlinkNow(),
  ]);
  return { feeWei, ethUsd };
}

const fmt = (x: number, d = 2) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

function Num({ id, label, value, onChange, step, min, max, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; step: string; min: string; max?: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-xs text-muted">
        {label}
      </label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="tnum mt-1 w-full rounded border border-muted/70 bg-bg px-2 py-1 text-sm"
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-0.5 text-xs text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export function BreakEvenCard() {
  const live = useAsync(() => liveInputs(), [], "econ:");
  // The retry text unmounts while the read runs again: park keyboard focus on the card first (parkFocus in ui.tsx), as ErrorBox does.
  const retryLive = (e: MouseEvent<HTMLButtonElement>) => {
    parkFocus(e.currentTarget);
    live.retry();
  };
  const id = useId();
  const [k, setK] = useState("5");
  const [fee, setFee] = useState<string | null>(null);
  const [eth, setEth] = useState<string | null>(null);
  const [price, setPrice] = useState("0.02");
  const [pct, setPct] = useState("5");
  const liveFee = live.status === "ok" ? formatEther(live.data.feeWei) : null;
  const liveEth = live.status === "ok" && live.data.ethUsd !== null ? live.data.ethUsd.toFixed(2) : null;
  const feeV = fee ?? liveFee ?? "";
  const ethV = eth ?? liveEth ?? "";
  const r = breakEven({ k: Number(k), feeEth: Number(feeV), ethUsd: Number(ethV), pricePerSale: Number(price), targetPct: Number(pct) });
  return (
    <section aria-labelledby={`${id}-h`} className="mt-4 rounded-lg border border-line bg-surface p-4 text-sm">
      <h3 id={`${id}-h`} className="font-semibold">
        Break-even: when does the court cost only a small share of an epoch?
      </h3>
      <p className="mt-1 text-muted">
        {live.status === "loading"
          ? "Reading the court fee from KlerosCore and the ETH price from Chainlink…"
          : live.status === "error"
            ? (
              <>
                The court fee and the ETH price could not be read live (public RPCs rate-limit). Type a fee per case (ETH) and an ETH price (USD) to use the
                card, or{" "}
                <button type="button" className="link underline" onClick={retryLive}>
                  retry
                </button>
                .
              </>
            )
            : (
              <>
                Fee per case read live: <span className="tnum text-ink">{liveFee} ETH</span> from{" "}
                <SourceLink href={arbiscanAddress(KLEROS_CORE)}>KlerosCore</SourceLink> <code className="font-mono text-xs">arbitrationCost</code> for testnet court {KLEROS_COURT_ID} with {JURORS.toString()} juror seats
                {liveEth ? (
                  <>
                    ; ETH at <span className="tnum text-ink">${usd(Number(liveEth))}</span> (Chainlink ETH/USD on Arbitrum Sepolia)
                  </>
                ) : (
                  <>
                    ; the ETH price could not be read from Chainlink, so type one in USD (
                    <button type="button" className="link underline" onClick={retryLive}>
                      retry
                    </button>
                    )
                  </>
                )}
                . Change any input.
              </>
            )}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Num id={`${id}-k`} label="k (cases per epoch)" value={k} onChange={setK} step="1" min="1" max={String(BREAK_EVEN_MAX_K)} />
        <Num id={`${id}-fee`} label="fee per case (ETH)" value={feeV} onChange={setFee} step="0.00001" min="0" />
        <Num id={`${id}-eth`} label="ETH price (USD)" value={ethV} onChange={setEth} step="1" min="0" />
        <Num id={`${id}-p`} label="price per sale (USD)" value={price} onChange={setPrice} step="0.01" min="0" />
        <Num id={`${id}-x`} label="court cost target (%)" value={pct} onChange={setPct} step="1" min="0" max="100" />
      </div>
      <div aria-live="polite" className="mt-4 break-words border-t border-line pt-3">
        {r ? (
          <>
            <p className="tnum">
              One judged epoch costs {Number(k)} × {Number(feeV)} ETH = <span className="font-semibold">{fmt(Number(k) * Number(feeV), 5)} ETH</span>, about ${fmt(r.courtUsd)}.
            </p>
            <p className="tnum mt-1 font-serif text-xl leading-snug">
              For that to be {Number(pct)}% of the epoch&rsquo;s revenue, the epoch must take in ${usd(r.revenueUsd)}: {r.sales.toLocaleString("en-US")} {r.sales === 1 ? "sale" : "sales"} at ${Number(price)}.
            </p>
          </>
        ) : (
          <p className="text-muted">
            Every input must be a number above zero; k is a whole number from 1 to {BREAK_EVEN_MAX_K} (the vault&rsquo;s limit), the target is at most 100%, and absurdly large or small values are not shown.
          </p>
        )}
        <p className="mt-2 text-xs text-muted">
          Testnet fees, not a mainnet quote. A mainnet Kleros court sets its own fee per juror, so read <code className="font-mono">arbitrationCost</code> on the
          mainnet KlerosCore before using these numbers. No mainnet figure is shown here.
        </p>
      </div>
    </section>
  );
}
