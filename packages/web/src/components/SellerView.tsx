"use client";
// A seller's live ENS record (Sepolia ENSv2), the epochs of the vault its address record points at, and what a
// buyer agent's guard decides at a chosen max harm rate.
import Link from "next/link";
import { useId, useState } from "react";
import { describePreference, isAgentRecord, readSeller, sellerLabel, type EnsRecord } from "@/lib/ens";
import { buyerReport, isRuled, statusText, vaultCheckFacts, vaultInfo, vaultSummary, type VaultSummary } from "@/lib/chain";
import { guardDecision } from "@/lib/guard";
import { lapsedEpoch } from "@/lib/epochText";
import { formatUsdc } from "@/lib/stats";
import { conversionsForBuyer, formatEth } from "@/lib/uniswap";
import { AGENTS, SITE, arbiscanAddress, ensAppName, epochHref, knownKlerosVault, sellerHref, vaultLabel, knownVault, watchdogNoteFor } from "@/lib/config";
import { arbiscanTxLabel, hostPath, isLocalUrl, klerosCaseLabel, safeSourceUrl } from "@/lib/safe";
import { AddrLink, Badge, ErrorBox, Eyebrow, LoadingBlock, SourceLink, TxLink, ago, useAsync } from "./ui";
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
export function epochRowOutcome(e: Parameters<typeof lapsedEpoch>[0] & { liable: number }): string {
  if (lapsedEpoch(e)) return "lapsed (not a harm datapoint)";
  if (isRuled(e.status) && e.decided > 0) return `${e.liable} of ${e.decided} judged not as promised`;
  return statusText(e.status);
}

export function SellerView({ name }: { name: string }) {
  const valid = sellerLabel(name) !== null;
  const rec = useAsync(() => (valid ? readSeller(name) : Promise.reject(new Error(`${name} is not a direct subname of bellwether.eth`))), [name], "ens:");
  // The seller's name as its vault states it, only for a trusted record pointing at a known Bellwether vault.
  const payee = rec.status === "ok" && rec.data.trusted && rec.data.payee && knownKlerosVault(rec.data.payee) ? rec.data.payee : null;
  const vinfo = useAsync(() => (payee ? vaultInfo(payee) : Promise.resolve(null)), [payee ?? ""]);
  const known = AGENTS.find((a) => a.name === name);
  const agent = showAsAgent(rec.status, rec.status === "ok" && isAgentRecord(rec.data), !!known);
  return (
    <div>
      <nav aria-label="Sellers and agents" className="flex flex-wrap gap-2 text-sm">
        {[...SITE.sellers, ...AGENTS.map((a) => a.name)].map((s) => (
          <Link key={s} href={sellerHref(s)} aria-current={s === name ? "page" : undefined} className={`rounded border px-2.5 py-1 ${s === name ? "border-ink" : "border-line text-muted hover:text-ink"}`}>
            {s}
          </Link>
        ))}
      </nav>
      <header className="mt-6 max-w-3xl">
        <Eyebrow>{agent ? "Agent" : "Seller"} · live ENS record on Sepolia</Eyebrow>
        <h1 className="mt-2 break-words font-serif text-3xl sm:text-4xl">{name}</h1>
        {vinfo.status === "ok" && vinfo.data && <p className="font-serif text-xl text-muted">{vinfo.data.sellerName}</p>}
        {agent ? (
          <p className="mt-2 text-muted">
            {known?.role === "watchdog"
              ? "A buyer agent, not a seller. The watchdog buys answers like any other buyer, checks each one against the source it cites, and opens a claim when it finds answers that do not keep the seller's promise. No vault stands behind this name, so it has no harm rate."
              : "This name has no Bellwether seller record and its address is not a Bellwether vault, so it has no harm rate. Below is what its ENS record says."}
          </p>
        ) : (
          <p className="mt-2 text-muted">The court measures, ENS remembers. A seller can redeploy its vault but not its name: the harm rate the court measured, with its interval and the money already refunded, lives here, where a guarded buyer agent can read it before it pays.</p>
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
        <dl className="mt-3">
          <Row k="role">{known?.role === "watchdog" ? "Buyer agent (watchdog): audits the answers it buys, opens claims" : <span className="text-muted">not a seller (no vault)</span>}</Row>
          <Row k="description">{t["description"] ?? <span className="text-muted">not set</span>}</Row>
          <Row k="addr (coin 2147905262)" hint="Wallet address on Arbitrum Sepolia" mono>
            {wallet ? <AddrLink address={wallet}>{wallet}</AddrLink> : <span className="text-muted">not set</span>}{" "}
            {matchesNotes && <span className="font-sans text-muted">(the wallet that signed the watchdog&rsquo;s published notes)</span>}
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
          The vault always pays a refund in USDC. Bellwether&rsquo;s refund signer, a script in the repo (packages/uniswap), then reads this preference, only if the
          name&rsquo;s address record is the wallet, to choose the asset the refund is converted to through the Uniswap v4 converter.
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
          <Row k="eth.bellwether.updated" hint="Last updated">{show(t["eth.bellwether.updated"])}</Row>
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
  return (
    <p className="mt-4 border-t border-line pt-3 text-sm text-muted">
      The vault (<SourceLink href={arbiscanAddress(vault.address)}>{vault.sellerName}</SourceLink>) says {L}/{D} ={" "}
      <span className="tnum text-ink">{live}</span> right now:{" "}
      {differs.length === 0
        ? "the ENS record matches (rate, interval, epochs and sales)."
        : `the ENS record differs from the vault (${differs.join(", ")}). The keeper syncs it after each ruling; until it does, trust the vault.`}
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
      <p className="mt-1 text-sm text-muted">The guard (packages/ens guardedFetch) reads this name before it pays and refuses above its max harm rate. This panel runs the guard on the live record; the demo&rsquo;s scripted buyers did not run it.</p>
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
        Read {ago(r.readAt)} via the Universal Resolver · <SourceLink href={ensAppName(r.name)}>ENS app</SourceLink>
      </p>
    </div>
  );
}
