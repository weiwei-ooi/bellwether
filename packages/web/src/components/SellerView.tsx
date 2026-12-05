"use client";
// A seller's live ENS record (Sepolia ENSv2), the epochs of the vault its address record points at, and what a
// buyer agent's guard decides at a chosen max harm rate.
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { describePreference, isAgentRecord, readSeller, sellerLabel, type EnsRecord } from "@/lib/ens";
import { buyerReport, isRuled, statusText, vaultCheckFacts, vaultInfo, vaultSummary, type VaultSummary } from "@/lib/chain";
import { guardDecision } from "@/lib/guard";
import { lapsedEpoch } from "@/lib/epochText";
import { formatUsdc } from "@/lib/stats";
import { conversionsForBuyer, formatEth } from "@/lib/uniswap";
import { AGENTS, SITE, agentContextAuditNote, arbiscanAddress, isRetiredVault, ensAppName, epochHref, knownKlerosVault, sellerHref, vaultLabel, knownVault, watchdogNoteFor } from "@/lib/config";
import { arbiscanTxLabel, hostPath, isLocalUrl, klerosCaseLabel, safeSourceUrl } from "@/lib/safe";
import { AddrLink, Ago, Badge, ErrorBox, Eyebrow, LoadingBlock, SourceLink, TxLink, fmtTime, useAsync, useTabTitle } from "./ui";
import { ConversionLine } from "./Uniswap";

/** Vault A (Sage Research API). Its epoch 0 claim came from the watchdog's wallet, but a night-1 ops script opened
 *  it, not the watchdog agent (docs/live-demo.md: class A "is real but filed by scripts"). Its epoch 1 is the class
 *  the agents ran, whose refunds the refund signer converted to ETH with the watchdog's key. */
const VAULT_A = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";
const SCRIPT_FILED_CLAIMS: { vault: string; epoch: number }[] = [{ vault: VAULT_A, epoch: 0 }];

/** True for a claim that a script opened from the watchdog's wallet (not the agent). Only these exact epochs, so a
 *  claim the agent opens later is never labelled this way before the site is rebuilt. */
export function scriptFiledClaim(vault: string, epoch: number): boolean {
  return SCRIPT_FILED_CLAIMS.some((c) => c.vault.toLowerCase() === vault.toLowerCase() && c.epoch === epoch);
}

/** Whether the page shows a name as an agent: the live record decides once it is read; until then (or if the read
 *  fails) the static list of known agents does, so the watchdog is never shown as a seller while ENS loads. */
export function showAsAgent(status: "loading" | "ok" | "error", recordIsAgent: boolean, knownAgent: boolean): boolean {
  return status === "ok" ? recordIsAgent : knownAgent;
}

/** The outcome shown in an epoch row, worded as the home and epoch pages word it. */
export function epochRowOutcome(e: Parameters<typeof lapsedEpoch>[0] & { liable: number; sales?: number }): string {
  if (lapsedEpoch(e)) return "lapsed (not a harm datapoint)";
  // Same word as the epoch page's badge: an epoch closed with 0 sales is Settled on chain but "Empty" on the site.
  if (e.status === "Settled" && e.sales === 0) return "Empty";
  if (isRuled(e.status) && e.decided > 0) return `${e.liable} of ${e.decided} judged not as promised`;
  return statusText(e.status);
}

/** The Record card's big number in plain words, built only from the live record's text values, so it is right for
 *  every seller and after every new ruling. A percentage, not a count: the writer rounds the rate up, and its
 *  denominator also holds fail-safe epochs, so a count worked back from it could be wrong. Pure (tested). */
