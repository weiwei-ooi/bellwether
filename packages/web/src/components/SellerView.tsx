"use client";
// A seller's live ENS record (Sepolia ENSv2), the epochs of the vault its address record points at, and what a
// buyer agent's guard decides at a chosen max harm rate.
import Link from "next/link";
import { useId, useState } from "react";
import { readSeller, sellerLabel, type EnsRecord } from "@/lib/ens";
import { isRuled, statusText, vaultInfo, vaultSummary, type VaultSummary } from "@/lib/chain";
import { guardDecision } from "@/lib/guard";
import { harmRate } from "@/lib/stats";
import { SITE, arbiscanAddress, ensAppName, epochHref, knownKlerosVault, sellerHref } from "@/lib/config";
import { arbiscanTxLabel, hostPath, isLocalUrl, klerosCaseLabel, safeSourceUrl } from "@/lib/safe";
import { AddrLink, Badge, ErrorBox, Eyebrow, LoadingBlock, SourceLink, ago, useAsync } from "./ui";

export function SellerView({ name }: { name: string }) {
  const valid = sellerLabel(name) !== null;
  const rec = useAsync(() => (valid ? readSeller(name) : Promise.reject(new Error(`${name} is not a direct subname of bellwether.eth`))), [name], "ens:");
  // The seller's name as its vault states it, only for a trusted record pointing at a known Bellwether vault.
  const payee = rec.status === "ok" && rec.data.trusted && rec.data.payee && knownKlerosVault(rec.data.payee) ? rec.data.payee : null;
  const vinfo = useAsync(() => (payee ? vaultInfo(payee) : Promise.resolve(null)), [payee ?? ""]);
  return (
    <div>
      <nav aria-label="Sellers" className="flex flex-wrap gap-2 text-sm">
        {SITE.sellers.map((s) => (
          <Link key={s} href={sellerHref(s)} aria-current={s === name ? "page" : undefined} className={`rounded border px-2.5 py-1 ${s === name ? "border-ink" : "border-line text-muted hover:text-ink"}`}>
            {s}
          </Link>
        ))}
      </nav>
      <header className="mt-6 max-w-3xl">
        <Eyebrow>Seller · live ENS record on Sepolia</Eyebrow>
        <h1 className="mt-2 break-words font-serif text-3xl sm:text-4xl">{name}</h1>
        {vinfo.status === "ok" && vinfo.data && <p className="font-serif text-xl text-muted">{vinfo.data.sellerName}</p>}
        <p className="mt-2 text-muted">The court measures, ENS remembers. A seller can redeploy its vault but not its name: the harm rate the court measured, with its interval and the money already refunded, lives here, and buyer agents read it before they pay.</p>
      </header>
      <div className="mt-8">
        {rec.status === "loading" ? <LoadingBlock label="Reading ENS" /> : rec.status === "error" ? <ErrorBox error={rec.error} onRetry={rec.retry} what="ENS" /> : <SellerBody r={rec.data} />}
      </div>
    </div>
  );
}

function Row({ k, children, mono }: { k: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-line py-2 last:border-0 sm:grid-cols-[13rem,1fr] sm:gap-4">
      <dt className="font-mono text-xs text-muted">{k}</dt>
      <dd className={`min-w-0 break-words ${mono ? "font-mono text-xs" : "tnum"}`}>{children}</dd>
    </div>
  );
}

