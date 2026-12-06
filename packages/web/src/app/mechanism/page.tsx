import type { Metadata } from "next";
import Link from "next/link";
import { harmRate } from "@/lib/stats";
import { PoolCard } from "@/components/Uniswap";
import { BreakEvenCard } from "@/components/Economics";
import { epochHref } from "@/lib/config";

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

/** The real epoch in "Follow the money" (vault A, epoch 1: 4 of 5 not as promised, 80% back) in four panels. The dots
 *  are a picture, not a count; the live numbers are on the epoch page. Drawn with the same tokens as the dot grid. */
function Strip() {
  const cols = 10;
  const rows = 5;
  const dots = (fill: boolean) =>
    Array.from({ length: cols * rows }, (_, i) => {
      const cx = 8 + (i % cols) * 14;
      const cy = 8 + Math.floor(i / cols) * 14;
      return fill ? (
        <circle key={i} cx={cx} cy={cy} r={5} fill="rgb(var(--refund))" />
      ) : (
        <circle key={i} cx={cx} cy={cy} r={4.5} fill="none" stroke="rgb(var(--dot))" strokeWidth={1.6} />
      );
    });
  const squares = [true, true, true, true, false].map((liable, i) => {
    const x = 6 + i * 27;
    return (
      <g key={i}>
        <rect x={x} y={22} width={20} height={20} rx={3} fill="rgb(var(--surface))" stroke={liable ? "rgb(var(--liable))" : "rgb(var(--ink))"} strokeWidth={2} />
        <rect x={x + 5} y={27} width={10} height={10} rx={1} fill={liable ? "rgb(var(--liable))" : "rgb(var(--surface))"} stroke={liable ? "none" : "rgb(var(--ink))"} strokeWidth={liable ? 0 : 1} />
      </g>
    );
  });
  const panel = "rounded-lg border border-line bg-surface p-3";
  return (
    <figure className="mt-6">
      <ol className="grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4">
        <li className={panel}>
          <svg viewBox="0 0 142 72" className="h-auto w-full" aria-hidden>
            {dots(false)}
          </svg>
          <p className="mt-2 text-sm">
            Sales paid into the vault
          </p>
        </li>
        <li className={panel}>
          <svg viewBox="0 0 142 72" className="h-auto w-full" aria-hidden>
            {squares}
          </svg>
          <p className="mt-2 text-sm">
            A random draw (Chainlink VRF) picks 5 sales; Kleros judges them
          </p>
        </li>
        <li className={panel}>
          <p className="tnum flex aspect-[142/72] items-center justify-center font-serif text-3xl">
            <span className="mr-2 text-liable-ink">4</span> of 5
          </p>
          <p className="mt-2 text-sm">
            The harm rate: the share judged not as promised
          </p>
        </li>
        <li className={panel}>
          <svg viewBox="0 0 142 72" className="h-auto w-full" aria-hidden>
            {dots(true)}
          </svg>
          <p className="mt-2 text-sm">
            <span className="text-refund-ink">Every</span> buyer gets 80% back
          </p>
        </li>
      </ol>
      <figcaption className="mt-2 text-sm text-muted">
        The real epoch followed step by step below. The live numbers are on each epoch&rsquo;s page; <Link href="/#cls-h" className="link">see the results</Link>.
      </figcaption>
    </figure>
  );
}

/** One real, settled epoch followed step by step: who paid whom, how much, when. These are recorded numbers for an
 *  epoch that is already released, so they cannot change; the link reads it live. */