export function harmReadingText(t: Record<string, string | null>): string | null {
  const rateText = t["eth.bellwether.harm-rate"];
  const casesText = t["eth.bellwether.cases"];
  if (rateText == null || casesText == null) return null;
  const rate = Number(rateText);
  const cases = Number(casesText);
  const failsafe = Number(t["eth.bellwether.failsafe-epochs"] ?? "0");
  if (!Number.isFinite(rate) || !Number.isInteger(cases) || !Number.isInteger(failsafe) || cases < 0 || failsafe < 0) return null;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  if (cases === 0 && failsafe === 0) return "In plain words: the court has not ruled on any of this seller's answers yet, so this number is not a measurement yet.";
  const [lo, hi] = (t["eth.bellwether.harm-rate.ci95"] ?? "").split("-").map((x) => (x.trim() === "" ? NaN : Number(x)));
  const head =
    cases > 0
      ? `In plain words: the Kleros court ruled on ${cases} of this seller's answers, picked at random from its sales, and judged ${pct(rate)} of them not as promised`
      : "In plain words: the court has not ruled on any answer yet; this rate comes only from epochs refunded in full by a fail-safe";
  const fs = cases > 0 && failsafe > 0 ? ` (this also counts ${failsafe} epoch${failsafe === 1 ? "" : "s"} refunded in full by a fail-safe, each as broken promises)` : "";
  const ci = Number.isFinite(lo) && Number.isFinite(hi) ? ` The true rate is likely between ${pct(lo)} and ${pct(hi)} (95% interval); more cases make that range narrower.` : "";
  // Nothing judged not as promised (the writer rounds the rate up, so 0 means none): the court's rulings owe no refund.
  if (cases > 0 && failsafe === 0 && rate === 0)
    return `In plain words: the Kleros court ruled on ${cases} of this seller's answers, picked at random from its sales, and found ${cases === 1 ? "it" : "every one"} as promised, so no buyer was owed a refund.${ci}`;
  const ruled = t["eth.bellwether.epochs"] === "1" ? "In the one ruled epoch" : "In each ruled epoch";
  return `${head}${fs}. ${ruled}, every buyer, including those who never complained, got back the share of their payment that was judged not as promised in that epoch.${ci}`;
}

/** Who runs the demo sellers and how they were set to cheat, so a visitor knows the cheating was staged. Hand-written:
 *  after class D is ruled, update Sage's counts (docs/class-d-runbook.md section 6). Keys are lowercase. */
const DEMO_SELLER_NOTE: Record<string, string> = {
  "sage.bellwether.eth":
    "On about 40% of sales we set it, on purpose, to give an answer that the source it cites does not back up (often a true statement citing the wrong passage), so the court has something to find. In its three epochs with sales it actually cheated on 118 of 280 sales (42%). The court judged 15 of the 280 sales, picked at random, and 7 of those 15 happened to be cheats, and the court agreed on each one, so its record now reads 47%, with a 95% interval of 24% to 70%. The true 42% is inside that interval: a small sample can land above or below the true rate.",
  "atlas.bellwether.eth":
    "On 6 of the 60 sales in its first epoch (10%) we set it, on purpose, to give an answer that the source it cites does not back up. The 3 sales the court drew there all happened to be honest ones, which is why its record shows no harm: a small sample often misses a low cheat rate.",
};

