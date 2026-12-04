"use client";
// Paste an address, no wallet: sums the Refund events paid to it across every Bellwether vault.
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { buyerReport, demoBuyers, type BuyerReport } from "@/lib/chain";
import { AGENTS, FFWD, epochHref, sellerHref, vaultLabel } from "@/lib/config";
import { readSeller } from "@/lib/ens";
import { isOwedRefund } from "@/lib/epochText";
import { formatUsdc } from "@/lib/stats";
import { conversionsForBuyer, convKey, formatEth } from "@/lib/uniswap";
import { ErrorBox, LoadingBlock, TxLink, useAsync } from "./ui";
import { ConversionLine } from "./Uniswap";

/** The error for a lookup input that is not an address. An ENS name gets a hint: this page takes 0x addresses only. */
export function lookupError(v: string): string {
  return /\.eth$/i.test(v.trim())
    ? "This lookup takes a 0x buyer address, not an ENS name. Paste the address. A seller's ENS name has its own page under Sellers."
    : "That is not an address: 0x followed by 40 hex characters.";
}

export function BuyerLookup() {
  const id = useId();
  const [input, setInput] = useState("");
  const [addr, setAddr] = useState<Address | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const demo = useAsync(() => demoBuyers(), []);

  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("address");
      if (q && isAddress(q)) {
        setInput(q);
        setAddr(getAddress(q));
      }
    } catch {
      /* ignore */
    }
  }, []);

  function lookup(v: string) {
    if (!isAddress(v, { strict: false })) {
      setErr(lookupError(v));
      // Clear the previous result and its ?address= so it is not read as the answer for what was just typed.
      setAddr(null);
      try {
        const u = new URL(window.location.href);
        u.searchParams.delete("address");
        window.history.replaceState(null, "", u.toString());
      } catch {
        /* ignore */
      }
      return;
    }
    setErr(null);
    const a = getAddress(v);
    setAddr(a);
    try {
      const u = new URL(window.location.href);
      u.searchParams.set("address", a);
      window.history.replaceState(null, "", u.toString());
    } catch {
      /* ignore */
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    lookup(input.trim());
  }

  function tryAddr(a: Address) {
    setInput(a);
    lookup(a);
  }

  return (
    <div className="max-w-3xl">
      <h1 className="font-serif text-3xl sm:text-4xl">Were you refunded?</h1>
      <p className="mt-2 text-muted">Paste a buyer address. No wallet connection: this only reads the Kleros-court vaults&rsquo; public Refund events (the fast-forward demo vault is not
        counted).</p>
      <form onSubmit={submit} className="mt-6" noValidate>
        <label htmlFor={`${id}-a`} className="block text-sm font-medium">
          Buyer address
        </label>
        <div className="mt-1 flex flex-col gap-2 sm:flex-row">
          <input
            id={`${id}-a`}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="0x… (buyer wallet address)"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={err ? true : undefined}
            aria-describedby={err ? `${id}-err` : undefined}
            className="min-w-0 flex-1 rounded border border-muted/70 bg-surface px-3 py-2 font-mono text-sm"
          />
          <button type="submit" className="rounded bg-ink px-4 py-2 text-sm font-medium text-bg hover:opacity-90">
            Look up
          </button>
        </div>
      </form>
      {err && (
        <p id={`${id}-err`} role="alert" className="mt-2 text-sm text-liable-ink">
          {err}
        </p>
      )}
      {demo.status === "ok" && (demo.data.quiet || demo.data.claimant) && (
        <p className="mt-3 text-sm text-muted">
          Try:{" "}
          {demo.data.quiet && (
            <button type="button" className="link underline" onClick={() => tryAddr(demo.data.quiet!)}>
              a buyer who never complained
            </button>
          )}
          {demo.data.quiet && demo.data.claimant && " · "}
          {demo.data.claimant && (
            <button type="button" className="link underline" onClick={() => tryAddr(demo.data.claimant!)}>
              the buyer who opened the claim
            </button>
          )}
        </p>
      )}
      {/* One persistent live region: screen readers announce the result when it replaces the loading line. */}
      <div className="mt-8" role="status" aria-live="polite">
        {addr && <Result addr={addr} />}
      </div>
    </div>
  );
}

function Result({ addr }: { addr: Address }) {
  const r = useAsync(() => buyerReport(addr), [addr]);
  if (r.status === "loading")
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <span className="skeleton inline-block h-2 w-2 shrink-0 rounded-full !bg-muted" aria-hidden />
        Reading Refund events…
      </p>
    );
  if (r.status === "error") return <ErrorBox error={r.error} onRetry={r.retry} />;
  return <Report addr={addr} r={r.data} />;
}

/** The ENS name of an address, for the agent names this site knows (the watchdog), only if the name's live address
 *  record (coin type 2147905262) points back at it. */
