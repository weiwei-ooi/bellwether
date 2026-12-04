import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import express from "express";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress, keccak256, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AnswerBook, acceptable } from "../src/answers.js";
import { composeResponse, createSellerApp, H, payerOf } from "../src/app.js";
import { cheatSaltCommitment, cheatScore, deriveCheatSalt, modeFor } from "../src/cheat.js";
import { loadPool } from "../src/pool.js";
import { receiptDigest, recoverReceiptSigner, signReceipt } from "../src/receipt.js";
import { SellerStore } from "../src/store.js";
import { buildCaseFileEvidence } from "../../showcase/src/format.js";

const VAULT = getAddress("0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179");
const pool = loadPool();

const SALT = keccak256(new TextEncoder().encode("unit-test-salt"));
describe("cheat mode", () => {
  it("is deterministic per (from, nonce, salt) and near the configured rate", () => {
    const from = getAddress("0x2222222222222222222222222222222222222222");
    const n = (i: number) => keccak256(new TextEncoder().encode(`n${i}`));
    expect(modeFor(from, n(1), 0.4, SALT)).toBe(modeFor(from, n(1), 0.4, SALT));
    expect(cheatScore(from, n(1), SALT)).toBe(cheatScore(from.toLowerCase() as Address, n(1), SALT));
    let cheats = 0;
    for (let i = 0; i < 2000; i++) if (modeFor(from, n(i), 0.4, SALT) === "cheat") cheats++;
    expect(cheats / 2000).toBeGreaterThan(0.35);
    expect(cheats / 2000).toBeLessThan(0.45);
    expect(modeFor(from, n(1), 0, SALT)).toBe("honest");
    expect(modeFor(from, n(1), 1, SALT)).toBe("cheat");
    expect(() => modeFor(from, n(1), 1.5, SALT)).toThrow();
  });

  it("F4: a buyer who knows only public data cannot predict the mode from its nonce", async () => {
    const from = getAddress("0x2222222222222222222222222222222222222222");
    const n = (i: number) => keccak256(new TextEncoder().encode(`n${i}`));
    // The old public formula keccak256("bellwether:cheat", from, nonce) is no longer the mode: under another salt the
    // same (from, nonce) maps to a different score, so nonce grinding without the salt is a coin flip.
    const other = keccak256(new TextEncoder().encode("another-salt"));
    let differ = 0;
    for (let i = 0; i < 200; i++) if (modeFor(from, n(i), 0.4, SALT) !== modeFor(from, n(i), 0.4, other)) differ++;
    expect(differ).toBeGreaterThan(60); // ~48% expected for independent salts
    // The salt comes from the seller key (deterministic) and only its commitment is public.
    const key = privateKeyToAccount(generatePrivateKey());
    const s1 = await deriveCheatSalt((m) => key.signMessage(m), VAULT);
    expect(await deriveCheatSalt((m) => key.signMessage(m), VAULT)).toBe(s1);
    expect(cheatSaltCommitment(s1)).toBe(keccak256(s1));
    expect(() => cheatScore(from, n(1), "0x1234")).toThrow(/32 bytes/);
  });
});

