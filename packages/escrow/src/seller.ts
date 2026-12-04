// Escrow seller route (port 4032): "Sage Research API (escrow)". Same question pool, answers, cheat draw, response
// format and EIP-712 Receipt as the exact-rail seller (packages/seller, imported read-only), but the x402 offer is
// auth-capture with Diogo's escrow and our BellwetherEscrowOperator as the custom capture authorizer. The buyer's
// money goes into escrow under the operator; payTo (the escrow receiver) is the seller's payout address, which
// only ever receives the court-ruled share by `capture`. The receipt binds (escrowVault, payer, paymentHash,
// responseHash), so the vault's nonce, the receipt's nonce and the case file's nonce are all the payment hash.
import { decodePaymentResponseHeader } from "@x402/core/http";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import express from "express";
import { getAddress, zeroAddress, type Address, type Hex } from "viem";
import { composeResponse } from "../../seller/src/app.js";
import type { AnswerBook } from "../../seller/src/answers.js";
import { cheatKindFor, cheatSaltCommitment, DEFAULT_CHEAT_MIX, modeFor, type CheatKind, type CheatMix, type Mode } from "../../seller/src/cheat.js";
import type { PoolItem } from "../../seller/src/pool.js";
import { signReceipt, type TypedDataSigner } from "../../seller/src/receipt.js";
import type { SellerStore, StoreRecord } from "../../seller/src/store.js";
import { COLLECTOR, DEADLINE_MARGIN_SECONDS, ESCROW, MAX_TIMEOUT_SECONDS, NETWORK, USDC, USDC_NAME, USDC_VERSION } from "./config.js";
import { paymentInfoFromHeader, paymentInfoFromPayload } from "./paymentInfo.js";
import { AuthCaptureServerScheme } from "./x402.js";

export const SETTLE_CLIENT_TIMEOUT_MS = 300_000;
export const H = {
  receipt: "X-Bellwether-Receipt",
  hash: "X-Bellwether-Response-Hash",
  vault: "X-Bellwether-Vault",
  nonce: "X-Bellwether-Nonce",
  buyer: "X-Bellwether-Buyer",
  operator: "X-Bellwether-Escrow-Operator",
} as const;

export type EscrowSellerConfig = {
  network: string;
  chainId: number;
  /** BellwetherEscrowVault: the receipt's verifyingContract and the vault the keeper commits to. */
  vault: Address;
  operator: Address;
  /** Escrow receiver (the vault's seller address). */
  payTo: Address;
  price: bigint;
  /** operator.minHold(): the relative deadlines are minHold + DEADLINE_MARGIN_SECONDS. */
  minHold: bigint;
  sellerName: string;
  signer: TypedDataSigner;
  facilitatorUrl: string;
  pool: Map<string, PoolItem>;
  answers: AnswerBook;
  store: SellerStore;
  cheatRate: number;
  cheatMix?: CheatMix;
  cheatSalt: Hex;
  saleOf: (from: Address, paymentHash: Hex) => Promise<{ epoch: bigint; index: bigint } | null>;
  log?: (m: string) => void;
};

/** The auth-capture `extra` of the route (spec §5.3): custom operator, escrow flow, deferred capture (written out:
 *  the default "sync" would strand the payment), collect-only, no fees, relative deadlines inside the operator's
 *  accepted window. */
export function routeExtra(cfg: Pick<EscrowSellerConfig, "operator" | "minHold">) {
  const deadline = Number(cfg.minHold) + DEADLINE_MARGIN_SECONDS;
  return {
    name: USDC_NAME,
    version: USDC_VERSION,
    authCaptureEscrow: ESCROW,
    captureAuthorizer: getAddress(cfg.operator),
    operatorType: "custom",
    paymentFlow: "escrow",
    captureMode: "deferred",
    assetTransferMethod: "eip3009",
    receiverAuthorizer: zeroAddress,
    captureDeadlineSeconds: deadline,
    refundDeadlineSeconds: deadline,
    feeRecipient: zeroAddress,
    minFeeBps: 0,
    maxFeeBps: 0,
  };
}

