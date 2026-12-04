// Review findings U-4 and U-5 (docs/security/uniswap-review.md), relayer side.
import { describe, expect, it } from "vitest";
import { matchBatchEvents, pickExecGas, startExecGas, txGasLimit, type Outcome } from "../src/relay.js";

const ok1: Outcome = { converted: 1n, fellBack: 0n, skipped: 0n };
const skip1: Outcome = { converted: 0n, fellBack: 0n, skipped: 1n };

describe("relayer gas (U-4)", () => {
  it("a one-order chunk starts at 650k execution gas, not the old 500k tx limit", () => {
    // fork-measured: a cold 1-order convertBatch needs 478,806 tx gas before any L1 poster gas; the old rule gave 500k
    // in all (estimateGas x 1.25 is tiny, because convertBatch never reverts), leaving ~8.6k of room for poster gas
    expect(startExecGas(1)).toBe(650_000n);
    expect(txGasLimit(startExecGas(1), 12_624n)).toBe(650_000n + 18_936n);
  });

  it("raises the limit until a simulation at exactly that limit matches the one with ample gas", async () => {
    // a chunk whose first swap pays a long scan (pool pushed above the seeded range): needs 1.1M
    const sim = async (g: bigint) => (g >= 1_100_000n ? ok1 : skip1);
    const r = await pickExecGas(1, ok1, sim, 8_000_000n);
    expect(r?.gas).toBe(1_300_000n);
    expect(r?.tried).toEqual([650_000n, 1_300_000n]);
  });

  it("gives up at --max-gas instead of sending a chunk that would only skip", async () => {
    const sim = async (g: bigint) => (g >= 12_000_000n ? ok1 : skip1);
    expect(await pickExecGas(1, ok1, sim, 8_000_000n)).toBeNull();
  });

  it("accepts the first limit when it already matches", async () => {
    const r = await pickExecGas(10, { converted: 9n, fellBack: 1n, skipped: 0n }, async () => ({ converted: 9n, fellBack: 1n, skipped: 0n }), 8_000_000n);
    expect(r?.gas).toBe(3_800_000n);
  });
});

describe("matching events to orders (U-5)", () => {
  const V = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";
  const B = "0x00000000000000000000000000000000000000b1";
  const o1 = { vault: V, buyer: B, saleIndex: 3, orderNonce: "0x01" };
  const o2 = { vault: V, buyer: B, saleIndex: 3, orderNonce: "0x02" }; // a second order for the same sale

  it("two orders of one sale in one chunk: one converted, one skipped (both read converted before)", () => {
    const ev = [
      { eventName: "RefundConverted", args: { vault: V, buyer: B, saleIndex: 3n, assetOut: "0x0", amountOut: 9n } },
      { eventName: "OrderSkipped", args: { buyer: B, orderNonce: "0x02", reason: "0x" } },
    ];
    const hits = matchBatchEvents([o1, o2], ev);
    expect(hits.map((h) => h?.eventName)).toEqual(["RefundConverted", "OrderSkipped"]);
  });

  it("a fallback then a conversion of the same sale are told apart by order", () => {
    const ev = [
      { eventName: "ConversionFellBack", args: { vault: V, buyer: B, saleIndex: 3n, reason: "0x" } },
      { eventName: "RefundConverted", args: { vault: V, buyer: B, saleIndex: 3n, assetOut: "0x0", amountOut: 9n } },
    ];
    expect(matchBatchEvents([o1, o2], ev).map((h) => h?.eventName)).toEqual(["ConversionFellBack", "RefundConverted"]);
  });

  it("passes over an event a re-entrant payee caused inside the first conversion", () => {
    const o3 = { vault: V, buyer: B, saleIndex: 4, orderNonce: "0x03" };
    const ev = [
      { eventName: "OrderSkipped", args: { buyer: B, orderNonce: "0x99", reason: "0x" } }, // nested, someone else's order
      { eventName: "RefundConverted", args: { vault: V, buyer: B, saleIndex: 3n, assetOut: "0x0", amountOut: 9n } },
      { eventName: "RefundConverted", args: { vault: V, buyer: B, saleIndex: 4n, assetOut: "0x0", amountOut: 9n } },
    ];
    expect(matchBatchEvents([o1, o3], ev).map((h) => Number(h?.args.saleIndex))).toEqual([3, 4]);
  });
});