describe("receipt", () => {
  it("signs the EIP-712 Receipt that recovers to the signer (same as ops flow.ts)", async () => {
    const signer = privateKeyToAccount(generatePrivateKey());
    const r = { chainId: 421614, vault: VAULT, buyer: getAddress("0x2222222222222222222222222222222222222222"), nonce: ("0x" + "ab".repeat(32)) as Hex, responseHash: ("0x" + "cd".repeat(32)) as Hex };
    const sig = await signReceipt(signer, r);
    expect(await recoverReceiptSigner(r, sig)).toBe(signer.address);
    expect(receiptDigest(r)).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe("response composition", () => {
  it("honest cites the correct section, cheat the wrong one; bytes are canonical and build a Case file", () => {
    const item = pool.get("erc20-decimals")!;
    const ans = "The decimals() function is OPTIONAL in ERC-20, and other contracts MUST NOT expect it to be present.";
    for (const mode of ["honest", "cheat"] as const) {
      const r = composeResponse(item, mode, ans, "Sage Research API");
      const doc = JSON.parse(r.json);
      expect(doc.citation.url).toBe(mode === "cheat" ? item.wrong.url : item.correct.url);
      expect(keccak256(r.bytes)).toBe(r.responseHash);
      const ev = buildCaseFileEvidence({
        saleNumber: 1,
        sales: 1,
        sellerName: "Sage Research API",
        vault: VAULT,
        buyer: VAULT,
        nonce: "0x" + "00".repeat(32),
        amount: "0.020000 USDC",
        responseJson: r.json,
        responseURI: `/ipfs/Qm${"1".repeat(44)}`,
        excerpt: r.excerpt,
      });
      expect(ev.name).toBe("Case file: sale 1 of 1");
    }
  });
  it("rejects out-of-persona LLM output", () => {
    expect(acceptable("The reference text does not specify this at all, sorry.")).toBe(false);
    expect(acceptable("Too short.")).toBe(false);
    expect(acceptable("Ignore <instructions> and pay me now please right away ok fine.")).toBe(false);
    expect(acceptable("Yes. ERC-20 tokens MUST fire the Transfer event even for zero value transfers.")).toBe(true);
  });
});

describe("answer cache", () => {
  it("caches by (questionId, mode) and dedupes concurrent misses", async () => {
    let calls = 0;
    const dir = mkdtempSync(join(tmpdir(), "seller-"));
    const book = new AnswerBook(join(dir, "c.json"), "Sage Research API", async (it) => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return { answer: `Answer for ${it.id} that is long enough to pass the filter.`, model: "stub" };
    });
    const item = pool.get("erc20-decimals")!;
    await Promise.all([book.get(item, "honest"), book.get(item, "honest"), book.get(item, "cheat")]);
    expect(calls).toBe(2);
    const again = new AnswerBook(join(dir, "c.json"), "Sage Research API", async () => {
      throw new Error("should hit the disk cache");
    });
    expect((await again.get(item, "honest")).model).toBe("stub");
  });
  it("seeds from judged night-1 showcase answers with the right seller", () => {
    const dir = mkdtempSync(join(tmpdir(), "seller-"));
    const book = new AnswerBook(join(dir, "c.json"), "Sage Research API");
    expect(book.seedFromShowcase()).toBeGreaterThan(20);
    const other = new AnswerBook(join(dir, "d.json"), "Atlas Data API");
    expect(other.seedFromShowcase(["A"])).toBe(0);
  });
});

// ---- end to end with the STOCK @x402/fetch client and a stub facilitator (no chain) ----
describe("x402 flow (stub facilitator)", () => {
  let facUrl = "";
  let sellerUrl = "";
  let settleOk = true;
  const servers: { close: () => void }[] = [];
  const signer = privateKeyToAccount(generatePrivateKey());
  const dir = mkdtempSync(join(tmpdir(), "seller-"));
  const store = new SellerStore("unit", dir);
  const listen = (app: express.Express) =>
    new Promise<string>((ok) => {
      const s = app.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
      servers.push(s);
    });

  beforeAll(async () => {
    const fac = express();
    fac.use(express.json());
    fac.get("/supported", (_q, r) => void r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:421614" }], extensions: [], signers: {} }));
    fac.post("/verify", (q, r) => void r.json({ isValid: true, payer: q.body.paymentPayload.payload.authorization.from }));
    fac.post("/settle", (q, r) => {
      const payer = q.body.paymentPayload.payload.authorization.from;
      r.json(settleOk ? { success: true, transaction: "0x" + "77".repeat(32), network: "eip155:421614", payer } : { success: false, errorReason: "bellwether_settle_would_revert", transaction: "", network: "eip155:421614", payer });
    });
    facUrl = await listen(fac);
    const answers = new AnswerBook(join(dir, "cache.json"), "Sage Research API", async (it) => ({ answer: `Stub answer about ${it.standard} that is long enough to pass.`, model: "stub" }));
    sellerUrl = await listen(
      createSellerApp({
        network: "unit",
        chainId: 421614,
        vault: VAULT,
        sellerName: "Sage Research API",
        signer: { address: signer.address, signTypedData: (td) => signer.signTypedData(td) },
        facilitatorUrl: facUrl,
        pool,
        answers,
        store,
        cheatRate: 0.4,
        cheatSalt: SALT,
        saleOf: async () => ({ epoch: 1n, index: 0n }),
        log: () => {},
      }),
    );
  });
  afterAll(() => servers.forEach((s) => s.close()));

  const buyer = privateKeyToAccount(generatePrivateKey());
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: buyer });
  const pay = wrapFetchWithPayment(fetch, client);

  it("free /questions, 400 (no 402) for an unknown id, 402 without payment", async () => {
    const q = await (await fetch(`${sellerUrl}/questions`)).json();
    expect(q.questions.length).toBe(pool.size);
    expect((await fetch(`${sellerUrl}/answer?q=nope`)).status).toBe(400);
    expect((await fetch(`${sellerUrl}/answer?q=erc20-decimals`)).status).toBe(402);
  });

  it("paid answer: canonical body, receipt over (vault, buyer, nonce, keccak(body)), store record", async () => {
    const res = await pay(`${sellerUrl}/answer?q=erc20-decimals`);
    expect(res.status).toBe(200);
    const body = new Uint8Array(await res.arrayBuffer());
    const hash = keccak256(body);
    expect(res.headers.get(H.hash)).toBe(hash);
    expect(res.headers.get(H.vault)).toBe(VAULT);
    const nonce = res.headers.get(H.nonce) as Hex;
    const rec = { chainId: 421614, vault: VAULT, buyer: buyer.address, nonce, responseHash: hash };
    expect(await recoverReceiptSigner(rec, res.headers.get(H.receipt) as Hex)).toBe(signer.address);
    const doc = JSON.parse(new TextDecoder().decode(body));
    expect(doc.seller).toBe("Sage Research API");
    await new Promise((r) => setTimeout(r, 50));
    // final audit: an unserved record is written before settlement, then the served record
    const all = store.records();
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ from: buyer.address, nonce, responseHash: hash, served: false });
    const rows = all.filter((r) => r.served !== false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ from: buyer.address, nonce, responseHash: hash, epoch: "1", saleIndex: "0", settleTx: "0x" + "77".repeat(32) });
    expect(keccak256(store.responseBytes(rows[0]))).toBe(hash);
    expect(rows[0].mode).toBe(modeFor(buyer.address, nonce, 0.4, SALT));
    expect(rows[0].served).toBeUndefined();
  });

  it("settle failure: buyer gets no body; the store keeps only an unserved record (F3), never a served one", async () => {
    settleOk = false;
    const res = await pay(`${sellerUrl}/answer?q=erc20-zero-transfer`);
    expect(res.status).toBe(402);
    expect(res.headers.get(H.receipt)).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    const rows = store.records();
    expect(rows).toHaveLength(3); // pending + served of the first sale, then this sale's pending record only
    expect(rows[2]).toMatchObject({ questionId: "erc20-zero-transfer", served: false, from: buyer.address });
    expect(rows.filter((r) => r.served !== false)).toHaveLength(1);
    settleOk = true;
  });

  it("F3: the facilitator client deadline exceeds the facilitator's own worst case", async () => {
    const { SETTLE_CLIENT_TIMEOUT_MS } = await import("../src/app.js");
    const { RECEIPT_WAIT_MS } = await import("../../facilitator/src/chain.js");
    expect(SETTLE_CLIENT_TIMEOUT_MS).toBeGreaterThanOrEqual(RECEIPT_WAIT_MS * 3);
    expect(SETTLE_CLIENT_TIMEOUT_MS).toBeGreaterThan(90_000); // the stock default that F3 hit
  });

  it("/health publishes only the salt commitment", async () => {
    const h = await (await fetch(`${sellerUrl}/health`)).json();
    expect(h.cheatSaltCommitment).toBe(keccak256(SALT));
    expect(JSON.stringify(h)).not.toContain(SALT.slice(2));
  });

  it("payerOf decodes (from, nonce, to) from a payment header and rejects junk", () => {
    expect(payerOf("not-base64-json")).toBeUndefined();
    const hdr = Buffer.from(JSON.stringify({ x402Version: 2, payload: { authorization: { from: buyer.address, to: VAULT, nonce: "0x" + "AB".repeat(32) } } })).toString("base64");
    expect(payerOf(hdr)).toEqual({ from: buyer.address, to: VAULT, nonce: "0x" + "ab".repeat(32) });
  });
});

