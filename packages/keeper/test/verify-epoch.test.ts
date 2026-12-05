// verify-epoch matches the seller store to the vault's sales with indexEpoch (by buyer and nonce), not by the record's
// own epoch field. Class C had two records whose epoch stayed null (the seller's one saleOf read right after payment
// failed); verify-epoch must still count them, and its "store modes" line must count exactly the epoch's sales.
import { describe, expect, it } from "vitest";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { indexEpoch, storeModes, type StoreRecord } from "../src/store.js";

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

  it("counts modes over exactly the epoch's sales (null-epoch cheats included)", () => {
    const m = storeModes(idx.bySale.values());
    expect(m).toEqual({ honest: 2, "cheat/misattribution": 2 });
    expect(Object.values(m).reduce((a, b) => a + b, 0)).toBe(sales.length);
  });

  it("labels class D cheat kinds", () => {
    expect(storeModes([rec(0, "cheat", { cheatKind: "falseClaim" }), rec(1, "honest")])).toEqual({ "cheat/falseClaim": 1, honest: 1 });
  });
});
