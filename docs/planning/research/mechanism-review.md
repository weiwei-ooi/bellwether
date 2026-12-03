# Mechanism and economics review (skeptical-judge pass)

Prep note, 2 Dec 2026. No code. **V** = verified (on-chain, official code or primary source), **U** = unverified or an assumption. Maths was run in Python. The USD figures assume ETH = $3,000 (**U**; scale them linearly).

## 1. Harm-rate estimator
- r̂ = liable / decided. With k distinct sales drawn by VRF after the epoch closes, the liable count is hypergeometric, so r̂ is **unbiased** for the epoch's *court-liable* share. With N=150 and k=5 the finite-population factor is 0.986, so it can be ignored. SE at r=0.3 is ±0.20. **V** (maths)
- It estimates what the *court* says, not the truth. With juror false-positive rate α and miss rate β, E[r̂] = r(1−β) + (1−r)α. Say "court-measured harm rate". **V** (maths)
- **Gotcha: excluding refusals biases the result.** If the seller makes its bad answers hard to judge, refusals land on bad sales and r̂ drops. Fix: draw k+2 indices and file a spare when a case is refused. If the spares run out, refunds use the lower bound. **U** (design)
- Hidden-sample risk: low-rate cheating is rarely caught. P(≥1 liable) = 1−(1−r)^5 is **0.83 at r=30%, 0.41 at 10%, 0.23 at 5%**. **V** (maths)
- Sage's ~30% cheat rate gives P(2/5 liable) = 0.31 and P(0/5) = **0.17**. One take in six of the live class shows "0%". Use the fast-forward/Ruler class as the backup.

## 2. Wilson 95% interval, k=5 (z=1.96)
| liable/5 | r̂ | Wilson 95% | Clopper-Pearson | 1-sided 95% LB |
|---|---|---|---|---|
| 0 | 0% | 0–43.4% | 0–52.2% | 0% |
| 1 | 20% | 3.6–62.5% | 0.5–71.6% | 4.6% |
| **2** | **40%** | **11.8–76.9%** | 5.3–85.3% | **14.3%** |
| 3 | 60% | 23.1–88.2% | 14.7–94.7% | 27.3% |
| 4 | 80% | 37.6–96.4% | 28.4–99.5% | 43.5% |
| 5 | 100% | 56.6–100% | 47.8–100% | 64.9% |

At the same 40%: k=10 gives 16.8–68.7%, k=20 gives 21.9–61.3%, k=50 gives 27.6–53.8% and k=100 gives 30.9–49.8%. **0/5 does not mean the seller is clean** (the upper bound is still 43%), so never write "verified clean" to ENS after one audit. **V** (maths)

On-chain implementation: refunds need a deterministic bound. Store a **precomputed table in bps for n=1..10** (65 entries), which is auditable and avoids floats. The alternative is OZ `Math.sqrt` plus `Math.mulDiv` in 1e18 fixed point. Use the UI only for display. **U** (design)

## 3. Conservative mode, and which bound drives what
- **Refunds use r̂, by default.** It is unbiased, so expected refunds equal expected harm. For each buyer use `mulDiv(amount, liable, decided)`. $0.02 is 20000 units, and ×2/5 = 8000 exactly. **V** (maths)
- **Conservative mode (opt-in): refund the one-sided 95% lower bound** (14.3% for 2/5). It over-refunds an honest seller only 5% of the time, but it under-compensates buyers and weakens deterrence. Sell it as "seller-friendly, for low-stakes markets".
- **Risk controls use the Wilson upper bound U** of the lifetime (L liable, n decided). This makes the system cautious in both directions: buyers are never over-charged, and sellers are never under-watched.

## 4. Risk-based audit rate and holdback (formulas + demo params)
- `p = clamp(p_max · U(L,n), p_min, p_max)`, with p_min=0.05 and p_max=0.5.
- `holdback = H_min + (H_max − H_min) · U`. Demo: 10 min to 120 min. Prod: 1 to 14 days.

| record | U | p | demo hold | prod hold |
|---|---|---|---|---|
| new name (0/0) | 1.00 | 0.50 | 120 min | 14 d |
| class A (2/5) | 0.77 | 0.38 | 95 min | 11 d |
| 2/20 | 0.30 | 0.15 | 43 min | 4.9 d |
| 0/15 clean | 0.20 | 0.10 | 32 min | 3.7 d |
| 0/50 clean | 0.07 | 0.05 | 18 min | 1.9 d |

A new name starts at the maximum p and holdback, so **redeploying under a fresh name doesn't help** (this is the answer to whitewashing). **V** (maths), **U** (params)

