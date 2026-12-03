import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getAddress, keccak256, toHex, type Hex } from "viem";
import { buyAnswer, listQuestions, type SellerTarget } from "../src/client.js";
import { parseCanonical, ReceiptError } from "../src/receipt.js";
import { allReceipts, appendReceipt, loadBuyerFile, receiptPath } from "../src/store.js";
import { assertFreshRange, parseRange } from "../src/target.js";
import { startMockSeller, type MockAnswer } from "./mock-seller.js";

const USDC = getAddress("0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d");
const VAULT = getAddress("0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179");
const ANSWERS: Record<string, MockAnswer> = {
  "erc20-decimals": {
    question: "Is decimals() mandatory?",
    answer: "No. It is OPTIONAL and other contracts MUST NOT expect it.",
    citation: { title: 'ERC-20: Token Standard, section "decimals"', url: "https://github.com/ethereum/ERCs/blob/d2a890e9f118f2faf784d842fb9b8cc0c9645836/ERCS/erc-20.md#L63-L72" },
  },
};
const sellerKey = privateKeyToAccount(generatePrivateKey());
const target = (url: string): SellerTarget => ({ sellerUrl: url, chainId: 421614, vault: VAULT, signer: sellerKey.address, usdc: USDC, price: 20000n, network: "test" });
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe("buyer via stock @x402/fetch", () => {
  it("pays the vault exactly the price, verifies the receipt, stores it", async () => {
    const s = await startMockSeller({ vault: VAULT, usdc: USDC, signer: sellerKey, answers: ANSWERS });
    close = s.close;
    const buyer = privateKeyToAccount(generatePrivateKey());
    expect(await listQuestions(s.url)).toEqual([{ id: "erc20-decimals", question: "Is decimals() mandatory?" }]);
    const rec = await buyAnswer(buyer, target(s.url), "erc20-decimals");
    expect(rec.buyer).toBe(buyer.address);
    expect(rec.nonce).toBe(s.served[0].nonce);
    expect(rec.responseHash).toBe(keccak256(toHex(rec.body)));
    expect(rec.settlementTx).toBe(`0x${"ab".repeat(32)}`);
    expect(parseCanonical(rec.body).answer).toContain("OPTIONAL");
    const dir = mkdtempSync(join(tmpdir(), "rcpt-"));
    appendReceipt(dir, rec);
    appendReceipt(dir, rec); // idempotent
    expect(loadBuyerFile(dir, buyer.address).receipts).toHaveLength(1);
    expect(receiptPath(dir, buyer.address)).toMatch(new RegExp(`${buyer.address}\\.json$`));
    expect(JSON.parse(readFileSync(receiptPath(dir, buyer.address), "utf8")).receipts[0].receiptSig).toBe(rec.receiptSig);
    expect(allReceipts(dir)).toHaveLength(1);
  });

  const bad: [string, Parameters<typeof startMockSeller>[0]["tamper"], RegExp][] = [
    ["a tampered body", { body: (b) => b.replace("OPTIONAL", "REQUIRED") }, /keccak256\(body\)/],
    ["a wrong response hash header", { hash: () => keccak256("0x01") }, /keccak256\(body\)/],
    ["a receipt signed by another key", { sig: () => "0x" + "11".repeat(65) as Hex }, /receipt/],
    ["a different X-Bellwether-Vault", { vault: getAddress("0x0000000000000000000000000000000000000001") }, /not the vault paid/],
  ];
  for (const [name, tamper, re] of bad)
    it(`rejects ${name}`, async () => {
      const s = await startMockSeller({ vault: VAULT, usdc: USDC, signer: sellerKey, answers: ANSWERS, tamper });
      close = s.close;
      await expect(buyAnswer(privateKeyToAccount(generatePrivateKey()), target(s.url), "erc20-decimals")).rejects.toThrow(re);
    });

  it("rejects a receipt from a key that is not the vault signer", async () => {
    const s = await startMockSeller({ vault: VAULT, usdc: USDC, signer: privateKeyToAccount(generatePrivateKey()), answers: ANSWERS });
    close = s.close;
    await expect(buyAnswer(privateKeyToAccount(generatePrivateKey()), target(s.url), "erc20-decimals")).rejects.toThrow(/vault signer is/);
  });

  it("refuses to pay a seller whose payTo is not the vault", async () => {
    const s = await startMockSeller({ vault: getAddress("0x00000000000000000000000000000000000000aa"), usdc: USDC, signer: sellerKey, answers: ANSWERS });
    close = s.close;
    await expect(buyAnswer(privateKeyToAccount(generatePrivateKey()), target(s.url), "erc20-decimals")).rejects.toThrow(/payment flow failed/);
    expect(s.served).toHaveLength(0);
  });

  it("parseCanonical rejects non-canonical key order", () => {
    expect(() => parseCanonical('{"seller":"x","schema":"bellwether.response.v1","question":"q","answer":"a","citation":{"title":"t","url":"u"}}')).toThrow(ReceiptError);
  });
});

describe("index ranges", () => {
  it("parses and refuses ranges used by earlier classes", () => {
    expect(parseRange("3000-3059")).toHaveLength(60);
    expect(() => assertFreshRange(parseRange("3000-3059"))).not.toThrow();
    expect(() => assertFreshRange(parseRange("2990-3005"))).toThrow(/earlier class/);
    expect(() => assertFreshRange([0])).toThrow();
  });
});