export function SellerView({ name: raw }: { name: string }) {
  // ENS names are case-insensitive: SAGE.bellwether.eth gets the same page (demo note, highlighted tab) as sage.bellwether.eth.
  const name = raw.toLowerCase();
  const valid = sellerLabel(name) !== null;
  const rec = useAsync(() => (valid ? readSeller(name) : Promise.reject(new Error(`${name} is not a direct subname of bellwether.eth`))), [name], "ens:");
  // The seller's name as its vault states it, only for a trusted record pointing at a known Bellwether vault.
  const payee = rec.status === "ok" && rec.data.trusted && rec.data.payee && knownKlerosVault(rec.data.payee) ? rec.data.payee : null;
  const vinfo = useAsync(() => (payee ? vaultInfo(payee) : Promise.resolve(null)), [payee ?? ""]);
  const known = AGENTS.find((a) => a.name === name);
  const agent = showAsAgent(rec.status, rec.status === "ok" && isAgentRecord(rec.data), !!known);
  // Not a seller: outside bellwether.eth, or a subname with no record (the same test SellerBody uses to show NoRecord).
  const noRecord = !valid || (rec.status === "ok" && !rec.data.payee && Object.values(rec.data.texts).every((v) => v === null));
  // /seller/?name=… has no build-time title; match the static /seller/<name>/ route's.
  useTabTitle(`${name || "Sellers"} · Bellwether`);
  // Open at the top. When this seller's ENS record is already cached (e.g. read on the home page), the full page
  // renders at once and Chrome's scroll anchoring undoes Next's scroll-to-top, leaving a wide screen at the bottom.
  useEffect(() => {
    if (!window.location.hash) window.scrollTo(0, 0);
  }, [name]);
  const tab = (s: string) => (
    <Link key={s} href={sellerHref(s)} aria-current={s === name ? "page" : undefined} className={`rounded border px-2.5 py-1 ${s === name ? "border-ink" : "border-line text-muted hover:text-ink"}`}>
      {s}
    </Link>
  );
  return (
    <div>
      <nav aria-label="Sellers and agents" className="flex flex-wrap items-center gap-2 text-sm">
        {/* Each label wraps together with its own chips, so on a phone "Buyer agent" never lands beside a seller. */}
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">Sellers:</span>
          {SITE.sellers.map(tab)}
        </span>
        {AGENTS.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted sm:ml-1 sm:border-l sm:border-line sm:pl-3">Buyer agent{AGENTS.length === 1 ? "" : "s"} (not a seller):</span>
            {AGENTS.map((a) => tab(a.name))}
          </span>
        )}
      </nav>
      <header className="mt-6 max-w-3xl">
        <Eyebrow>{agent ? "Agent · live ENS record on Sepolia" : !valid ? "ENS name · not a Bellwether seller" : noRecord ? "ENS name · live record on Sepolia" : "Seller · live ENS record on Sepolia"}</Eyebrow>
        <h1 className="mt-2 break-words font-serif text-3xl sm:text-4xl">{name}</h1>
        {vinfo.status === "ok" && vinfo.data && <p className="font-serif text-xl text-muted">{vinfo.data.sellerName}</p>}
        {agent ? (
          <p className="mt-2 text-muted">
            {known?.role === "watchdog"
              ? "A buyer agent, not a seller. The watchdog buys answers like any other buyer, checks each one against the source it cites, and opens a claim when it finds answers that do not keep the seller's promise. No vault stands behind this name, so it has no harm rate."
              : "This name has no Bellwether seller record and its address is not a Bellwether vault, so it has no harm rate. Below is what its ENS record says."}
          </p>
        ) : noRecord ? null : (
          <p className="mt-2 text-muted">
            This is the seller&rsquo;s public track record, stored on its ENS name. ENS (Ethereum Name Service) is a public name system, like web addresses but
            for wallets: anyone can read the records saved under a name such as {name}. Bellwether writes the Kleros court&rsquo;s results here: the harm rate
            (the share of checked answers judged not to keep the seller&rsquo;s promise), how certain that number is, and the money already refunded. The
            seller cannot overwrite this record, or escape it by starting a new vault. Buyer agents can read it before they pay.
          </p>
        )}
        {!agent && DEMO_SELLER_NOTE[name] && (
          <p className="mt-2 text-sm">
            <strong className="font-medium">Demo seller, run by us.</strong> {DEMO_SELLER_NOTE[name]} See{" "}
            <Link className="link" href="/mechanism/#limits">
              Honest limits
            </Link>
            .
          </p>
        )}
      </header>
      <div className="mt-8">
        {!valid ? (
          <NotBellwetherName name={name} />
        ) : rec.status === "loading" ? (
          <LoadingBlock label="Reading ENS" />
        ) : rec.status === "error" ? (
          <ErrorBox error={rec.error} onRetry={rec.retry} what="ENS" />
        ) : agent ? (
          <AgentBody r={rec.data} />
        ) : (
          <SellerBody r={rec.data} />
        )}
      </div>
    </div>
  );
}

