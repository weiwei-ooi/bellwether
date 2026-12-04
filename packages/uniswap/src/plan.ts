// What the signer does with one paid refund: a pure decision, unit-tested like keeper/src/plan.ts.
export type Asset = "eth" | "weth" | "usdc";

export type Decision =
  | "sign" // sign an order and hand it to the relayer
  | "keep" // the buyer's preference is USDC (or none): do nothing
  | "skip:zero" // the refund is 0
  | "skip:owed" // the push failed and the buyer has not pulled it with claimOwed yet
  | "skip:already" // the sale is already converted
  | "skip:spent" // the buyer no longer holds the refund in USDC
  | "skip:price" // the v4 quote is more than maxWorseBps worse than Chainlink
  | "skip:quote"; // the Quoter failed (pool missing, uninitialized or out of range)

export type RefundFacts = {
  refund: bigint; // converter.refundOf(vault, buyer, saleNonce)
  pushed: boolean; // Refund(..., pushed) for this sale, or a later OwedClaimed by the buyer
  converted: boolean; // converter.converted(vault, buyer, saleNonce)
  usdcBalance: bigint; // USDC.balanceOf(buyer), minus what earlier orders in this run already committed
  pref: Asset;
  quote?: bigint | null; // v4 Quoter output for exactly `refund`; null = quote failed
  oracle?: bigint; // Chainlink-implied output
  maxWorseBps?: bigint;
};

export function planRefund(f: RefundFacts): Decision {
  if (f.refund === 0n) return "skip:zero";
  if (f.converted) return "skip:already";
  if (f.pref === "usdc") return "keep";
  if (!f.pushed) return "skip:owed";
  if (f.usdcBalance < f.refund) return "skip:spent";
  if (f.quote === null || f.quote === undefined || f.quote === 0n) return "skip:quote";
  if (f.oracle === undefined) throw new Error("planRefund: oracle output required once a quote exists");
  const maxWorse = f.maxWorseBps ?? 500n;
  if (f.quote * 10_000n < f.oracle * (10_000n - maxWorse)) return "skip:price";
  return "sign";
}