function SellerBody({ r }: { r: EnsRecord }) {
  const t = r.texts;
  if (!r.payee && Object.values(t).every((v) => v === null)) return <NoRecord r={r} />;
  const vault = useAsync(() => (r.payee ? vaultSummary(r.payee) : Promise.reject(new Error("no address record for coin type 2147905262"))), [r.payee ?? ""]);
  // Links only from a trusted record (the resolver bellwether.eth registers); otherwise the values show as text.
  const lastCase = r.trusted ? safeSourceUrl(t["eth.bellwether.last-case"]) : null;
  const source = r.trusted ? safeSourceUrl(t["eth.bellwether.source"]) : null;
  const endpoint = t["agent-endpoint[x402]"] ?? t["agent-endpoint[web]"];
  const show = (v: string | null) => (v === null ? <span className="text-muted">not set</span> : v);

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr),24rem]">
      <section aria-labelledby="rec-h" className="min-w-0 rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="rec-h" className="text-sm font-semibold">
            Record
          </h2>
          <p className="text-xs text-muted">
            read {ago(r.readAt)} via the Universal Resolver · <SourceLink href={ensAppName(r.name)}>ENS app</SourceLink>
          </p>
        </div>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-6 gap-y-2">
          <p className="tnum font-serif text-5xl">{show(t["eth.bellwether.harm-rate"])}</p>
          <p className="text-sm text-muted">
            harm rate · 95% interval <span className="tnum text-ink">{t["eth.bellwether.harm-rate.ci95"] !== null ? t["eth.bellwether.harm-rate.ci95"].replace("-", "–") : show(null)}</span>
            <br />
            over <span className="tnum text-ink">{show(t["eth.bellwether.cases"])}</span> cases in <span className="tnum text-ink">{show(t["eth.bellwether.epochs"])}</span> ruled epoch
            {t["eth.bellwether.epochs"] === "1" ? "" : "s"}
          </p>
        </div>
        <div className="mt-4 lg:hidden">
          <GuardBox r={r} />
        </div>
        <dl className="mt-4">
          <Row k="eth.bellwether.refunded-usdc">{t["eth.bellwether.refunded-usdc"] !== null ? `${t["eth.bellwether.refunded-usdc"]} USDC` : show(null)}</Row>
          <Row k="eth.bellwether.sales">{show(t["eth.bellwether.sales"])}</Row>
          <Row k="eth.bellwether.last-case">{lastCase ? <SourceLink href={lastCase} title={lastCase}>{klerosCaseLabel(lastCase) ?? hostPath(lastCase)}</SourceLink> : show(t["eth.bellwether.last-case"])}</Row>
          <Row k="eth.bellwether.source" mono>
            {source ? (
              <SourceLink href={source} title={source}>
                {arbiscanTxLabel(source) ?? hostPath(source)}
              </SourceLink>
            ) : (
              show(t["eth.bellwether.source"])
            )}
          </Row>
          <Row k="eth.bellwether.updated">{show(t["eth.bellwether.updated"])}</Row>
          <Row k="eth.bellwether.failsafe-epochs">{show(t["eth.bellwether.failsafe-epochs"])}</Row>
          <Row k="addr (coin 2147905262)" mono>
            {r.payee ? <AddrLink address={r.payee}>{r.payee}</AddrLink> : show(null)}
          </Row>
          <Row k="eth.bellwether.vault" mono>
            {show(t["eth.bellwether.vault"])}
          </Row>
          <Row k="agent-endpoint[x402]" mono>
            {show(endpoint)}
            {isLocalUrl(endpoint) && <span className="ml-1 font-sans text-muted">(local demo endpoint)</span>}
          </Row>
          {t["agent-context"] && <Row k="agent-context">{t["agent-context"]}</Row>}
          <Row k="resolver" mono>
            {r.resolver ? <SourceLink href={`https://sepolia.etherscan.io/address/${r.resolver}`}>{r.resolver}</SourceLink> : show(null)}{" "}
            {r.trusted ? <Badge tone="neutral">registered by bellwether.eth</Badge> : <Badge tone="liable">not the registered resolver</Badge>}
          </Row>
        </dl>
        <VaultCheck r={r} vault={vault.status === "ok" ? vault.data : null} />
      </section>

      <div className="space-y-6">
        <div className="hidden lg:block">
          <GuardBox r={r} />
        </div>
        <section aria-labelledby="ep-h" className="rounded-lg border border-line bg-surface p-4">
          <h2 id="ep-h" className="text-sm font-semibold">
            Epochs of the vault this name pays
          </h2>
          {vault.status === "loading" ? (
            <LoadingBlock label="Reading the vault" />
          ) : vault.status === "error" ? (
            <ErrorBox error={vault.error} onRetry={vault.retry} />
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {[...vault.data.epochs].reverse().map((e) => (
                <li key={e.n} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                  <Link href={epochHref(vault.data.address, e.n)} className="link">
                    Epoch {e.n}
                  </Link>
                  <span className="tnum text-muted">
                    {e.sales} sale{e.sales === 1 ? "" : "s"} · {isRuled(e.status) && e.decided > 0 ? `${e.liable}/${e.decided} liable` : statusText(e.status)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/** The ENS record is a mirror of vault state: show whether it agrees with the vault right now. */
function VaultCheck({ r, vault }: { r: EnsRecord; vault: VaultSummary | null }) {
  if (!vault) return null;
  const ruled = vault.epochs.filter((e) => isRuled(e.status) && e.decided > 0);
  const L = ruled.reduce((a, e) => a + e.liable, 0);
  const D = ruled.reduce((a, e) => a + e.decided, 0);
  const live = D > 0 ? harmRate(L, D).rateText : "n/a";
  const same = live === r.texts["eth.bellwether.harm-rate"];
  return (
    <p className="mt-4 border-t border-line pt-3 text-sm text-muted">
      The vault (<SourceLink href={arbiscanAddress(vault.address)}>{vault.sellerName}</SourceLink>) says {L}/{D} ={" "}
      <span className="tnum text-ink">{live}</span> right now:{" "}
      {same ? "the ENS record matches." : "the ENS record has not caught up yet (the keeper syncs it after each ruling)."}
    </p>
  );
}

function GuardBox({ r }: { r: EnsRecord }) {
  const [max, setMax] = useState(0.2);
  const [minCases, setMinCases] = useState(1);
  const id = useId();
  const d = guardDecision(
    {
      raw: { harmRate: r.texts["eth.bellwether.harm-rate"], cases: r.texts["eth.bellwether.cases"], failsafeEpochs: r.texts["eth.bellwether.failsafe-epochs"] },
      payee: r.payee,
      trustedResolver: r.trusted,
    },
    { maxHarmRate: max, minCases },
  );
  return (
    <section aria-labelledby={`${id}-h`} className="rounded-lg border border-line bg-surface p-4">
      <h2 id={`${id}-h`} className="text-sm font-semibold">
        What a buyer agent sees
      </h2>
      <p className="mt-1 text-sm text-muted">The guard (packages/ens guardedFetch) reads this name before it pays and refuses above its max harm rate.</p>
      <label htmlFor={`${id}-max`} className="mt-4 block text-sm">
        Max harm rate: <span className="tnum font-semibold">{max.toFixed(2)}</span>
      </label>
      <input id={`${id}-max`} type="range" min={0} max={1} step={0.01} value={max} onChange={(e) => setMax(Number(e.target.value))} className="mt-2 w-full accent-[rgb(var(--ink))]" />
      <label htmlFor={`${id}-min`} className="mt-3 block text-sm">
        Min ruled cases before the rule applies
      </label>
      <input
        id={`${id}-min`}
        type="number"
        min={0}
        max={100}
        value={minCases}
        onChange={(e) => setMinCases(Math.max(0, Math.min(100, Math.floor(Number(e.target.value) || 0))))}
        className="tnum mt-1 w-24 rounded border border-muted/70 bg-bg px-2 py-1"
      />
      <div aria-live="polite" className={`mt-4 rounded-md border p-3 ${d.action === "refuse" ? "border-liable/60 bg-liable-soft" : "border-refund/60 bg-refund-soft"}`}>
        <p className={`font-serif text-2xl ${d.action === "refuse" ? "text-liable-ink" : "text-refund-ink"}`}>{d.action === "refuse" ? "Refuses to pay" : "Pays"}</p>
        <p className="mt-1 text-sm">{d.message}</p>
        <p className="mt-1 font-mono text-xs text-muted">reason: {d.reason}</p>
      </div>
    </section>
  );
}

function NoRecord({ r }: { r: EnsRecord }) {
  return (
    <div className="max-w-3xl rounded-lg border border-line bg-surface p-4">
      <h2 className="font-serif text-2xl">No Bellwether record</h2>
      <p className="mt-2 text-sm text-muted">
        {r.name} has no eth.bellwether.* text records and no vault address on Sepolia ENS. A buyer agent&rsquo;s guard refuses to pay a name like this. Known sellers:{" "}
        {SITE.sellers.map((s, i) => (
          <span key={s}>
            {i > 0 && ", "}
            <Link href={sellerHref(s)} className="link">
              {s}
            </Link>
          </span>
        ))}
        .
      </p>
      <p className="mt-2 text-xs text-muted">
        Read {ago(r.readAt)} via the Universal Resolver · <SourceLink href={ensAppName(r.name)}>ENS app</SourceLink>
      </p>
    </div>
  );
}
