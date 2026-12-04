// Pure parts of the relayer (scripts/convert-refunds.ts), unit-tested in test/relay.test.ts.

export type Outcome = { converted: bigint; fellBack: bigint; skipped: bigint };
export const fmtOutcome = (x: Outcome) => `converted ${x.converted}, fell back ${x.fellBack}, skipped ${x.skipped}`;
export const sameOutcome = (a: Outcome, b: Outcome) => a.converted === b.converted && a.fellBack === b.fellBack && a.skipped === b.skipped;

/** First execution gas tried for a chunk of n orders: 350k per order (a conversion uses about 180-300k cold, and each
 *  convert must still see MIN_GAS = 400k when it starts) plus 300k for the batch, intrinsic and calldata gas. */
export const startExecGas = (n: number) => 350_000n * BigInt(n) + 300_000n;

/**
 * The execution gas limit for one convertBatch chunk (review finding U-4). convertBatch never reverts, since each order
 * is isolated, so eth_estimateGas only finds the gas at which every order is skipped and measures nothing useful.
 * Instead: `want` is the outcome simulated with ample gas; starting at startExecGas(n), the limit doubles (capped at
 * maxGas) until a simulation at exactly that limit gives the same outcome. Returns null when even maxGas does not (for
 * example a pool price pushed far from the seeded range, whose scan costs millions of gas). The caller then adds
 * Arbitrum's L1 poster gas, which is charged out of the tx limit before execution.
 */
export async function pickExecGas(
  n: number,
  want: Outcome,
  simulateAt: (gas: bigint) => Promise<Outcome>,
  maxGas: bigint,
  log: (s: string) => void = () => {},
): Promise<{ gas: bigint; tried: bigint[] } | null> {
  const tried: bigint[] = [];
  let gas = startExecGas(n) < maxGas ? startExecGas(n) : maxGas;
  for (;;) {
    tried.push(gas);
    const got = await simulateAt(gas);
    if (sameOutcome(got, want)) return { gas, tried };
    log(`    at ${gas} gas: ${fmtOutcome(got)}; ${gas >= maxGas ? "giving up" : "raising"}`);
    if (gas >= maxGas) return null;
    gas = gas * 2n > maxGas ? maxGas : gas * 2n;
  }
}

/** Tx gas limit: execution gas plus 1.5x the NodeInterface L1 poster estimate. */
export const txGasLimit = (exec: bigint, l1PosterGas: bigint) => exec + (l1PosterGas * 3n) / 2n;

export type BatchEvent = { eventName: string; args: Record<string, unknown> };
export type BatchOrder = { vault: string; buyer: string; saleIndex: number; orderNonce: string };

/**
 * Pairs each order of a chunk with its own event (review finding U-5). Every order ends in exactly one of
 * RefundConverted, ConversionFellBack (both keyed by vault, buyer and sale index) or OrderSkipped (keyed by the order
 * nonce), emitted in batch order. A cursor walks the converter's events, so two orders of one sale never share an
 * event, and events a re-entrant payee causes inside a conversion are passed over. Returns one event (or undefined)
 * per order.
 */
export function matchBatchEvents(orders: BatchOrder[], events: BatchEvent[]): (BatchEvent | undefined)[] {
  let cursor = 0;
  return orders.map((o) => {
    const forSale = (e: BatchEvent) =>
      String(e.args.buyer).toLowerCase() === o.buyer.toLowerCase() &&
      Number(e.args.saleIndex) === o.saleIndex &&
      String(e.args.vault).toLowerCase() === o.vault.toLowerCase();
    for (let j = cursor; j < events.length; j++) {
      const e = events[j];
      const mine =
        ((e.eventName === "RefundConverted" || e.eventName === "ConversionFellBack") && forSale(e)) ||
        (e.eventName === "OrderSkipped" && String(e.args.orderNonce).toLowerCase() === o.orderNonce.toLowerCase());
      if (mine) {
        cursor = j + 1;
        return e;
      }
    }
    return undefined;
  });
}
