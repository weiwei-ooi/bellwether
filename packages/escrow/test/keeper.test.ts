// Keeper settlement logic without a chain: chunking, the simulate-then-send fallback, the split, and the
// PaymentInfo join from an authorize receipt (operator and hash checked).
import { encodeAbiParameters, encodeEventTopics, getAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { escrowAbi } from "../src/abi.js";
import { CHAIN_ID, ESCROW } from "../src/config.js";
import { chunks, keeperLoop, paymentInfoFromReceipt, SETTLE_CHUNK, settleInChunks, split } from "../src/keeper.js";
import { fromJson, paymentHash, PAYMENT_INFO_COMPONENTS, type PaymentInfo } from "../src/paymentInfo.js";

describe("chunks", () => {
  it("splits in order into SETTLE_CHUNK pieces", () => {
    const xs = Array.from({ length: 95 }, (_, i) => i);
    const c = chunks(xs);
    expect(SETTLE_CHUNK).toBe(40);
    expect(c.map((x) => x.length)).toEqual([40, 40, 15]);
    expect(c.flat()).toEqual(xs);
    expect(chunks([], 3)).toEqual([]);
    expect(() => chunks(xs, 0)).toThrow();
  });
});

describe("settleInChunks", () => {
  function io(bad: Set<number>) {
    const calls: string[] = [];
    let n = 0;
    const tx = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
    return {
      calls,
      io: {
        simulateBatch: async (xs: number[]) => {
          calls.push(`simB ${xs.join(",")}`);
          if (xs.some((x) => bad.has(x))) throw new Error("AlreadySettled()");
        },
        sendBatch: async (xs: number[]) => (calls.push(`sendB ${xs.join(",")}`), tx()),
        simulateOne: async (x: number) => {
          calls.push(`sim1 ${x}`);
          if (bad.has(x)) throw new Error("AlreadySettled()");
        },
        sendOne: async (x: number) => (calls.push(`send1 ${x}`), tx()),
      },
    };
  }
  it("sends each clean chunk as one batch", async () => {
    const t = io(new Set());
    const r = await settleInChunks([1, 2, 3, 4, 5], t.io, 2);
    expect(r.sent.map((s) => s.items)).toEqual([[1, 2], [3, 4], [5]]);
    expect(r.skipped).toEqual([]);
    expect(t.calls.filter((c) => c.startsWith("send"))).toEqual(["sendB 1,2", "sendB 3,4", "sendB 5"]);
  });
  it("retries a failing chunk entry by entry, never sends a reverting entry, reports it", async () => {
    const t = io(new Set([3]));
    const r = await settleInChunks([1, 2, 3, 4, 5], t.io, 2);
    expect(r.skipped).toEqual([{ item: 3, reason: "AlreadySettled()" }]);
    expect(r.sent.map((s) => s.items)).toEqual([[1, 2], [4], [5]]);
    expect(t.calls).not.toContain("send1 3");
    expect(t.calls.filter((c) => c.startsWith("send"))).toEqual(["sendB 1,2", "send1 4", "sendB 5"]);
  });
});

describe("settleInChunks: send failures (escrow review R4)", () => {
  it("a failed batch send falls back to entry by entry; an entry the lost batch settled is skipped, not resent", async () => {
    const settled = new Set<number>();
    const calls: string[] = [];
    let n = 0;
    const tx = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
    const r = await settleInChunks([1, 2, 3], {
      simulateBatch: async () => {},
      sendBatch: async (xs) => {
        calls.push(`sendB ${xs.join(",")}`);
        settled.add(xs[0]); // mined in part, then the receipt wait failed
        throw new Error("waitForTransactionReceipt timed out");
      },
      simulateOne: async (x) => {
        if (settled.has(x)) throw new Error("AlreadySettled()");
      },
      sendOne: async (x) => (calls.push(`send1 ${x}`), tx()),
    });
    expect(r.skipped).toEqual([{ item: 1, reason: "AlreadySettled()" }]);
    expect(r.sent.map((s) => s.items)).toEqual([[2], [3]]);
    expect(calls).toEqual(["sendB 1,2,3", "send1 2", "send1 3"]);
  });
  it("a failed single send is reported and the remaining entries still go out", async () => {
    let n = 0;
    const r = await settleInChunks([1, 2, 3], {
      simulateBatch: async () => {
        throw new Error("one bad entry");
      },
      sendBatch: async () => {
        throw new Error("not reached");
      },
      simulateOne: async () => {},
      sendOne: async (x) => {
        if (x === 2) throw new Error("HTTP request failed");
        return `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
      },
    });
    expect(r.sent.map((s) => s.items)).toEqual([[1], [3]]);
    expect(r.skipped).toEqual([{ item: 2, reason: "send failed: HTTP request failed" }]);
  });
});

describe("keeperLoop (escrow review R4)", () => {
  it("logs a failed tick and keeps looping", async () => {
    const logs: string[] = [];
    let i = 0;
    await keeperLoop({
      once: false,
      intervalMs: 0,
      maxTicks: 3,
      log: (m) => logs.push(m),
      sleep: async () => {},
      tick: async () => {
        if (++i === 1) throw new Error("HttpRequestError: HTTP request failed");
        return `tick ${i}`;
      },
    });
    expect(i).toBe(3);
    expect(logs[0]).toMatch(/tick failed: .*HTTP request failed/);
    expect(logs.slice(1)).toEqual(["tick 2", "tick 3"]);
  });
  it("--once runs one tick, even a failing one, without throwing", async () => {
    const logs: string[] = [];
    await keeperLoop({ once: true, intervalMs: 0, log: (m) => logs.push(m), tick: async () => Promise.reject(new Error("boom")) });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/tick failed: boom/);
  });
});

describe("split (operator.settle arithmetic)", () => {
  it("floors the refund, the seller gets the remainder", () => {
    expect(split(20000n, 1n, 3n)).toEqual({ refund: 6666n, capture: 13334n });
    expect(split(20000n, 2n, 3n)).toEqual({ refund: 13333n, capture: 6667n });
    expect(split(20000n, 0n, 1n)).toEqual({ refund: 0n, capture: 20000n });
    expect(split(20000n, 1n, 1n)).toEqual({ refund: 20000n, capture: 0n });
    expect(() => split(1n, 0n, 0n)).toThrow();
  });
});

describe("paymentInfoFromReceipt", () => {
  const info: PaymentInfo = fromJson({
    operator: "0x70330ce7647D3Da848be37208A8F7DCDf20b92C3",
    payer: "0xE9a36a26493A46950fb596afCC168830838CB066",
    receiver: "0xacF1526916AF9D009e64F70E9151296767E8E888",
    token: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    maxAmount: "20000",
    preApprovalExpiry: 1796371956,
    authorizationExpiry: 1799882400,
    refundExpiry: 1799882400,
    minFeeBps: 0,
    maxFeeBps: 0,
    feeReceiver: "0x0000000000000000000000000000000000000000",
    salt: "52024111295375556513138713905576107313777940299194600764653501169144790789051",
  });
  const h = paymentHash(info, CHAIN_ID, ESCROW);
  const log = (p: PaymentInfo, hash: Hex, address: string = ESCROW) => ({
    address,
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "PaymentAuthorized", args: { paymentInfoHash: hash } }) as Hex[],
    data: encodeAbiParameters([{ type: "tuple", components: PAYMENT_INFO_COMPONENTS }, { type: "uint256" }, { type: "address" }], [p, p.maxAmount, getAddress("0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3")]),
  });
  it("finds and checks the payment of our operator", () => {
    expect(paymentInfoFromReceipt({ logs: [log(info, h)] }, h, info.operator, CHAIN_ID)).toEqual(info);
  });
  it("ignores a log from another contract, another operator, or a hash that does not recompute", () => {
    expect(paymentInfoFromReceipt({ logs: [log(info, h, "0x000000000000000000000000000000000000bEEF")] }, h, info.operator, CHAIN_ID)).toBeUndefined();
    expect(paymentInfoFromReceipt({ logs: [log(info, h)] }, h, getAddress("0x000000000000000000000000000000000000bEEF"), CHAIN_ID)).toBeUndefined();
    const forged = { ...info, maxAmount: 1n };
    expect(paymentInfoFromReceipt({ logs: [log(forged, h)] }, h, info.operator, CHAIN_ID)).toBeUndefined();
  });
});