const VAULT_A = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";
function FollowTheMoney() {
  return (
    <section id="money" aria-labelledby="money-h" className="mt-8 rounded-lg border border-line bg-surface p-4">
      <h2 id="money-h" className="font-serif text-xl">
        Follow the money: one real epoch
      </h2>
      <p className="mt-1 text-sm text-muted">
        Sage Research API, epoch 1 (vault A), 3 Dec 2026. Test USDC on Arbitrum Sepolia; the buyers and the watchdog are our own test agents.{" "}
        <Link href={epochHref(VAULT_A, 1)} className="link">
          Read it live
        </Link>
        .
      </p>
      <ol className="tnum mt-3 list-decimal space-y-2 pl-5 text-sm">
        <li>
          <strong>Buyers pay the vault, not the seller.</strong> 65 answers at 0.02 USDC each, bought by 60 buyer wallets and our watchdog agent: 1.30 USDC,
          held in the seller&rsquo;s vault.
        </li>
        <li>
          <strong>The epoch closes; the money stays held.</strong> The seller cannot take it yet. If no buyer complains and the audit does not pick the epoch, it is held until the holdback ends; if the epoch goes to court, it is held until the court has ruled and the refunds are paid, which can be sooner.
        </li>
        <li>
          <strong>One buyer complains and pays the court.</strong> The watchdog opened a claim with a 0.00405 ETH bond (five court fees of 0.00081 ETH). The
          bond pays the court; it is not returned in this version.
        </li>
        <li>
          <strong>The court judges 5 random sales.</strong> Chainlink VRF picked 5 of the 65 at random and each became a Kleros case. 4 of 5 were judged not as
          promised: a harm rate of 80%.
        </li>
        <li>
          <strong>Every buyer gets 80% back.</strong> Each of the 65 sales was refunded 0.016 USDC of its 0.02, 1.04 USDC in all, from the held money, to all
          61 wallets, including the 60 that never complained.
        </li>
        <li>
          <strong>The seller gets the rest.</strong> The remaining 0.26 USDC was released to the seller once the refunds were paid.
        </li>
        <li>
          <strong>Optional: take the refund in ETH.</strong> A buyer can have its USDC refund swapped to ETH through Uniswap (
          <a href="#uniswap" className="link">
            below
          </a>
          ); 10 refunds were swapped this way on 4 Dec, with orders signed by our script.
        </li>
      </ol>
      <p className="mt-3 text-xs text-muted">
        At this test scale the court fees (0.00405 ETH, roughly 6 USD; the{" "}
        <a href="#why-k" className="link">
          break-even card
        </a>{" "}
        below shows today&rsquo;s dollar cost) cost more than the 1.04 USDC refunded; see{" "}
        <a href="#limits" className="link">
          Honest limits
        </a>
        .
      </p>
    </section>
  );
}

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
      <Strip />
      <FollowTheMoney />
      <p className="mt-8 text-sm text-muted">
        That is the whole idea. The sections below are the technical detail behind it, for readers who want the exact rules: how sales are drawn and judged,
        what the court costs, how the refund is worked out, how the ENS record and the ETH swap work, and the known limits of this test build. If you read one
        more section, make it{" "}
        <a href="#limits" className="link">
          Honest limits
        </a>
        .
      </p>

      <H id="sampling">Sampling</H>
      <p className="mt-2">
        Sales are paid over x402 into the seller&rsquo;s vault and grouped into epochs (batches of sales), and one ruling refunds every buyer in the epoch at once. When an epoch closes its money is held back. If a buyer opens a claim (posting
        the court fees), or the audit lottery picks the epoch, Chainlink VRF draws <em>k</em> sales plus a few spares after the epoch is closed, so nobody can
        choose which sales are judged. The seller must disclose the signed response for each drawn sale; an undisclosed sale goes to court with no Case file, and the policy tells jurors to rule it not as promised.
      </p>
      <p className="mt-2">
        Each drawn sale becomes a real Kleros case in court 8: &ldquo;did this answer keep the seller&rsquo;s promise?&rdquo; The promise, as the policy the
        jurors read puts it: the passage the answer cites must itself state or directly imply what the answer says. A statement that is true but not in that
        passage is ruled not as promised. Jurors (here, one AI juror account on the Kleros testnet) read the
        question, the answer, and a pinned excerpt of the source the answer cites. In v0 there is a gap: a juror who refuses an undisclosed
        case lets a spare take its place, so a withheld cheat can drop out of the estimate (v1: count an undisclosed sale that gets ruling 0 as not as
        promised).
      </p>

      <H id="why-k">Why judge only a few sales, not every sale</H>
      <p className="mt-2">
        A case in testnet court 8 costs 0.00081 ETH for three juror seats (read live in the card below; in this demo one testnet AI juror held all three, see{" "}
        <a href="#limits" className="link">Honest limits</a>), many times the price of a $0.02 sale. Judging every sale
        would cost more than the sales.
        Judging five, chosen at random, gives an unbiased estimate of the share the court would rule not as promised across all of them: r̂ = cases judged not as promised ÷ cases ruled. That share is
        the <strong>court-measured harm rate</strong>, and each buyer is refunded r̂ × what they paid (multiply first, round down), pushed from the holdback.
      </p>
      <p className="mt-2">
        A buyer&rsquo;s claim pays its own court fees through the claim bond, <span className="whitespace-nowrap">min(k, n) × arbitrationCost</span>; epochs
        picked by the audit lottery are paid by the operator (<a href="#operator" className="link">Honest limits</a>).
      </p>
      <BreakEvenCard />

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
              <th scope="col" className="py-2 pr-4 font-medium">Not as promised, of 5</th>
              <th scope="col" className="py-2 pr-4 font-medium">Harm rate</th>
              <th scope="col" className="py-2 font-medium">Wilson 95%</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.liable} className={`border-b border-line ${r.liable === 4 ? "bg-refund-soft" : ""}`}>
                <td className="py-1.5 pr-4">
                  {r.liable}
                  {r.liable === 4 && <span className="ml-2 text-xs text-muted">the real epoch above</span>}
                </td>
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
        The vault holds each epoch&rsquo;s revenue. If nobody claims and the audit lottery does not pick the epoch, the money is held until the holdback ends
        (the window in which a buyer can still claim) and the random draw that runs the lottery has come back. If the epoch goes to court, it is held until the court has ruled and the refunds are paid out, which can
        be before the holdback would have ended. Only then is the remainder released to the seller. The seller cannot touch the money a refund would come
        from.
      </p>

      <H id="deterrence">Deterrence</H>
      <p className="mt-2">
        Refunds compensate; they deter only if cheating is caught often enough.
      </p>
      <div className="mt-4 rounded-lg border border-line bg-surface p-4">
        <p className="font-serif text-2xl">
          deterred when <span className="whitespace-nowrap">q · P ≥ c</span>
        </p>
        <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="font-serif italic">c</dt>
          <dd className="text-muted">what the seller saves on each sale it cheats on</dd>
          <dt className="font-serif italic">P</dt>
          <dd className="text-muted">the price it loses back on such a sale once its epoch reaches court</dd>
          <dt className="font-serif italic">q</dt>
          <dd className="text-muted">the chance such a sale ends up in a judged epoch</dd>
        </dl>
      </div>
      <p className="mt-4">
        A buyer claim makes <em>q</em> = 1 for that epoch; the audit lottery sets a floor for the rest. The record on ENS adds a second cost: a guarded buyer agent reads
        the harm rate before paying, and a seller can redeploy its vault but not its name.
      </p>

      <H id="ens">ENS: the record that follows the seller</H>
      <p className="mt-2">
        Each seller has an ENS name on Sepolia (sage.bellwether.eth, atlas.bellwether.eth). ENS is a public name system for wallets and contracts: anyone can
        read the records saved under a name. Bellwether copies the seller&rsquo;s court results there: the court-measured harm rate, its Wilson 95% interval,
        how many cases it rests on, and the USDC already refunded. The records are written by a Bellwether writer contract; the seller&rsquo;s own key has no
        rights over them, and moving to a new vault does not reset them. The operator runs that writer and is trusted to copy the vaults faithfully: each
        write names the Arbitrum transaction it copies, and the seller page checks the record against the vaults live. The fast-forward demo is never written
        here.
      </p>
      <p className="mt-2">
        A buyer agent that uses our guard (<code className="font-mono text-sm">guardedFetch</code>) reads the name before it pays and refuses a seller whose
        harm rate is above the maximum it was given. The demo&rsquo;s scripted buyers did not run it; the seller page runs it on the live record.{" "}
        <Link href="/seller/sage.bellwether.eth/" className="link">
          See the live record for sage.bellwether.eth
        </Link>
        .
      </p>

      <H id="uniswap">Refund in your asset (Uniswap v4)</H>
      <p className="mt-2">
        A refund always lands in the buyer&rsquo;s wallet as USDC first: the vault never calls Uniswap, so no pool problem can lose, block or delay it. A buyer
        that wants ETH instead (the asset its gas and its next claim bond are paid in) signs one gasless message. A relayer submits it, and a small contract
        with no owner, <code className="font-mono text-sm">BellwetherRefundConverter</code>, pulls exactly that sale&rsquo;s refund (recomputed from the
        vault&rsquo;s own state), swaps it through our hookless Uniswap v4 USDC/WETH9 pool by driving the PoolManager directly, and pays the buyer ETH. The
        signed order fixes the sale, the asset and a minimum output, so the relayer cannot change any of it. If the swap fails for any reason, the USDC goes
        back to the buyer in the same transaction.
      </p>
      <p className="mt-2">
        Nobody arbitrages a testnet pool, so its price does not follow the market. We created it at the Chainlink ETH/USD price and seeded it with WETH
        only; since then it moves only when someone trades in it, while Chainlink tracks ETH. Every conversion is shown against Chainlink at its own block
        on the epoch page, and converted refunds carry a small diamond there.
      </p>
      <PoolCard />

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
          <strong>Demo buyers.</strong> Every buyer wallet in these numbers is a test wallet we funded and ran from our own scripts, and the watchdog agent
          that opened the claims on Sage Research API epochs 1 and 3 is ours too. &ldquo;Never complained&rdquo; means the wallet opened no claim, not that an outside user was
          satisfied.
        </li>
        <li>
          <strong>Scaled down.</strong> The demo epochs cost more in court fees than they refund. At these fees an epoch needs thousands of sales to pay for its
          own audit.
        </li>
        <li>
          <strong>Converted after, not paid in.</strong> Taking a refund in ETH is a second, opt-in step after the vault paid it in USDC;{" "}
          <code className="font-mono text-sm">distribute</code> itself never swaps. At demo scale the gas a conversion costs the relayer is a large share of the
          ETH it delivers (about 70% for one order on its own, about 36% each when nine orders shared one transaction), and the converting wallets&rsquo; orders
          were signed by a script.
        </li>
        <li>
          <strong>Testnet.</strong> Everything here runs on Arbitrum Sepolia, the Kleros v2 testnet court and Sepolia ENS, with test USDC.
        </li>
        <li id="operator" className="scroll-mt-4">
          <strong>Operator money and keys.</strong> Most steps after a sale (closing an epoch on schedule, the random draw, filing the cases, paying refunds,
          releasing the rest) can be triggered by anyone, but the random draw is paid from the operator&rsquo;s Chainlink VRF account, and court fees for
          audited epochs (and for replacing a case the court refused) come from a fee pool the operator tops up; there is no audit levy in v0. If that money
          stops, nothing stays locked: anyone can refund every buyer in full 7 days after the holdback ends if no draw has arrived, or 30 days after the draw
          if the court cases are not finished. The seller&rsquo;s own steps (publishing a fingerprint of its answers, handing over each judged answer, closing
          an epoch early) need the seller&rsquo;s key, and in this demo the operator&rsquo;s keeper (the program that runs each step automatically) holds that key.
        </li>
        <li id="one-juror" className="scroll-mt-4">
          <strong>One testnet juror.</strong> Every vote in cases 226 to 244 (our runs on 3 and 5 Dec, UTC) was cast by a single AI juror account on the Kleros v2 testnet (
          <a className="link font-mono" href="https://sepolia.arbiscan.io/address/0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6" target="_blank" rel="noopener noreferrer">
            0x2453…d8C6<span className="sr-only"> (opens in a new tab)</span>
          </a>
          ), holding all three seats. It is a generic bot that rules on every court-8 testnet case, run by a Kleros contributor, not by the Bellwether team; we
          coordinated with its operator only on testnet funds and on keeping it online during our runs. Disclosure: Bellwether&rsquo;s lead, Wei Wei, works at Kleros as its Event Manager. Our planted labels (our answer key: which answers the
          demo seller gave, on purpose, that the source it cites does not back up) were never in the case files it ruled on, though for cases 227 to 234 they were in our public repo by
          mistake 20 to 32 minutes before it voted (security review item N2-M5). So a ruling that matches a planted
          label shows the pipeline ran end to end, not how accurate a court is. A mainnet Kleros court for agent commerce would draw its
          jurors from those who stake PNK in it; nothing here ran on mainnet.
        </li>
      </ul>

      <h3 className="mt-6 font-serif text-xl">Kleros: known limits</h3>
      <ul className="mt-2 list-disc space-y-2 pl-5">
        <li>
          <strong>The court timeout can override a late ruling.</strong> If an epoch&rsquo;s sample is not finalized 30 days after it was drawn (
          <code className="font-mono text-sm">COURT_TIMEOUT</code>, a fixed constant), anyone can call <code className="font-mono text-sm">expire()</code>, which
          counts the whole epoch as not as promised and refunds every buyer in full. A ruling that arrives later, for example after funded appeals, changes nothing. This fails
          safe for buyers, but it can override a Kleros ruling that is still moving. v1: derive the timeout from the court&rsquo;s periods, and never expire an
          epoch while one of its cases is still in appeal.
        </li>
        <li>
          <strong>Ruling 0 has more than one cause.</strong> Kleros returns 0 (&ldquo;refused to arbitrate&rdquo;) when jurors refuse, but also for a tie and
          when no vote is revealed. The vault treats every 0 the same way: the case is replaced by a spare sale; with no spare left it is dropped from the
          estimate; only if every case ends at 0 does the whole epoch count as not as promised (every buyer refunded in full).
        </li>
        <li>
          <strong>The Case file is written by the operator.</strong> Each case&rsquo;s facts reach the jurors in one Case file that the Bellwether operator
          submits, built from the seller-signed response. The EvidenceModule is permissionless, so anyone can post a look-alike; the policy tells jurors to use
          the item whose response hash matches the case page, but a look-alike can copy that hash, so the policy alone cannot tell them apart. This site
          shows only the operator&rsquo;s. v1: render the case from the disclosed response
          file through a Kleros SDK data mapping, so no operator text sits between the seller&rsquo;s answer and the jurors.
        </li>
        <li>
          <strong>Appeals.</strong> Anyone can fund an appeal during a case&rsquo;s appeal period (45 minutes in testnet court 8; funding for the losing ruling must arrive in the first half). The vault
          acts only on the final ruling that KlerosCore executes through <code className="font-mono text-sm">rule()</code>, so an appealed case simply
          finishes later, within the 30-day timeout above. No case in this demo was appealed.
        </li>
      </ul>
      <p className="mt-4 text-sm text-muted">
        The fast-forward vault (its judge is a stand-in contract, ruled by a Claude bot we run) is not Kleros. It is shown on its own, labelled, and never counted in any number above or on ENS.
      </p>

      <H id="mainnet">Path to mainnet (v1 proposals, not built)</H>
      <p className="mt-2">
        None of this is in the deployed contracts. Each is a change we would make before real money: <strong>loser pays</strong>, so when the court finds r̂ &gt; 0
        the claimant&rsquo;s bond is reimbursed from the epoch&rsquo;s holdback before refunds, and a claim that finds nothing costs the claimant; a{" "}
        <strong>per-sale levy</strong>, a small share of each sale set aside to fund audits, converted to ETH for court fees through Uniswap v4 as refunds are, with fees accounted per epoch so one epoch&rsquo;s audit is paid by its own sales; and <strong>k scaled to value</strong>, more cases
        for an epoch with more money at stake, so the interval narrows where it matters and the court stays a small share of revenue.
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
        <li>Uniswap v4 (v4-core 1.0.2 types; PoolManager, PositionManager, Permit2, Quoter and StateView on Arbitrum Sepolia); Chainlink ETH/USD data feed.</li>
        <li>OpenZeppelin Contracts 5.4 and merkle-tree; viem; Next.js; Tailwind CSS.</li>
        <li>
          Question pool: verbatim excerpts of <Ext href="https://github.com/ethereum/ERCs">ethereum/ERCs</Ext> and{" "}
          <Ext href="https://github.com/ethereum/EIPs">ethereum/EIPs</Ext> (CC0-1.0).
        </li>
      </ul>
      <p className="mt-4 text-sm text-muted">
        What this site reads live, each time a page loads: on Arbitrum Sepolia, the vaults, KlerosCore, DisputeKitClassic, EvidenceModule,
        BellwetherRefundConverter, the Uniswap v4 StateView and the Chainlink ETH/USD feed; on Sepolia, the ENS records.
      </p>
      <p className="mt-6">
        <Link href="/#cls-h" className="link">
          See the results
        </Link>
      </p>
    </article>
  );
}