/** ENSIP-31 payment-preference, decoded. */
function Preference({ r }: { r: EnsRecord }) {
  const list = describePreference(r.preference);
  if (list === null) return <span className="text-muted">set, but not a valid ERC-7930 list</span>;
  if (!list.length) return <span className="text-muted">not set</span>;
  return (
    <ol className="list-none space-y-0.5 p-0">
      {list.map((e, i) => (
        <li key={i}>
          <span className="tnum text-muted">{i + 1}.</span> {e.text}
        </li>
      ))}
    </ol>
  );
}

/** The x402 endpoint record; a loopback or private address is not something a buyer elsewhere can reach. */
function Endpoint({ value }: { value: string | null }) {
  if (value === null) return <span className="font-sans text-muted">not set</span>;
  if (isLocalUrl(value)) return <span className="font-sans text-muted">no public endpoint yet (the record points at a local demo address)</span>;
  return <>{value}</>;
}

function AgentBody({ r }: { r: EnsRecord }) {
  const t = r.texts;
  const known = AGENTS.find((a) => a.name === r.name);
  const wallet = r.payee;
  // Live, from the vaults' events: what this address bought, the claims it opened, its refunds and conversions.
  const rep = useAsync(() => (wallet ? buyerReport(wallet) : Promise.resolve(null)), [wallet ?? ""]);
  const refunds = rep.status === "ok" && rep.data ? rep.data.refunds : [];
  const conv = useAsync(
    () => (wallet && refunds.length ? conversionsForBuyer(wallet, refunds.map((x) => ({ vault: x.vault, epoch: x.epoch, index: x.index, buyer: wallet, amount: x.amount }))) : Promise.resolve(new Map())),
    [wallet ?? "", refunds.length],
    "uni:",
  );
  const converted = [...(conv.data?.values() ?? [])].filter((c) => c.kind === "converted");
  const matchesNotes = !!(known?.address && wallet && known.address.toLowerCase() === wallet.toLowerCase());
  const va = knownVault(VAULT_A);
  const vaultAName = va ? `${va.sellerName}, ${vaultLabel(va.key)}` : "vault A";
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr),24rem] lg:items-start">
      <section aria-labelledby="rec-h" className="min-w-0 rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="rec-h" className="text-sm font-semibold">
            Record
          </h2>
          <p className="text-xs text-muted">
            read <Ago ms={r.readAt} /> via the Universal Resolver · <SourceLink href={ensAppName(r.name)}>ENS app</SourceLink>
          </p>
        </div>
        <dl className="mt-3">
          <Row k="description" hint="Its own short description">
            {t["description"] ?? <span className="text-muted">not set</span>}
            {known?.role === "watchdog" && /audit|class action/i.test(t["description"] ?? "") && (
              <span className="mt-1 block font-sans text-xs text-muted">
                This site calls a &ldquo;class action&rdquo; a claim. Here the agent&rsquo;s &ldquo;audits&rdquo; means it checks the answers it buys. On this site an audit is a vault&rsquo;s own rule for sending an epoch to court with no complaint, which this agent does not run.
              </span>
            )}
          </Row>
          <Row k="addr (coin 2147905262)" hint="Wallet address on Arbitrum Sepolia" mono>
            {wallet ? <AddrLink address={wallet}>{wallet}</AddrLink> : <span className="text-muted">not set</span>}{" "}
            {matchesNotes && <span className="font-sans text-muted">(the same wallet named in the watchdog&rsquo;s published notes)</span>}
          </Row>
          <Row k="payment-preference (ENSIP-31)" hint="What it accepts as payment">
            <Preference r={r} />
          </Row>
          {(t["agent-endpoint[x402]"] ?? t["agent-endpoint[web]"]) !== null && (
            <Row k="agent-endpoint[x402]" hint="Where buyers call it" mono>
              <Endpoint value={t["agent-endpoint[x402]"] ?? t["agent-endpoint[web]"]} />
            </Row>
          )}
          {t["agent-context"] && (
            <Row k="agent-context" hint="Its own description for agents">
              {t["agent-context"]}
            </Row>
          )}
          <Row k="resolver" hint="Contract that serves this record" mono>
            {r.resolver ? <SourceLink href={`https://sepolia.etherscan.io/address/${r.resolver}`}>{r.resolver}</SourceLink> : <span className="text-muted">not set</span>}{" "}
            {r.trusted ? <Badge tone="neutral">registered by bellwether.eth</Badge> : <Badge tone="liable">not the registered resolver</Badge>}
          </Row>
        </dl>
        <p className="mt-4 border-t border-line pt-3 text-sm text-muted">
          The vault always pays a refund in USDC. Bellwether&rsquo;s refund signer (a script Bellwether runs, separate from the vault) then reads this preference,
          but only if the name&rsquo;s address record is the wallet, and uses it to choose the asset the refund is converted to through the Uniswap v4 converter.
          {known?.role === "watchdog" ? (
            <>
              {" "}For the watchdog&rsquo;s refunds from{" "}
              <Link href={epochHref(VAULT_A, 1)} className="link">
                {vaultAName}, epoch 1
              </Link>
              , the refund signer read ETH from this record and signed the conversion orders with the watchdog&rsquo;s key; the watchdog agent itself did not
              sign them.
            </>
          ) : null}
        </p>
      </section>

      <section aria-labelledby="act-h" className="min-w-0 rounded-lg border border-line bg-surface p-4">
        <h2 id="act-h" className="text-sm font-semibold">
          What this wallet did (live, from the vaults&rsquo; events)
        </h2>
        {!wallet ? (
          <p className="mt-2 text-sm text-muted">No address record, so there is nothing to look up.</p>
        ) : rep.status === "loading" ? (
          <LoadingBlock label="Reading the vaults" />
        ) : rep.status === "error" ? (
          <ErrorBox error={rep.error} onRetry={rep.retry} />
        ) : rep.data ? (
          <>
            <p className="tnum mt-2 text-sm">
              {rep.data.purchases.length} purchase{rep.data.purchases.length === 1 ? "" : "s"} · {rep.data.claims.length} claim{rep.data.claims.length === 1 ? "" : "s"} opened · {refunds.length} refund
              {refunds.length === 1 ? "" : "s"} ({formatUsdc(refunds.reduce((a, x) => a + x.amount, 0n))} USDC)
              {converted.length > 0 ? ` · ${converted.length} taken in ETH via Uniswap v4 (${formatEth(converted.reduce((a, c) => a + c.amountOut, 0n))} ETH)` : ""}
            </p>
            {rep.data.claims.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {rep.data.claims.map((c) => {
                  const v = knownVault(c.vault);
                  const note = watchdogNoteFor(c.vault, c.epoch);
                  return (
                    <li key={c.txHash}>
                      Claim on {v ? `${v.sellerName}, ${vaultLabel(v.key)}` : "a vault"},{" "}
                      <Link href={epochHref(c.vault, c.epoch)} className="link">
                        epoch {c.epoch}
                      </Link>{" "}
                      · <TxLink hash={c.txHash} />
                      {note ? (
                        <span className="text-muted"> · its verdicts are on the epoch page</span>
                      ) : known?.role === "watchdog" && scriptFiledClaim(c.vault, c.epoch) ? (
                        <span className="text-muted"> · opened by a Bellwether ops script using this wallet, not by the watchdog agent</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {conv.status === "ok" && conv.data.size > 0 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer text-xs font-medium">Uniswap v4 conversions ({conv.data.size})</summary>
                <ul className="mt-2 space-y-2">
                  {[...conv.data.values()].map((c) => {
                    const v = knownVault(c.vault);
                    return (
                      <li key={`${c.txHash}-${c.logIndex}`} className="tnum border-t border-line pt-2 text-xs leading-5 text-muted">
                        <span className="font-medium text-ink">
                          {v ? `${v.sellerName} (${vaultLabel(v.key)})` : "A vault"} ·{" "}
                          <Link href={epochHref(c.vault, c.epoch)} className="link">
                            epoch {c.epoch}
                          </Link>{" "}
                          · sale {c.index + 1}
                        </span>{" "}
                        · <ConversionLine c={c} />
                      </li>
                    );
                  })}
                </ul>
              </details>
            )}
            <p className="mt-3 text-sm">
              <Link href={`/me/?address=${wallet}`} className="link">
                Open this wallet in the buyer lookup
              </Link>
            </p>
          </>
        ) : null}
      </section>
    </div>
  );
}

/** One record row: a plain-language label (hint) above the raw ENS key, which stays visible for judges. */
function Row({ k, hint, children, mono }: { k: string; hint?: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-line py-2 last:border-0 sm:grid-cols-[13rem,1fr] sm:gap-4">
      <dt className="text-xs">
        {hint && <span className="block font-sans text-ink">{hint}</span>}
        <span className="block break-words font-mono text-muted">{k}</span>
      </dt>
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
  // auditBps is fixed when a vault is deployed (0 = never audited, 10000 = every epoch), so a "random audit" in the
  // seller's own wording gets a plain correction underneath. Only for a vault this site knows.
  const auditNote = agentContextAuditNote(t["agent-context"], r.payee ? knownKlerosVault(r.payee)?.auditBps : null, isRetiredVault(r.payee));

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr),24rem]">
      <section aria-labelledby="rec-h" className="min-w-0 rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="rec-h" className="text-sm font-semibold">
            Record
          </h2>
          <p className="text-xs text-muted">
            read <Ago ms={r.readAt} /> via the Universal Resolver · <SourceLink href={ensAppName(r.name)}>ENS app</SourceLink>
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
        {harmReadingText(t) && <p className="mt-3 max-w-prose text-sm">{harmReadingText(t)}</p>}
        <div className="mt-4 lg:hidden">
          <GuardBox r={r} />
        </div>
        <dl className="mt-4">
          <Row k="eth.bellwether.refunded-usdc" hint="Refunded to buyers so far">{t["eth.bellwether.refunded-usdc"] !== null ? `${t["eth.bellwether.refunded-usdc"]} USDC` : show(null)}</Row>
          <Row k="eth.bellwether.sales" hint="Sales covered by ruled epochs">{show(t["eth.bellwether.sales"])}</Row>
          <Row k="eth.bellwether.last-case" hint="Latest Kleros case">{lastCase ? <SourceLink href={lastCase} title={lastCase}>{klerosCaseLabel(lastCase) ?? hostPath(lastCase)}</SourceLink> : show(t["eth.bellwether.last-case"])}</Row>
          <Row k="eth.bellwether.source" hint="Arbitrum transaction this record mirrors" mono>
            {source ? (
              <SourceLink href={source} title={source}>
                {arbiscanTxLabel(source) ?? hostPath(source)}
              </SourceLink>
            ) : (
              show(t["eth.bellwether.source"])
            )}
          </Row>
          <Row k="eth.bellwether.updated" hint="Last updated">
            {(() => {
              const u = t["eth.bellwether.updated"];
              const ms = u && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/.test(u) ? Date.parse(u) : NaN;
              return Number.isFinite(ms) ? <span title={u ?? undefined}>{fmtTime(ms / 1000)}</span> : show(u);
            })()}
          </Row>
          <Row k="eth.bellwether.failsafe-epochs" hint="Epochs refunded in full by a fail-safe instead of a court ruling (counted as harm)">{show(t["eth.bellwether.failsafe-epochs"])}</Row>
          <Row k="addr (coin 2147905262)" hint="Vault buyers pay (address on Arbitrum Sepolia)" mono>
            {r.payee ? <AddrLink address={r.payee}>{r.payee}</AddrLink> : show(null)}
          </Row>
          <Row k="eth.bellwether.vault" hint="Same vault, with its chain ID" mono>
            {show(t["eth.bellwether.vault"])}
          </Row>
          <Row k="agent-endpoint[x402]" hint="Where buyers call the seller" mono>
            <Endpoint value={endpoint} />
          </Row>
          <Row k="payment-preference (ENSIP-31)" hint="What it accepts as payment">
            <Preference r={r} />
          </Row>
          {t["agent-context"] && (
            <Row k="agent-context" hint="The seller's own description for agents">
              {t["agent-context"]}
              {auditNote && <span className="mt-1 block font-sans text-xs text-muted">{auditNote}</span>}
            </Row>
          )}
          <Row k="resolver" hint="Contract that serves this record" mono>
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
            Epochs of this seller&rsquo;s vault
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
                    {e.sales} sale{e.sales === 1 ? "" : "s"} · {epochRowOutcome(e)}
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

/** The ENS record is a mirror of vault state: show whether it agrees with the vault right now (vaultCheckFacts). */
function VaultCheck({ r, vault }: { r: EnsRecord; vault: VaultSummary | null }) {
  if (!vault) return null;
  const { L, D, live, differs } = vaultCheckFacts(r, vault);
  // The smoke vault uses the same seller name but is in no ENS record; say so, so the home totals reconcile.
  const smoke = SITE.vaults.find((v) => v.key === "smoke" && v.sellerName === vault.sellerName && v.address.toLowerCase() !== vault.address.toLowerCase());
  return (
    <p className="mt-4 border-t border-line pt-3 text-sm text-muted">
      The vault (<SourceLink href={arbiscanAddress(vault.address)}>{vault.sellerName}</SourceLink>) says {L}/{D} ={" "}
      <span className="tnum text-ink">{live}</span> right now:{" "}
      {differs.length === 0
        ? "the ENS record matches (rate, interval, epochs and sales)."
        : `the ENS record differs from the vault (${differs.join(", ")}). The keeper syncs it after each ruling; until it does, trust the vault.`}
      {smoke && (
        <>
          {" "}
          This name counts this vault only. The{" "}
          <Link href={epochHref(smoke.address, 0)} className="link">
            smoke test vault
          </Link>
          , a first small rehearsal that also uses the {vault.sellerName} name, is not in this record, so the totals on the home page are a little higher.
        </>
      )}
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
      <p className="mt-1 text-sm text-muted">
        A buyer agent can run a small check before it pays (our guard, <code className="font-mono text-xs">guardedFetch</code> in the code): it reads this
        name and refuses a seller whose court-measured harm rate is above the maximum it is set to. Move the slider, or change the minimum number of cases, to
        try it. This panel runs that check on the live record; the demo&rsquo;s scripted buyers did not run it.
      </p>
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
      </div>
    </section>
  );
}

function NotBellwetherName({ name }: { name: string }) {
  return (
    <div className="max-w-3xl rounded-lg border border-line bg-surface p-4">
      <h2 className="font-serif text-2xl">Not a Bellwether seller name</h2>
      <p className="mt-2 break-words text-sm text-muted">
        {name} is not a direct subname of bellwether.eth, so it has no court-measured harm rate. A buyer agent&rsquo;s guard refuses to pay a name like this.
        Known sellers:{" "}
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
    </div>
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
        Read <Ago ms={r.readAt} /> via the Universal Resolver · <SourceLink href={ensAppName(r.name)}>ENS app</SourceLink>
      </p>
    </div>
  );
}