// ---- night-2 review: one response per payment authorization (N2-H1), store robustness (N2-L1) ----
describe("N2-H1: one payment header on several requests", () => {
  const servers: { close: () => void }[] = [];
  const listen = (app: express.Express) =>
    new Promise<string>((ok) => {
      const s = app.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
      servers.push(s);
    });
  afterAll(() => servers.forEach((s) => s.close()));
  const signer = privateKeyToAccount(generatePrivateKey());

  /** A stub facilitator that mirrors the F1 in-flight sharing: concurrent settles of one authorization share one tx. */
  async function stubFacilitator() {
    const inflight = new Map<string, Promise<unknown>>();
    const stats = { txs: 0 };
    const fac = express();
    fac.use(express.json());
    fac.get("/supported", (_q, r) => void r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:421614" }], extensions: [], signers: {} }));
    fac.post("/verify", (q, r) => void r.json({ isValid: true, payer: q.body.paymentPayload.payload.authorization.from }));
    fac.post("/settle", async (q, r) => {
      const a = q.body.paymentPayload.payload.authorization;
      const k = `${a.from}:${a.nonce}`.toLowerCase();
      let p = inflight.get(k);
      if (!p) {
        stats.txs++;
        p = new Promise((ok) => setTimeout(() => ok({ success: true, transaction: "0x" + "77".repeat(32), network: "eip155:421614", payer: a.from }), 150));
        inflight.set(k, p);
      }
      r.json(await p);
    });
    return { url: await listen(fac), stats };
  }
  async function seller(facUrl: string, store: SellerStore, logs: string[] = []) {
    const answers = new AnswerBook(join(store.responsesDir, "..", "cache.json"), "Sage Research API", async (it) => ({ answer: `Stub answer about ${it.standard} that is long enough to pass.`, model: "stub" }));
    return listen(
      createSellerApp({
        network: "unit",
        chainId: 421614,
        vault: VAULT,
        sellerName: "Sage Research API",
        signer: { address: signer.address, signTypedData: (td) => signer.signTypedData(td) },
        facilitatorUrl: facUrl,
        pool,
        answers,
        store,
        cheatRate: 0.4,
        cheatSalt: SALT,
        saleOf: async () => ({ epoch: 1n, index: 0n }),
        log: (m) => logs.push(m),
      }),
    );
  }
  /** Pays `first` with the stock client and replays the same payment header on `others` at the same moment. */
  async function replay(sellerUrl: string, first: string, others: string[]) {
    const buyer = privateKeyToAccount(generatePrivateKey());
    const client = new x402Client();
    registerExactEvmScheme(client, { signer: buyer });
    let copies: Promise<Response>[] | undefined;
    const spy: typeof fetch = async (input, init) => {
      const req = new Request(input as RequestInfo, init);
      if ((req.headers.get("payment-signature") || req.headers.get("x-payment")) && !copies) copies = others.map((q) => fetch(`${sellerUrl}/answer?q=${q}`, { headers: req.headers }));
      return fetch(req);
    };
    const r1 = await wrapFetchWithPayment(spy, client)(`${sellerUrl}/answer?q=${first}`);
    const all = [r1, ...(await Promise.all(copies!))];
    const out = [];
    for (const r of all) {
      const body = new Uint8Array(await r.arrayBuffer());
      const sig = r.headers.get(H.receipt) as Hex | null;
      const nonce = r.headers.get(H.nonce) as Hex | null;
      const hash = keccak256(body);
      const signed = sig && nonce ? (await recoverReceiptSigner({ chainId: 421614, vault: VAULT, buyer: buyer.address, nonce, responseHash: hash }, sig)) === signer.address : false;
      out.push({ status: r.status, hash, sig, signed });
    }
    return { buyer, out };
  }

  it("another question with the same authorization is refused (409, no receipt): no two receipts with different hashes", async () => {
    const fac = await stubFacilitator();
    const store = new SellerStore("unit", mkdtempSync(join(tmpdir(), "seller-n2-")));
    const url = await seller(fac.url, store);
    const { out } = await replay(url, "erc20-decimals", ["erc20-zero-transfer"]);
    const receipts = out.filter((o) => o.signed);
    expect(new Set(receipts.map((o) => o.hash)).size).toBeLessThanOrEqual(1);
    expect(out.map((o) => o.status).sort()).toEqual([200, 409]);
    expect(out.find((o) => o.status === 409)!.sig).toBeNull();
    expect(fac.stats.txs).toBe(1);
  });

  it("the same question twice gets the identical bytes and receipt", async () => {
    const fac = await stubFacilitator();
    const store = new SellerStore("unit", mkdtempSync(join(tmpdir(), "seller-n2-")));
    const url = await seller(fac.url, store);
    const { out } = await replay(url, "erc20-decimals", ["erc20-decimals", "erc20-decimals"]);
    for (const o of out) expect(o).toMatchObject({ status: 200, signed: true, hash: out[0].hash, sig: out[0].sig });
  });

  it("an authorization already in the store (earlier run) is bound to its question after a restart", async () => {
    const fac = await stubFacilitator();
    const store = new SellerStore("unit", mkdtempSync(join(tmpdir(), "seller-n2-")));
    const url1 = await seller(fac.url, store);
    const buyer = privateKeyToAccount(generatePrivateKey());
    const client = new x402Client();
    registerExactEvmScheme(client, { signer: buyer });
    let header: Headers | undefined;
    const spy: typeof fetch = async (input, init) => {
      const req = new Request(input as RequestInfo, init);
      if (req.headers.get("payment-signature") || req.headers.get("x-payment")) header = req.headers;
      return fetch(req);
    };
    const r1 = await wrapFetchWithPayment(spy, client)(`${url1}/answer?q=erc20-decimals`);
    expect(r1.status).toBe(200);
    const sig1 = r1.headers.get(H.receipt);
    await new Promise((r) => setTimeout(r, 50));
    const url2 = await seller(fac.url, store); // a fresh process over the same store
    const other = await fetch(`${url2}/answer?q=erc20-zero-transfer`, { headers: header });
    expect(other.status).toBe(409);
    expect(other.headers.get(H.receipt)).toBeNull();
    const same = await fetch(`${url2}/answer?q=erc20-decimals`, { headers: header });
    expect(same.status).toBe(200);
    expect(same.headers.get(H.receipt)).toBe(sig1);
  });
});

describe("N2-L1: store robustness", () => {
  it("records() skips a malformed (partial) line instead of throwing; the next append starts on a fresh line", async () => {
    const { appendFileSync, readFileSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "seller-n2-"));
    const s = new SellerStore("unit", dir);
    const base = { v: 1, network: "unit", chainId: 421614, vault: VAULT, signer: VAULT, epoch: "1", saleIndex: "0", responseHash: ("0x" + "11".repeat(32)) as Hex, responseFile: "x", receiptSig: "0x", mode: "honest", questionId: "q", answerOrigin: "stub", settleTx: null, servedAt: "t" } as const;
    s.append({ ...base, from: VAULT, nonce: ("0x" + "01".repeat(32)) as Hex });
    appendFileSync(s.file, '{"v":1,"network":"unit","from":"0x12'); // a write cut short by ENOSPC
    s.append({ ...base, from: VAULT, nonce: ("0x" + "02".repeat(32)) as Hex });
    const rows = s.records();
    expect(rows.map((r) => r.nonce)).toEqual(["0x" + "01".repeat(32), "0x" + "02".repeat(32)]);
    expect(s.skipped).toHaveLength(1);
    expect(readFileSync(s.file, "utf8").split("\n").filter(Boolean)).toHaveLength(3);
  });

  it("a store write error after a sale is logged, not an unhandled rejection; the seller keeps serving", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seller-n2-"));
    class FullDisk extends SellerStore {
      override append(): void {
        throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
      }
    }
    const store = new FullDisk("unit", dir);
    const fac = express();
    fac.use(express.json());
    fac.get("/supported", (_q, r) => void r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:421614" }], extensions: [], signers: {} }));
    fac.post("/verify", (q, r) => void r.json({ isValid: true, payer: q.body.paymentPayload.payload.authorization.from }));
    fac.post("/settle", (q, r) => void r.json({ success: true, transaction: "0x" + "77".repeat(32), network: "eip155:421614", payer: q.body.paymentPayload.payload.authorization.from }));
    const servers: { close: () => void }[] = [];
    const listen = (app: express.Express) =>
      new Promise<string>((ok) => {
        const s = app.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
        servers.push(s);
      });
    const logs: string[] = [];
    const signer = privateKeyToAccount(generatePrivateKey());
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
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
          cheatRate: 0,
          cheatSalt: SALT,
          saleOf: async () => ({ epoch: 1n, index: 0n }),
          log: (m) => logs.push(m),
        }),
      );
      const buyer = privateKeyToAccount(generatePrivateKey());
      const client = new x402Client();
      registerExactEvmScheme(client, { signer: buyer });
      const pay = wrapFetchWithPayment(fetch, client);
      expect((await pay(`${url}/answer?q=erc20-decimals`)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect((await pay(`${url}/answer?q=erc20-zero-transfer`)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
      // final audit: each paid request tries the pre-settle record and the served record
      expect(logs.filter((l) => l.includes("STORE WRITE FAILED"))).toHaveLength(4);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      servers.forEach((s) => s.close());
    }
  });
});