export function createEscrowSellerApp(cfg: EscrowSellerConfig) {
  const log = cfg.log ?? console.log;
  const cheatMix = cfg.cheatMix ?? DEFAULT_CHEAT_MIX;
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");

  app.get("/health", (_req, res) => {
    res.json({ ok: true, rail: "escrow", seller: cfg.sellerName, vault: cfg.vault, operator: cfg.operator, escrow: ESCROW, collector: COLLECTOR, cheatRate: cfg.cheatRate, cheatMix, cheatSaltCommitment: cheatSaltCommitment(cfg.cheatSalt) });
  });
  app.get("/questions", (_req, res) => {
    res.json({ seller: cfg.sellerName, vault: cfg.vault, rail: "escrow", price: cfg.price.toString(), questions: [...cfg.pool.values()].map((it) => ({ id: it.id, standard: it.standard, question: it.question })) });
  });
  app.get("/answer", (req, res, next) => {
    const q = req.query.q;
    if (typeof q !== "string" || !cfg.pool.has(q)) return void res.status(400).json({ error: "unknown question id; see GET /questions" });
    next();
  });

  // N2-H1: one response per payment (paymentHash); a second question on the same payment is refused.
  type Composed = { questionId: string; mode: Mode; cheatKind?: CheatKind; answerOrigin: string; responseHash: Hex; responseFile: string; receiptSig: Hex; bytes: Uint8Array };
  const byPayment = new Map<string, { questionId: string; p: Promise<Composed> }>();
  /** Audit round 2: the unserved record appended before settlement, per payment hash (lower case). */
  const preRecorded = new Map<string, StoreRecord>();
  function responseFor(payer: Address, h: Hex, item: PoolItem) {
    const k = h.toLowerCase();
    const have = byPayment.get(k);
    if (have) return have;
    const mode = modeFor(payer, h, cfg.cheatRate, cfg.cheatSalt);
    const cheatKind = mode === "cheat" ? cheatKindFor(payer, h, cheatMix, cfg.cheatSalt) : undefined;
    const entry = {
      questionId: item.id,
      p: (async (): Promise<Composed> => {
        const ans = await cfg.answers.get(item, mode, cheatKind);
        const r = composeResponse(item, mode, ans.answer, cfg.sellerName, cheatKind);
        const receiptSig = await signReceipt(cfg.signer, { chainId: cfg.chainId, vault: cfg.vault, buyer: payer, nonce: h, responseHash: r.responseHash });
        const responseFile = cfg.store.writeResponse(r.bytes, r.responseHash);
        return { questionId: item.id, mode, cheatKind, answerOrigin: ans.origin, responseHash: r.responseHash, responseFile, receiptSig, bytes: r.bytes };
      })(),
    };
    byPayment.set(k, entry);
    entry.p.catch(() => {
      if (byPayment.get(k) === entry) byPayment.delete(k);
    });
    return entry;
  }
  const recordOf = (payer: Address, h: Hex, r: Composed): StoreRecord => ({
    v: 1,
    network: cfg.network,
    chainId: cfg.chainId,
    vault: cfg.vault,
    signer: cfg.signer.address,
    from: payer,
    nonce: h,
    epoch: null,
    saleIndex: null,
    responseHash: r.responseHash,
    responseFile: r.responseFile,
    receiptSig: r.receiptSig,
    mode: r.mode,
    ...(r.cheatKind ? { cheatKind: r.cheatKind } : {}),
    questionId: r.questionId,
    answerOrigin: r.answerOrigin,
    settleTx: null,
    servedAt: "",
  });

  // Audit round 2 (escrow ports of final-audit F22/F39). On the x402 "escrow" flow the payment is SETTLED BEFORE
  // the route handler runs (@x402/core settleBeforeHandler): operator.authorize is mined first, then the handler.
  // So the answer and its receipt are composed here, before the x402 middleware, and a failure to compose them is
  // a true "not charged" (nothing has settled yet). The unserved store record is appended by the before-settle
  // hook below, synchronously, before the facilitator relays authorize: a settle that fails after authorize was
  // mined, a buyer who disconnects, or a seller killed mid-settle all leave a record the keeper can commit and
  // disclose (it ranks a served record of the same (from, nonce) above it).
  app.get("/answer", async (req, res, next) => {
    const pi = paymentInfoFromHeader(req.header("payment-signature") ?? req.header("x-payment"), cfg.chainId, ESCROW);
    if (!pi || pi.info.operator !== getAddress(cfg.operator) || pi.info.receiver !== getAddress(cfg.payTo)) return next(); // the x402 middleware answers
    const item = cfg.pool.get(String(req.query.q))!;
    const entry = responseFor(pi.info.payer, pi.hash, item);
    if (entry.questionId !== item.id) return void res.status(409).json({ error: `this payment was already used for question ${entry.questionId}` });
    try {
      await entry.p;
    } catch (e) {
      log(`[escrow-answer] error for ${pi.info.payer} before settlement: ${(e as Error).message}`);
      return void res.status(503).json({ error: "answer unavailable, not charged (nothing was settled)" });
    }
    next();
  });

  const scheme = new AuthCaptureServerScheme({ collectOnlyRoutes: true });
  const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: cfg.facilitatorUrl, timeoutMs: SETTLE_CLIENT_TIMEOUT_MS })).register(NETWORK, scheme as never);
  server.onBeforeSettle(async (ctx: { paymentPayload: unknown }) => {
    const pi = paymentInfoFromPayload(ctx.paymentPayload, cfg.chainId, ESCROW);
    if (!pi) return { abort: true, reason: "bellwether_unrecognized_payment", message: "not an auth-capture payment this seller can record" };
    const k = pi.hash.toLowerCase();
    if (preRecorded.has(k)) return undefined; // already recorded (the after-handler phase of the same payment)
    const entry = byPayment.get(k);
    if (!entry) return { abort: true, reason: "bellwether_no_answer_prepared", message: "no answer was prepared for this payment: not settling" };
    let r: Composed;
    try {
      r = await entry.p;
    } catch {
      return { abort: true, reason: "bellwether_answer_unavailable", message: "answer unavailable: not settling" };
    }
    const pending: StoreRecord = { ...recordOf(pi.info.payer, pi.hash, r), served: false, servedAt: new Date().toISOString() };
    try {
      cfg.store.append(pending);
    } catch (e) {
      log(`[escrow-answer] STORE WRITE FAILED before settle for ${pi.info.payer} ${pi.hash}: ${(e as Error).message}; not settling`);
      return { abort: true, reason: "bellwether_store_write_failed", message: "the seller could not record the sale: not settling" };
    }
    preRecorded.set(k, pending);
    return undefined;
  });
  app.use(
    paymentMiddleware(
      {
        "GET /answer": {
          accepts: {
            scheme: "auth-capture",
            network: NETWORK,
            price: { amount: cfg.price.toString(), asset: USDC, extra: routeExtra(cfg) },
            payTo: getAddress(cfg.payTo),
            maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
          },
          description: `${cfg.sellerName}: one cited answer (Bellwether escrow rail: your USDC stays in Kleros x402 escrow until the court rules)`,
          mimeType: "application/json",
        },
      },
      server,
    ),
  );

  app.get("/answer", async (req, res) => {
    const item = cfg.pool.get(String(req.query.q))!;
    const pi = paymentInfoFromHeader(req.header("payment-signature") ?? req.header("x-payment"), cfg.chainId, ESCROW);
    if (!pi) return void res.status(400).json({ error: "no valid auth-capture payment in the payment header" });
    if (pi.info.operator !== getAddress(cfg.operator) || pi.info.receiver !== getAddress(cfg.payTo)) return void res.status(400).json({ error: "payment is not to this seller's escrow operator" });
    const entry = responseFor(pi.info.payer, pi.hash, item);
    if (entry.questionId !== item.id) return void res.status(409).json({ error: `this payment was already used for question ${entry.questionId}` });
    try {
      const r = await entry.p;
      const rec = recordOf(pi.info.payer, pi.hash, r);
      const pendingOk = preRecorded.has(pi.hash.toLowerCase());
      // Record once, on 'finish' or 'close' (a buyer that disconnects gives 'close' and never 'finish'). The
      // unserved record from before the settle already covers the sale; a served record follows only when the
      // response was delivered.
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (res.statusCode !== 200 || !res.writableFinished) {
          log(`[escrow-answer] ${pi.info.payer} ${pi.hash} not served (status ${res.statusCode}${res.writableFinished ? "" : ", connection closed first"}); kept as an unserved record`);
          rec.served = false;
          if (pendingOk) return;
        }
        void record(rec, res.getHeader("PAYMENT-RESPONSE"));
      };
      res.on("finish", finish);
      res.on("close", finish);
      res.setHeader(H.receipt, r.receiptSig);
      res.setHeader(H.hash, r.responseHash);
      res.setHeader(H.vault, cfg.vault);
      res.setHeader(H.nonce, pi.hash);
      res.setHeader(H.buyer, pi.info.payer);
      res.setHeader(H.operator, cfg.operator);
      res.status(200).type("application/json").send(Buffer.from(r.bytes));
    } catch (e) {
      // After settlement (the escrow flow settles first): the payment is HELD in escrow, not uncharged. The
      // unserved record written before the settle covers the sale.
      log(`[escrow-answer] error for ${pi.info.payer} after settlement: ${(e as Error).message}`);
      res.status(503).json({ error: "answer unavailable; your payment is held in escrow and the sale is recorded (the court process covers it)" });
    }
  });

  async function record(rec: StoreRecord, paymentResponse: unknown) {
    try {
      if (typeof paymentResponse === "string") {
        const s = decodePaymentResponseHeader(paymentResponse);
        if (/^0x[0-9a-fA-F]{64}$/.test(s.transaction)) rec.settleTx = s.transaction as Hex;
      }
    } catch {
      /* informational */
    }
    try {
      const s = await cfg.saleOf(rec.from, rec.nonce);
      if (s) {
        rec.epoch = s.epoch.toString();
        rec.saleIndex = s.index.toString();
      }
    } catch (e) {
      log(`[escrow-answer] saleOf read failed: ${(e as Error).message}`);
    }
    rec.servedAt = new Date().toISOString();
    try {
      cfg.store.append(rec);
    } catch (e) {
      log(`[escrow-answer] STORE WRITE FAILED ${rec.from} ${rec.nonce}: ${(e as Error).message}`);
      return;
    }
    log(`[escrow-answer] ${rec.served === false ? "UNSERVED" : "served"} ${rec.questionId} (${rec.mode}) to ${rec.from} epoch ${rec.epoch} sale ${rec.saleIndex} payment ${rec.nonce}`);
  }

  return app;
}
