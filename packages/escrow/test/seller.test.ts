// Audit round 2 (docs/security/escrow-review.md, "Round 2"): the escrow seller records every sale whose settlement
// may have landed, and never charges for an answer it cannot give. On the x402 "escrow" flow @x402/core settles
// BEFORE the route handler; these tests run the real seller app, the real @x402/express middleware and the real
// buyer client against a stand-in facilitator (no chain: its /settle plays "operator.authorize was mined").
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { SellerStore } from "../../seller/src/store.js";
import { loadPool } from "../../seller/src/pool.js";
import { escrowPaidFetch } from "../src/buyer.js";
import { CHAIN_ID, ESCROW, NETWORK } from "../src/config.js";
import { createEscrowSellerApp } from "../src/seller.js";

// Fresh ports per test (a pooled keep-alive socket to a closed server would break the next test's first request).
const BASE_PORT = Number(process.env.ESCROW_TEST_SELLER_BASE_PORT ?? 3161);
let nextPort = BASE_PORT;
const payTo = "0x1111111111111111111111111111111111111111" as const;
const operator = "0x2222222222222222222222222222222222222222" as const;
const vault = "0x3333333333333333333333333333333333333333" as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (app: express.Express, port: number) => new Promise<Server>((r) => { const s = app.listen(port, "127.0.0.1", () => r(s)); });

type Fac = { settles: number; settleMs: number; settleOk: boolean; onSettle?: () => void };

async function setup(o: { settleMs?: number; settleOk?: boolean; generatorFails?: boolean } = {}) {
  const FAC_PORT = nextPort++;
  const SELLER_PORT = nextPort++;
  const fac: Fac = { settles: 0, settleMs: o.settleMs ?? 50, settleOk: o.settleOk ?? true };
  const f = express();
  f.use(express.json({ limit: "2mb" }));
  f.get("/supported", (_q, s) => void s.json({ kinds: [{ x402Version: 2, scheme: "auth-capture", network: NETWORK, extra: { captureAuthorizer: operator, authCaptureEscrow: ESCROW } }], extensions: [], signers: {} }));
  f.post("/verify", (q, s) => void s.json({ isValid: true, payer: q.body?.paymentPayload?.payload?.authorization?.from }));
  f.post("/settle", async (_q, s) => {
    fac.settles++;
    fac.onSettle?.();
    await sleep(fac.settleMs); // operator.authorize relayed and MINED during this wait
    if (fac.settleOk) s.json({ success: true, transaction: `0x${"ab".repeat(32)}`, network: NETWORK });
    else s.json({ success: false, errorReason: "invalid_auth_capture_evm_simulation_failed", transaction: `0x${"cd".repeat(32)}`, network: NETWORK });
  });
  const facSrv = await listen(f, FAC_PORT);
  const dir = mkdtempSync(join(tmpdir(), "escrow-seller-test-"));
  const store = new SellerStore("escrow-test", dir);
  const signer = privateKeyToAccount(generatePrivateKey());
  const pool = loadPool();
  const qid = [...pool.keys()][0];
  const logs: string[] = [];
  const app = createEscrowSellerApp({
    network: "escrow-test",
    chainId: CHAIN_ID,
    vault,
    operator,
    payTo,
    price: 20000n,
    minHold: 86400n,
    sellerName: "t",
    signer: { address: signer.address, signTypedData: (td) => signer.signTypedData(td as never) },
    facilitatorUrl: `http://127.0.0.1:${FAC_PORT}`,
    pool,
    answers: {
      get: async () => {
        if (o.generatorFails) throw new Error("Anthropic 529 (simulated)");
        return { answer: "an answer", origin: "llm", model: "test", at: "" };
      },
    } as never,
    store,
    cheatRate: 0,
    cheatSalt: `0x${"00".repeat(32)}`,
    saleOf: async () => ({ epoch: 0n, index: 0n }),
    log: (m) => logs.push(m),
  });
  const sellerSrv = await listen(app as never, SELLER_PORT);
  const buyer = privateKeyToAccount(generatePrivateKey());
  const target = { sellerUrl: `http://127.0.0.1:${SELLER_PORT}`, chainId: CHAIN_ID, vault, operator, payTo, signer: signer.address, price: 20000n, minHold: 86400n, maxHold: 30n * 86400n };
  const { fetch: pay } = escrowPaidFetch(buyer as never, target);
  const close = () => {
    facSrv.close();
    sellerSrv.close();
    sellerSrv.closeAllConnections?.();
    facSrv.closeAllConnections?.();
  };
  const mine = () => store.records().filter((r) => r.from.toLowerCase() === buyer.address.toLowerCase());
  return { fac, store, buyer, pay, url: `${target.sellerUrl}/answer?q=${qid}`, close, mine, logs };
}

describe("escrow seller: a record exists for every sale whose settlement may have landed (audit round 2)", () => {
  let done: (() => void)[] = [];
  afterEach(() => {
    done.forEach((c) => c());
    done = [];
  });

  it("the unserved record is on disk BEFORE the facilitator relays authorize (seller killed mid-settle)", async () => {
    const t = await setup({ settleMs: 300 });
    done.push(t.close);
    let atSettle = -1;
    t.fac.onSettle = () => (atSettle = t.mine().length);
    const res = await t.pay(t.url);
    expect(res.status).toBe(200);
    expect(atSettle).toBe(1); // on disk while the settle was in flight
    await sleep(100);
    const recs = t.mine();
    expect(recs.some((r) => r.served === false)).toBe(true);
    expect(recs.some((r) => r.served !== false)).toBe(true); // the served record follows on finish
    expect(new Set(recs.map((r) => r.responseHash)).size).toBe(1); // same leaf: the store root does not change
  });

  it("a buyer that disconnects during settlement still leaves a record (no 'finish', only 'close')", { retry: 2 }, async () => {
    const t = await setup({ settleMs: 1000 });
    done.push(t.close);
    const ac = new AbortController();
    t.fac.onSettle = () => setTimeout(() => ac.abort(), 200);
    await expect(t.pay(t.url, { signal: ac.signal })).rejects.toThrow();
    await sleep(1500); // the settle completes: the sale is on chain
    expect(t.fac.settles).toBe(1);
    const recs = t.mine();
    expect(recs.length).toBeGreaterThanOrEqual(1);
    expect(recs.every((r) => r.served === false)).toBe(true);
  });

  it("a settle that fails after authorize was mined (402 to the buyer) still leaves a record", async () => {
    const t = await setup({ settleOk: false });
    done.push(t.close);
    const res = await t.pay(t.url).catch((e: Error) => e);
    if (!(res instanceof Error)) expect(res.status).not.toBe(200);
    expect(t.fac.settles).toBe(1);
    const recs = t.mine();
    expect(recs).toHaveLength(1);
    expect(recs[0].served).toBe(false);
  });

  it("an answer that cannot be generated is refused BEFORE settlement: truly not charged, nothing recorded", async () => {
    const t = await setup({ generatorFails: true });
    done.push(t.close);
    const res = await t.pay(t.url);
    expect(res.status).toBe(503);
    expect(await res.text()).toMatch(/not charged/);
    expect(t.fac.settles).toBe(0);
    expect(t.mine()).toHaveLength(0);
  });
});