**Deterrence (the judge's best attack).** Refunds are only compensatory. A cheater saves c per bad sale and loses P (the price) only if the epoch reaches court, so cheating pays whenever q·P < c. Suppose c ≈ $0.01 on a $0.02 sale (**U**). Then q must be **≥ 0.5**, and a 10% audit rate does **not** deter.

Fix: a **look-back lien**. A liable finding freezes and samples *every epoch still in holdback*. The chance a bad sale reaches court before release becomes q = 1−(1−p·d)^H for H held epochs, where d is the detection probability above. The condition is q ≥ c/P. At p=0.1 and d=0.83 this needs **H ≥ 8 epochs**, which matches the 7-day prod holdback with daily epochs. At r=5% (d=0.23) it needs H ≥ 31. Claims from watchdog agents add to q. Put this formula on the mechanism page. **V** (maths)

## 5. Audit levy sizing at $0.02
- Cost per dispute: court 8 testnet `arbitrationCost(8, 3 jurors)` = **0.00081 ETH**, re-read on-chain today (KlerosCore `0xE844…3479`, version 0.10.0). This equals mainnet court 34 "Agentic Commerce Court" `feeForJuror` 0.00027 ETH × 3 in `config/courts.v2.mainnet.json`. **V**. That is C ≈ **$2.43** per dispute, 121× the sale price. Arbitrum gas (0.02 gwei) and VRF (~1e-5 ETH) are rounding errors. **V**
- Levy per sale is `λ = p·k·C·(1−π_liable)/S`. Loser pays, so liable epochs refund court costs from holdback or bond.

| p | k | S sales/epoch | λ/sale | % of $0.02 |
|---|---|---|---|---|
| 0.10 | 5 | 150 (demo) | $0.0081 | 40% |
| 0.05 | 5 | 150 | $0.0041 | 20% |
| 0.10 | 5 | 2,000 | $0.0006 | 3.0% |
| 0.05 | 5 | 2,000 | $0.0003 | 1.5% |

- **The 150-sale demo is not self-funding, and class A costs more than it returns.** Its 5 disputes cost $12.15 to refund $1.20 (40% of $3). The `openClaim` bond k·C = $12 is irrational for a $3 class. **Say "scaled down" before a judge does**, and close epochs by revenue: `epochRevenue ≥ k·C/τ`. At τ=10% that is ≥ $121.50, or ≥6,075 sales at $0.02. Compare that with a per-sale court at $2.43/sale; sampling brings it to $0.002/sale.
- **Gotcha: Kleros won't take USDC.** `currencyRates(USDC)` = (false,0,0), and `arbitrationCost(extra, USDC)` reverts with a divide-by-zero. **V**. The levy accrues in USDC but disputes need ETH. Either the keeper pre-funds ETH, or the vault swaps the levy into ETH through the Uniswap pool. The swap is a natural fit for the Uniswap prize.
- Seller bond ≥ k·C × (1 + appeal headroom), about 0.005 ETH. This covers the claimant refund when holdback is thin.

## 6. When holdback < what's owed
r̂·revenue ≤ revenue, so a shortfall only comes from court costs, the look-back, late claims (after `holdbackEnd`), swap slippage, or a dust bond.

The waterfall, fixed once when the case is ruled and never decided batch by batch:
1. Reimburse court costs (the claim bond or levy pool).
2. Buyer refunds **pro rata**: `ratio = min(1, available / owed)`, stored before the first `distribute`, so early batches can't drain the pot.
3. The remainder goes to the seller.

Any unpaid balance becomes a **lien on the seller's future epochs** and is published as `bellwether.unpaidUSDC` on ENS. Fuzz invariant: Σrefunds ≤ holdback + bond. **U** (design)

## 7. Objective vs subjective
- **Make the axis verification cost vs price, not objective vs subjective.** "If checking a sale costs less than the sale, check every one (schema, re-execution, zk/TEE, an LLM judge). If it costs more, sample." Sampling helps even an AI judge, because checking citations means fetching and reading the sources.
- **Risk in the demo: "citations that don't exist" are objectively checkable.** A script that resolves DOIs/URLs catches them, so a judge will say "you don't need a court". Change the cheat to **real sources that don't support the claim** (misattribution). That needs reading and judgment. It is a small change to the seller prompt and the demo script.
- "Your court 8 juror is an AI" (**V**, per `kleros-reuse.md`): appeals escalate to more jurors. The arbitrator is a constructor parameter.
- Legal precedent:
  - Hilao: 10,059 claims, 518 invalid, 9,541 left, and **137 randomly sampled**. The 9th Circuit held this did not violate due process, with a dissent. **V**
  - Tyson Foods (2016) allowed representative evidence but declined a blanket rule. **V**
  - Expect "Wal-Mart v. Dukes, trial by formula". Answer: here the parties opt in by contract, and there are no individualized defences. **U**

## 8. The one chart
Replace the r̂ gauge with an **interval strip**: a horizontal 0–100% axis with a dot at r̂ = 40% and a Wilson band from 11.8% to 76.9%. Add a tick for the rate actually refunded (r̂, or the LB in conservative mode). Show faint "ghost" bands for k=20 (21.9–61.3%) and k=50 (27.6–53.8%) at the same rate.

It answers "is 5 enough?" before anyone asks, and it shows that "the court measures". Gauges can't show intervals. For the mechanism-page slide, use a log-scale "cost to adjudicate per $0.02 sale" chart: $2.43 per-sale court vs $0.0006 Bellwether, against the price line.

## Plan changes
1. Change the seller's cheat from fake citations to misattributed real citations.
2. Add epoch sizing by revenue and the "scaled down" disclosure.
3. Add the look-back lien and the deterrence formula.
4. Refunds use r̂, risk controls use U, conservative mode uses the LB. Use a bps lookup table.
5. Use spare indices for refusals.
6. Fund ETH fees (Kleros rejects USDC).
7. Pro-rata waterfall plus lien.

## Sources
- Hilao v. Estate of Marcos, 9th Cir. 1996: https://humanrts.umn.edu/research/Philippines/Hilao%20v%20Marcos,%20%2095-15779.pdf
- Tyson Foods v. Bouaphakeo, 577 U.S. 442: https://supreme.justia.com/cases/federal/us/577/442/ and https://www.law.cornell.edu/supremecourt/text/14-1146
- Kleros code: `/tmp/claude-0/repos/kleros-v2/contracts/src/arbitration/KlerosCore.sol` (L1164–1176) and `RatesConverter.sol`, `config/courts.v2.mainnet.json`; https://github.com/kleros/kleros-v2
- On-chain: Arbitrum Sepolia via https://sepolia-rollup.arbitrum.io/rpc, KlerosCore `0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479`, USDC `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (block 334433329)
- OpenZeppelin Math (sqrt, mulDiv): https://docs.openzeppelin.com/contracts/5.x/api/utils#Math (**U**, not re-fetched)
