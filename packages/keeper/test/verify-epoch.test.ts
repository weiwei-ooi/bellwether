// verify-epoch matches the seller store to the vault's sales with indexEpoch (by buyer and nonce), not by the record's
// own epoch field. Class C had two records whose epoch stayed null (the seller's one saleOf read right after payment
// failed); verify-epoch must still count them, and its "store modes" line must count exactly the epoch's sales.
import { describe, expect, it } from "vitest";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { indexEpoch, receiptCoverage, refundsAllPushed, storeModes, type StoreRecord } from "../src/store.js";

const VAULT = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179" as Address;
const addr = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address;
const nonce = (i: number) => keccak256(toHex(`n${i}`));

function rec(i: number, mode: "honest" | "cheat", over: Partial<StoreRecord> = {}): StoreRecord {
  return {
    v: 1,
    network: "arbitrumSepolia",
    chainId: 421614,
    vault: VAULT,
    signer: addr(99),
    from: addr(i),
    nonce: nonce(i),
    epoch: "1",
    saleIndex: String(i),
    responseHash: keccak256(toHex(`r${i}`)),
    responseFile: `responses/${i}.json`,
    receiptSig: "0x" as Hex,
    mode,
    questionId: "q",
    answerOrigin: "test",
    settleTx: null,
    servedAt: new Date(0).toISOString(),
    ...over,
  };
}

describe("verify-epoch store matching", () => {
  const sales = [0, 1, 2, 3].map((i) => ({ buyer: addr(i), amount: 20_000n, nonce: nonce(i) }));
  const records = [
    rec(0, "honest"),
    // the unserved row written before payment (epoch null), then the served row whose saleOf read failed (epoch null)
    rec(1, "cheat", { epoch: null, saleIndex: null, served: false }),
    rec(1, "cheat", { epoch: null, saleIndex: null }),
    rec(2, "honest", { epoch: null, saleIndex: null }),
    rec(3, "cheat"),
    // another epoch's sale: not on this epoch's list, must not be counted
    rec(9, "cheat", { epoch: "0" }),
  ];
  const idx = indexEpoch(records, VAULT, 1n, sales);

  it("matches records whose epoch field is null by buyer and nonce", () => {
    expect(idx.missing).toEqual([]);
    expect(idx.bySale.size).toBe(4);
    expect(idx.bySale.get(2)?.from).toBe(addr(2));
  });

  it("prefers the served record over the unserved row of the same sale", () => {
    expect(idx.bySale.get(1)?.served).not.toBe(false);
  });

  it("matches a charged-but-not-served sale by its unserved record alone", () => {
    const one = [{ buyer: addr(5), amount: 20_000n, nonce: nonce(5) }];
    const i5 = indexEpoch([rec(5, "honest", { epoch: null, saleIndex: null, served: false })], VAULT, 1n, one);
    expect(i5.missing).toEqual([]);
    expect(i5.bySale.get(0)?.served).toBe(false);
  });

  it("counts modes over exactly the epoch's sales (null-epoch cheats included)", () => {
    const m = storeModes(idx.bySale.values());
    expect(m).toEqual({ honest: 2, "cheat/misattribution": 2 });
    expect(Object.values(m).reduce((a, b) => a + b, 0)).toBe(sales.length);
  });

  it("labels class D cheat kinds", () => {
    expect(storeModes([rec(0, "cheat", { cheatKind: "falseClaim" }), rec(1, "honest")])).toEqual({ "cheat/falseClaim": 1, honest: 1 });
  });
});

describe("verify-epoch receipt check (receiptCoverage)", () => {
  const two = [
    { buyer: addr(7), amount: 20_000n, nonce: nonce(7) },
    { buyer: addr(8), amount: 20_000n, nonce: nonce(8) },
  ];
  const rcpt = (i: number, hash = keccak256(toHex(`r${i}`))) => ({ buyer: addr(i).toUpperCase().replace("0X", "0x"), nonce: nonce(i), responseHash: hash });
  it("counts receipts whose responseHash matches the store record", () => {
    const by = new Map([
      [0, rec(7, "honest")],
      [1, rec(8, "cheat")],
    ]);
    expect(receiptCoverage(two, by, [rcpt(7), rcpt(8)])).toEqual({ withReceipt: 2, unservedNoReceipt: [] });
  });
  it("lists a charged-but-not-served sale (unserved record, no receipt) apart instead of failing it", () => {
    const by = new Map([
      [0, rec(7, "honest")],
      [1, rec(8, "honest", { served: false })],
    ]);
    const c = receiptCoverage(two, by, [rcpt(7)]);
    expect(c).toEqual({ withReceipt: 1, unservedNoReceipt: [1] });
    expect(c.withReceipt + c.unservedNoReceipt.length).toBe(two.length);
  });
  it("still fails a served record with no receipt, or a receipt with another hash", () => {
    const by = new Map([
      [0, rec(7, "honest")],
      [1, rec(8, "honest")],
    ]);
    const c = receiptCoverage(two, by, [rcpt(7, keccak256(toHex("other")))]);
    expect(c).toEqual({ withReceipt: 0, unservedNoReceipt: [] });
    // An unserved record with a receipt whose hash differs is not excused either.
    const by2 = new Map([[0, rec(7, "honest", { served: false })]]);
    expect(receiptCoverage(two.slice(0, 1), by2, [rcpt(7, keccak256(toHex("other")))])).toEqual({ withReceipt: 0, unservedNoReceipt: [] });
  });
});

describe("verify-epoch push check (refundsAllPushed)", () => {
  it("passes an epoch ruled 0 liable: every Refund is 0 and not pushed (vault B epoch 0 shape)", () => {
    expect(refundsAllPushed(Array.from({ length: 60 }, () => ({ amount: 0n, pushed: false })))).toBe(true);
  });
  it("fails when a real refund was not pushed (left owed)", () => {
    expect(refundsAllPushed([{ amount: 8000n, pushed: true }, { amount: 8000n, pushed: false }, { amount: 8000n, pushed: true }])).toBe(false);
  });
  it("passes when every real refund was pushed", () => {
    expect(refundsAllPushed(Array.from({ length: 65 }, () => ({ amount: 16000n, pushed: true })))).toBe(true);
  });
});
