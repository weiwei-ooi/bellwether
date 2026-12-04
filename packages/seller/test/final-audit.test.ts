// Final audit (docs/security/final-audit.md): a paid sale must leave a seller-store record even when the seller
// dies or the buyer disconnects while the facilitator settles. Stock @x402/fetch client, stub facilitator.
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import express from "express";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress, keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, describe, expect, it } from "vitest";
import { AnswerBook } from "../src/answers.js";
import { createSellerApp } from "../src/app.js";
import { loadPool } from "../src/pool.js";
import { SellerStore } from "../src/store.js";

const VAULT = getAddress("0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179");
const SALT = keccak256(new TextEncoder().encode("unit-test-salt"));
const pool = loadPool();
const servers: { close: () => void }[] = [];
afterAll(() => servers.forEach((s) => s.close()));
const listen = (app: express.Express) =>
  new Promise<string>((ok) => {
    const s = app.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
    servers.push(s);
  });

async function setup(onSettle: (from: string, nonce: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "seller-fa-"));
  const store = new SellerStore("unit", dir);
  const settled: string[] = [];
  const fac = express();
  fac.use(express.json());
  fac.get("/supported", (_q, r) => void r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:421614" }], extensions: [], signers: {} }));
  fac.post("/verify", (q, r) => void r.json({ isValid: true, payer: q.body.paymentPayload.payload.authorization.from }));
  fac.post("/settle", async (q, r) => {
    const a = q.body.paymentPayload.payload.authorization;
    await onSettle(a.from, a.nonce);
    settled.push(a.nonce);
    r.json({ success: true, transaction: "0x" + "77".repeat(32), network: "eip155:421614", payer: a.from });
  });
  const signer = privateKeyToAccount(generatePrivateKey());
  const url = await listen(
    createSellerApp({
      network: "unit",
      chainId: 421614,
      vault: VAULT,
      sellerName: "Sage Research API",
      signer: { address: signer.address, signTypedData: (td) => signer.signTypedData(td) },
      facilitatorUrl: await listen(fac),
      pool,
      answers: new AnswerBook(join(dir, "cache.json"), "Sage Research API", async (it) => ({ answer: `Stub answer about ${it.standard} that is long enough to pass.`, model: "stub" })),
      store,
      cheatRate: 0.4,
      cheatSalt: SALT,
      saleOf: async () => ({ epoch: 2n, index: 0n }),
      log: () => {},
    }),
  );
  const buyer = privateKeyToAccount(generatePrivateKey());
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: buyer });
  return { url, store, settled, buyer, pay: wrapFetchWithPayment(fetch, client) };
}

describe("final audit: a settled sale always has a seller-store record", () => {
  it("the record is on disk before the facilitator is asked to settle (a seller killed mid-settle loses nothing)", async () => {
    let atSettle: { from: string; nonce: string; served?: false }[] = [];
    const s = await setup(async () => {
      atSettle = s.store.records(); // what a crash at this moment would leave behind
    });
    const res = await s.pay(`${s.url}/answer?q=erc20-decimals`);
    expect(res.status).toBe(200);
    expect(atSettle).toHaveLength(1);
    expect(atSettle[0]).toMatchObject({ from: s.buyer.address, served: false });
    expect(atSettle[0].nonce).toBe(s.settled[0]);
  });

  it("a buyer that disconnects during settlement still leaves a disclosable (unserved) record", async () => {
    const s = await setup(() => new Promise((r) => setTimeout(r, 600)));
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 250);
    await expect(s.pay(`${s.url}/answer?q=erc20-zero-transfer`, { signal: ac.signal })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 900)); // the settle lands after the disconnect
    expect(s.settled).toHaveLength(1);
    const recs = s.store.records().filter((r) => r.nonce === s.settled[0]);
    expect(recs.length).toBeGreaterThanOrEqual(1);
    expect(recs.every((r) => r.served === false)).toBe(true);
    expect(keccak256(s.store.responseBytes(recs[0]))).toBe(recs[0].responseHash);
  });
});