async function knownName(addr: Address): Promise<string | null> {
  const cands = AGENTS.filter((a) => a.address?.toLowerCase() === addr.toLowerCase());
  for (const a of cands) {
    const r = await readSeller(a.name);
    if (r.trusted && r.payee?.toLowerCase() === addr.toLowerCase()) return r.name;
  }
  return null;
}

function Report({ addr, r }: { addr: Address; r: BuyerReport }) {
  const ens = useAsync(() => knownName(addr).catch(() => null), [addr], "ens:");
  const total = r.refunds.reduce((a, x) => a + x.amount, 0n);
  const classes = new Set(r.refunds.map((x) => `${x.vault}:${x.epoch}`));
  const claimed = new Set(r.claims.map((c) => `${c.vault}:${c.epoch}`));
  const complainedInRefunded = [...classes].filter((c) => claimed.has(c)).length;
  const owed = r.refunds.filter(isOwedRefund);
  // Refunds this buyer later took in ETH via Uniswap v4 (a failed read only hides the lines).
  const cv = useAsync(
    () => conversionsForBuyer(addr, r.refunds.map((x) => ({ vault: x.vault, epoch: x.epoch, index: x.index, buyer: addr, amount: x.amount }))),
    [addr, r.refunds.length],
    "uni:",
  );
  const conv = cv.data ?? new Map();
  const converted = [...conv.values()].filter((c) => c.kind === "converted");
  const ethOut = converted.reduce((a, c) => a + c.amountOut, 0n);
  return (
    <section>
      {total > 0n ? (
        <>
          <p className="font-serif text-2xl leading-snug sm:text-3xl">
            You were refunded <span className="tnum text-refund-ink">${formatUsdc(total)}</span> from {classes.size} class{classes.size === 1 ? "" : "es"}.
          </p>
          {complainedInRefunded === 0 ? (
            <p className="mt-1 font-serif text-2xl text-refund-ink">You never complained.</p>
          ) : (
            <p className="mt-1 font-serif text-xl">You opened the claim in {complainedInRefunded} of them.</p>
          )}
        </>
      ) : r.purchases.length ? (
        <p className="font-serif text-2xl">No refunds for this address: its classes were found as promised or are not ruled yet.</p>
      ) : (
        <>
          <p className="font-serif text-2xl">This address has not bought from a Kleros-court Bellwether vault.</p>
          <p className="mt-1 text-sm text-muted">
            The fast-forward demo vault (a mock arbitrator, not Kleros) is left out of this lookup. Its refunds are listed on its epoch pages:{" "}
            {FFWD.vaults.flatMap((v) =>
              v.epochs.map((n, i) => (
                <span key={`${v.address}-${n}`}>
                  {i > 0 && ", "}
                  <Link href={epochHref(v.address, n)} className="link">
                    epoch {n}
                  </Link>
                </span>
              )),
            )}
            .
          </p>
        </>
      )}
      {ens.data && (
        <p className="mt-2 text-sm">
          ENS name:{" "}
          <Link href={sellerHref(ens.data)} className="link font-medium">
            {ens.data}
          </Link>{" "}
          <span className="text-muted">(its address record on Sepolia ENS points back at this wallet)</span>
        </p>
      )}
      <p className="tnum mt-2 text-sm text-muted">
        {r.purchases.length} purchase{r.purchases.length === 1 ? "" : "s"} · {r.refunds.length} refund{r.refunds.length === 1 ? "" : "s"}
        {owed.length ? ` · ${owed.length} credited as a pull payment (the push failed; claimOwed pays it)` : ""} · <span className="break-all font-mono">{addr}</span>
      </p>
      {converted.length > 0 && (
        <p className="tnum mt-2 text-sm">
          {converted.length} of {r.refunds.length} refund{r.refunds.length === 1 ? "" : "s"} then taken in ETH via Uniswap v4: <span className="font-semibold">{formatEth(ethOut)} ETH</span> received, no gas paid.
        </p>
      )}
      {r.refunds.length > 0 && (
        <ul className="mt-6 divide-y divide-line rounded-lg border border-line bg-surface">
          {r.refunds.map((x) => {
            const c = conv.get(convKey(x.vault, x.epoch, x.index));
            return (
            <li key={`${x.txHash}-${x.index}`} className="tnum flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm">
              <span>
                {x.sellerName} <span className="text-muted">({vaultLabel(x.vaultKey)})</span> ·{" "}
                <Link href={epochHref(x.vault, x.epoch)} className="link">
                  epoch {x.epoch}
                </Link>{" "}
                · sale {x.index + 1}
              </span>
              <span>
                {formatUsdc(x.amount)} USDC{isOwedRefund(x) ? " (credited as a pull payment: claimOwed)" : ""} · <TxLink hash={x.txHash} />
              </span>
              {c && (
                <span className="basis-full text-xs leading-5 text-muted">
                  <ConversionLine c={c} />
                </span>
              )}
            </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
