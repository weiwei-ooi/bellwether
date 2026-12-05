"use client";
// "Why the watchdog complained": the watchdog agent's verdict on each of its own purchases (its published note,
// copied at build time), next to what the chain says about the same sales (sale number, whether the court's sample
// drew it, and the ruling). The verdicts are the agent's text; every number beside them is read live.
import Link from "next/link";
import type { KlerosStatus, SaleRow } from "@/lib/chain";
import type { SampledSale } from "@/lib/sample";
import { WATCHDOG_NOTES_URL, sellerHref, type WatchdogNote } from "@/lib/config";
import { formatEth } from "@/lib/uniswap";
import { shortCitation, unusedSpareRows, watchdogKeyAgrees, watchdogStrip } from "@/lib/watchdog";
import { RulingBadge } from "./RulingBadge";
import { Badge, CaseLink, TxLink } from "./ui";

export function WatchdogStrip({
  note,
  name,
  claimant,
  sales,
  sample,
  kleros,
  ruled,
}: {
  note: WatchdogNote;
  name: string | null;
  claimant: string | null;
  sales: SaleRow[];
  sample: SampledSale[];
  kleros: Map<string, KlerosStatus>;
  ruled: boolean;
}) {
  const st = watchdogStrip(note, claimant, sales, sample);
  if (!st) return null;
  const n = st.rows.length;
  const sampled = st.rows.filter((r) => r.slot);
  // Purchases the sample drew only as a backup (spare) that was not sent to court: say so, not "not in the sample".
  const spares = unusedSpareRows(st.rows, sample);
  // Our answer key checked against its verdicts (src/lib/watchdog.ts WATCHDOG_KEY_CHECK), shown only once the epoch is ruled.
  const keyAgrees = ruled && watchdogKeyAgrees(note);
  const passed = st.rows.filter((r) => r.purchase.verdict !== "unsupported");
  const passedSales = passed.filter((r) => r.saleIndex !== null).map((r) => r.saleIndex! + 1);
  return (
    <section aria-labelledby="wd-h" className="mt-10">
      <h2 id="wd-h" className="font-serif text-2xl">
        Why the watchdog complained
      </h2>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        This epoch went to court because the watchdog agent
        {name ? (
          <>
            {" "}
            (
            <Link href={sellerHref(name)} className="link">
              {name}
            </Link>
            )
          </>
        ) : null}{" "}
        opened a claim. It had bought {n} answers like any other buyer and read the section each answer cites from its own copy of the source. Its verdicts
        come from its published note, not from the chain; the sale numbers, the sample and the rulings beside them are read live.
      </p>
      <p className="tnum mt-3 max-w-3xl font-serif text-xl leading-snug">
        The watchdog flagged {st.flagged} of its {n} purchases as not supported by the source they cite
        {ruled && st.courtDecided > 0 ? `; the court ruled ${st.courtLiable} of ${st.courtDecided} sampled sales not as promised.` : "."}
      </p>
      {sampled.length > 0 && (
        <p className="tnum mt-1 max-w-3xl text-sm">
          {sampled.length === 1 ? "One of its purchases was" : `${sampled.length} of its purchases were`} picked for a court case:{" "}
          {sampled.map((r, i) => (
            <span key={r.purchase.nonce}>
              {i > 0 && "; "}
              sale {r.saleIndex! + 1} (case {r.slot!.disputeId ?? "not filed"}, the watchdog said {r.purchase.verdict === "unsupported" ? "not supported" : "supported"}
              {r.slot!.ruling === 1 ? ", ruled not as promised" : r.slot!.ruling === 2 ? ", ruled as promised" : ""})
            </span>
          ))}
          .
          {spares.length > 0
            ? ` ${spares.length === 1 ? "Sale" : "Sales"} ${spares.map((r) => r.saleIndex! + 1).join(", ")} ${spares.length === 1 ? "was" : "were"} also drawn, as a backup (spare) that was not used.`
            : ""}{" "}
          The other sampled sales were bought by other buyers.
        </p>
      )}
      {keyAgrees && (
        <p className="tnum mt-1 max-w-3xl text-sm">
          Were its verdicts right? Our answer key agrees with all {n}: the {st.flagged} answers it flagged are exactly the {st.flagged} we had set to cheat among
          its purchases
          {passed.length > 0
            ? `, and the ${passed.length === 1 ? "one" : passed.length} it called supported${passedSales.length ? ` (sale ${passedSales.join(", ")})` : ""} ${passed.length === 1 ? "was" : "were"} honest`
            : ""}
          . The answer key comes from our seller&rsquo;s own log, which is not published. A planted label is shown only for sales that went to court, so
          {sampled.length > 0
            ? ` only ${sampled.length === 1 ? `sale ${sampled[0].saleIndex! + 1}'s label appears` : `the labels of sales ${sampled.map((r) => r.saleIndex! + 1).join(", ")} appear`} on this page, in the sample table further down.`
            : " none of these labels appears on this page."}
        </p>
      )}

      <ul className="mt-4 divide-y divide-line rounded-lg border border-line bg-surface">
        {st.rows.map((r) => {
          const p = r.purchase;
          return (
            <li key={p.nonce} className="grid gap-2 px-3 py-3 text-sm sm:grid-cols-[5.5rem,minmax(0,1fr),8.5rem,15rem] sm:items-start sm:gap-4">
              <p className="tnum font-medium">{r.saleIndex !== null ? `Sale ${r.saleIndex + 1}` : "Sale not found"}</p>
              <div className="min-w-0">
                <p>{p.question ?? p.questionId}</p>
                <p className="mt-0.5 text-xs text-muted">Answer cites {shortCitation(p.citationTitle) ?? "a source"}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Watchdog</p>
                <Badge tone={p.verdict === "unsupported" ? "liable" : "neutral"}>{p.verdict === "unsupported" ? "Not supported" : "Supported"}</Badge>
              </div>
              <div>
                <p className="text-xs text-muted">Court</p>
                {r.slot ? (
                  <span className="flex flex-wrap items-center gap-2">
                    {r.slot.disputeId ? <CaseLink id={r.slot.disputeId}>Case #{r.slot.disputeId}</CaseLink> : null}
                    <RulingBadge s={r.slot} kleros={r.slot.disputeId ? kleros.get(r.slot.disputeId) : undefined} />
                  </span>
                ) : spares.includes(r) ? (
                  <span className="text-muted">drawn as a spare, not used</span>
                ) : (
                  <span className="text-muted">not in the sample</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <figure className="mt-4 max-w-3xl rounded-lg border border-line bg-sunken p-4">
        <blockquote className="text-sm leading-relaxed">{note.note}</blockquote>
        <figcaption className="mt-2 text-xs leading-5 text-muted">
          The watchdog&rsquo;s note in its own words ({note.model}; r1 to r{n} are its purchases in the order above).
          {note.claimTx ? (
            <>
              {" "}
              Claim <TxLink hash={note.claimTx} />
              {note.bondWei ? `, bond ${formatEth(BigInt(note.bondWei))} ETH` : ""}.
            </>
          ) : null}{" "}
          <a className="link" href={WATCHDOG_NOTES_URL} target="_blank" rel="noopener noreferrer">
            All the watchdog&rsquo;s notes (data file)<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </figcaption>
      </figure>
    </section>
  );
}
