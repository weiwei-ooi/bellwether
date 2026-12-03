import type { Metadata } from "next";
import Link from "next/link";
import { harmRate } from "@/lib/stats";

export const metadata: Metadata = { title: "How it works" };

function H({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="mt-12 font-serif text-2xl">
      {children}
    </h2>
  );
}

const Ext = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="link">
    {children}
  </a>
);

export default function Page() {
  const rows = [0, 1, 2, 3, 4, 5].map((x) => harmRate(x, 5));
  return (
    <article className="max-w-3xl leading-relaxed">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">How it works</p>
      <h1 className="mt-2 font-serif text-3xl leading-tight sm:text-4xl">A court for a sample, a refund for everyone</h1>
      <p className="mt-4 text-lg">
        An agent that sells answers per call can cheat a few cents at a time, and no buyer will ever take a two-cent dispute to court. Bellwether makes the
        court case worth having: it judges a random handful of sales and applies the result to all of them.
      </p>

      <H id="sampling">Sampling</H>
      <p className="mt-2">
        Sales are paid over x402 into the seller&rsquo;s vault and grouped into epochs. When an epoch closes its money is held back. If a buyer opens a claim (posting
        the court fees), or the audit lottery picks the epoch, Chainlink VRF draws <em>k</em> sales plus a few spares after the epoch is closed, so nobody can
        choose which sales are judged. The seller must disclose the signed response for each drawn sale; an undisclosed sale counts against it.
      </p>
      <p className="mt-2">
        Each drawn sale becomes a real Kleros case in court 8: &ldquo;did this answer keep the seller&rsquo;s promise?&rdquo; Jurors read the question, the answer, and a
        pinned excerpt of the source the answer cites. A refused case is replaced by a spare, so a seller cannot dodge by making bad answers hard to judge.
      </p>

      <H id="why-k">Why k disputes, not 150</H>
      <p className="mt-2">
        A dispute in court 8 costs about 0.00081 ETH (three jurors), roughly 120 times the price of a $0.02 sale. Judging every sale would cost more than the sales.
        Judging five, chosen at random, gives an unbiased estimate of the share the court would find bad across all of them: r̂ = liable / decided. That share is
        the <strong>court-measured harm rate</strong>, and each buyer is refunded r̂ × what they paid (multiply first, round down), pushed from the holdback.
      </p>

      <H id="interval">The interval</H>
      <p className="mt-2">
        Five cases say little on their own, so every rate is shown with its Wilson 95% interval. Bounds are rounded outward to hundredths, as the ENS record
        stores them.
      </p>
      <div className="relative mt-4 overflow-x-auto">
        <table className="tnum w-full min-w-[20rem] text-left text-sm">
          <caption className="sr-only">Harm rate and Wilson 95% interval for k = 5</caption>
          <thead className="border-b border-line text-xs uppercase tracking-[0.08em] text-muted">
            <tr>
              <th scope="col" className="py-2 pr-4 font-medium">Liable of 5</th>
              <th scope="col" className="py-2 pr-4 font-medium">r̂</th>
              <th scope="col" className="py-2 font-medium">Wilson 95%</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.liable} className="border-b border-line">
                <td className="py-1.5 pr-4">{r.liable}</td>
                <td className="py-1.5 pr-4">{r.rateText}</td>
                <td className="py-1.5">{r.ciText.replace("-", " – ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-sm text-muted">0 of 5 does not mean clean: the upper bound is still 0.44. The record says so instead of writing &ldquo;verified&rdquo;.</p>

      <H id="holdback">Holdback</H>
      <p className="mt-2">
        The vault holds each epoch&rsquo;s revenue until the holdback ends and, if the epoch went to court, until the court has ruled and the refunds are paid. Only
        then is the remainder released to the seller. The seller cannot touch the money a refund would come from. Anyone can trigger each step; none needs the
        operator.
      </p>

      <H id="deterrence">Deterrence</H>
      <p className="mt-2">
        Refunds compensate; they deter only if cheating is caught often enough. A seller who saves <em>c</em> per bad sale and loses the price <em>P</em> when its
        epoch reaches court is deterred when <strong>q · P ≥ c</strong>, where <em>q</em> is the chance a bad sale ends up in a judged epoch. A buyer claim makes{" "}
        <em>q</em> = 1 for that epoch; the audit lottery sets a floor for the rest. The record on ENS adds a second cost: buyer agents read the harm rate before
        paying, and a seller can redeploy its vault but not its name.
      </p>

      <H id="limits">Honest limits</H>
      <ul className="mt-2 list-disc space-y-2 pl-5">
        <li>
          <strong>Small k.</strong> Five cases give a wide interval (2 of 5 is 0.11 to 0.77). The estimate is unbiased, not precise; low-rate cheating is often
          missed (at a 10% cheat rate, five cases find nothing 59% of the time).
        </li>
        <li>
          <strong>Court-measured, not truth.</strong> r̂ estimates what jurors decide, including their mistakes.
        </li>
        <li>
          <strong>Wash buying.</strong> A seller can buy from its own wallets to dilute or recapture refunds. Refunds are capped at what each buyer paid and only
          cover sales in the epoch; weighting by verified buyers is future work.
        </li>
        <li>
          <strong>Scaled down.</strong> The demo classes cost more in court fees than they refund. At these fees an epoch needs thousands of sales to pay for its
          own audit.
        </li>
        <li>
          <strong>Testnet.</strong> Everything here runs on Arbitrum Sepolia, the Kleros v2 testnet court and Sepolia ENS, with test USDC.
        </li>
      </ul>
      <p className="mt-4 text-sm text-muted">
        The fast-forward demo (a mock arbitrator with an AI juror, used to rehearse) is not Kleros and is not shown on this site.
      </p>

      <H id="credits">Credits</H>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
        <li>
          <Ext href="https://kleros.io">Kleros</Ext> v2 testnet court 8; dispute template and SDK code from{" "}
          <Ext href="https://github.com/kleros/kleros-v2">kleros/kleros-v2</Ext>, interfaces and template shape from{" "}
          <Ext href="https://github.com/kleros/kleros-x402">kleros/kleros-x402</Ext>, IPFS upload from{" "}
          <Ext href="https://github.com/kleros/kleros-disputant-cli">kleros/kleros-disputant-cli</Ext> (MIT).
        </li>
        <li>Chainlink VRF v2.5 (client library from @chainlink/contracts 1.5.0, MIT files).</li>
        <li>Circle USDC (EIP-3009) and the x402 payment protocol.</li>
        <li>ENSv2 on Sepolia via @ensdomains/ensjs; records follow ENSIP-5, ENSIP-11, ENSIP-26 and ENSIP-31.</li>
        <li>OpenZeppelin Contracts 5.4 and merkle-tree; viem; Next.js; Tailwind CSS.</li>
        <li>
          Question pool: verbatim excerpts of <Ext href="https://github.com/ethereum/ERCs">ethereum/ERCs</Ext> and{" "}
          <Ext href="https://github.com/ethereum/EIPs">ethereum/EIPs</Ext> (CC0-1.0).
        </li>
      </ul>
      <p className="mt-6">
        <Link href="/" className="link">
          See the classes
        </Link>
      </p>
    </article>
  );
}
