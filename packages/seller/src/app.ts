// "Sage Research API": GET /questions (free), GET /answer?q=<questionId> (x402, $0.02, payTo = the vault).
// The body is the canonical response JSON bytes (packages/showcase/src/format.ts); the headers carry the signed
// EIP-712 Receipt the vault verifies at disclosure. x402 buffers the handler's output and settles before sending,
// so a response is served (and recorded in the store) only if settlement through the vault succeeded.
import { decodePaymentResponseHeader, decodePaymentSignatureHeader } from "@x402/core/http";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import express from "express";
import { getAddress, type Address, type Hex } from "viem";
import { buildResponse, hashBytes, serializeResponse } from "../../showcase/src/format.js";
import type { AnswerBook } from "./answers.js";
import { cheatSaltCommitment, modeFor } from "./cheat.js";
import { excerptOf, type PoolItem } from "./pool.js";
import { signReceipt, type TypedDataSigner } from "./receipt.js";
import type { SellerStore, StoreRecord } from "./store.js";

export const PRICE = "$0.02";
/** The seller's deadline for one facilitator call. It must exceed the facilitator's worst case (verify + simulate
 *  + send with transport retries + RECEIPT_WAIT_MS 60 s in packages/facilitator/src/chain.ts), or the seller gives
 *  up on a settlement that still lands: the buyer is charged with no answer (F3). The stock default is 90 s. */
export const SETTLE_CLIENT_TIMEOUT_MS = 300_000;
export const H = {
  receipt: "X-Bellwether-Receipt",
  hash: "X-Bellwether-Response-Hash",
  vault: "X-Bellwether-Vault",
  nonce: "X-Bellwether-Nonce",
  buyer: "X-Bellwether-Buyer",
} as const;

export type SellerConfig = {
  network: string; // store name: "fork" | "arbitrumSepolia"
  chainId: number;
  vault: Address;
  sellerName: string; // vault.sellerName(); part of the signed bytes
  signer: TypedDataSigner; // the vault's signer key
  facilitatorUrl: string;
  pool: Map<string, PoolItem>;
  answers: AnswerBook;
  store: SellerStore;
  cheatRate: number;
  /** Secret salt of the cheat mode (cheat.ts deriveCheatSalt); never logged, only keccak256(salt) is public. */
  cheatSalt: Hex;
  maxTimeoutSeconds?: number;
  /** vault.saleOf(from, nonce) after settlement; null if unknown. */
  saleOf: (from: Address, nonce: Hex) => Promise<{ epoch: bigint; index: bigint } | null>;
  log?: (m: string) => void;
};

/** (from, nonce) of the EIP-3009 authorization inside the x402 payment header, or undefined. */
export function payerOf(header: string | undefined): { from: Address; nonce: Hex; to: Address } | undefined {
  if (!header) return undefined;
  try {
    const p = decodePaymentSignatureHeader(header);
    const a = (p.payload as { authorization?: { from?: string; to?: string; nonce?: string } }).authorization;
    if (!a || !/^0x[0-9a-fA-F]{40}$/.test(a.from ?? "") || !/^0x[0-9a-fA-F]{40}$/.test(a.to ?? "") || !/^0x[0-9a-fA-F]{64}$/.test(a.nonce ?? "")) return undefined;
    return { from: getAddress(a.from!), to: getAddress(a.to!), nonce: a.nonce!.toLowerCase() as Hex };
  } catch {
    return undefined;
  }
}

/** The response for one sale: canonical bytes, hash, and the cited excerpt. Pure given the answer. */
export function composeResponse(item: PoolItem, mode: "honest" | "cheat", answer: string, sellerName: string) {
  const src = mode === "cheat" ? item.wrong : item.correct;
  const doc = buildResponse({ seller: sellerName, question: item.question, answer, citation: { title: src.title, url: src.url } });
  const json = serializeResponse(doc);
  return { json, bytes: new TextEncoder().encode(json), responseHash: hashBytes(json), excerpt: excerptOf(src) };
}

export function createSellerApp(cfg: SellerConfig) {
  const log = cfg.log ?? console.log;
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");

  app.get("/health", (_req, res) => {
    res.json({ ok: true, seller: cfg.sellerName, vault: cfg.vault, network: cfg.network, cheatRate: cfg.cheatRate, cheatSaltCommitment: cheatSaltCommitment(cfg.cheatSalt), cachedAnswers: cfg.answers.size() });
  });

  app.get("/questions", (_req, res) => {
    res.json({
      seller: cfg.sellerName,
      vault: cfg.vault,
      price: PRICE,
      questions: [...cfg.pool.values()].map((it) => ({ id: it.id, standard: it.standard, question: it.question })),
    });
  });

  // Unknown questions are rejected before any 402, so nobody is asked to pay for a 400.
  app.get("/answer", (req, res, next) => {
    const q = req.query.q;
    if (typeof q !== "string" || !cfg.pool.has(q)) return void res.status(400).json({ error: "unknown question id; see GET /questions" });
    next();
  });

  const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: cfg.facilitatorUrl, timeoutMs: SETTLE_CLIENT_TIMEOUT_MS })).register(`eip155:${cfg.chainId}`, new ExactEvmScheme());
  app.use(
    paymentMiddleware(
      {
        "GET /answer": {
          accepts: { scheme: "exact", price: PRICE, network: `eip155:${cfg.chainId}`, payTo: cfg.vault, maxTimeoutSeconds: cfg.maxTimeoutSeconds ?? 120 },
          description: `${cfg.sellerName}: one cited answer about an Ethereum standard (Bellwether-insured sale)`,
          mimeType: "application/json",
        },
      },
      server,
    ),
  );

  app.get("/answer", async (req, res) => {
    const item = cfg.pool.get(String(req.query.q))!;
    const payer = payerOf(req.header("payment-signature") ?? req.header("x-payment"));
    if (!payer) return void res.status(400).json({ error: "no EIP-3009 authorization in the payment header" });
    if (payer.to !== getAddress(cfg.vault)) return void res.status(400).json({ error: "payment is not to this seller's vault" });
    try {
      const mode = modeFor(payer.from, payer.nonce, cfg.cheatRate, cfg.cheatSalt);
      const ans = await cfg.answers.get(item, mode);
      const r = composeResponse(item, mode, ans.answer, cfg.sellerName);
      const receiptSig = await signReceipt(cfg.signer, { chainId: cfg.chainId, vault: cfg.vault, buyer: payer.from, nonce: payer.nonce, responseHash: r.responseHash });
      const responseFile = cfg.store.writeResponse(r.bytes, r.responseHash);
      const rec: StoreRecord = {
        v: 1,
        network: cfg.network,
        chainId: cfg.chainId,
        vault: cfg.vault,
        signer: cfg.signer.address,
        from: payer.from,
        nonce: payer.nonce,
        epoch: null,
        saleIndex: null,
        responseHash: r.responseHash,
        responseFile,
        receiptSig,
        mode,
        questionId: item.id,
        answerOrigin: ans.origin,
        settleTx: null,
        servedAt: "",
      };
      // The x402 middleware sends 200 only after a successful settle. Any other status here (verify already
      // passed) may still be a settlement that lands later (facilitator timeout, settlement_pending): keep the
      // record, marked served: false, so the keeper can still disclose that Sale if it appears on chain (F3).
      res.on("finish", () => {
        if (res.statusCode !== 200) {
          log(`[answer] ${payer.from} ${payer.nonce} not served (status ${res.statusCode}); kept as an unserved record`);
          rec.served = false;
        }
        void record(rec, res.getHeader("PAYMENT-RESPONSE"));
      });
      res.setHeader(H.receipt, receiptSig);
      res.setHeader(H.hash, r.responseHash);
      res.setHeader(H.vault, cfg.vault);
      res.setHeader(H.nonce, payer.nonce);
      res.setHeader(H.buyer, payer.from);
      res.status(200).type("application/json").send(Buffer.from(r.bytes));
    } catch (e) {
      log(`[answer] error for ${payer.from}: ${(e as Error).message}`);
      res.status(503).json({ error: "answer unavailable, not charged" });
    }
  });

  async function record(rec: StoreRecord, paymentResponse: unknown) {
    try {
      if (typeof paymentResponse === "string") {
        const s = decodePaymentResponseHeader(paymentResponse);
        if (/^0x[0-9a-fA-F]{64}$/.test(s.transaction)) rec.settleTx = s.transaction as Hex;
      }
    } catch {
      /* header is informational */
    }
    try {
      const s = await cfg.saleOf(rec.from, rec.nonce);
      if (s) {
        rec.epoch = s.epoch.toString();
        rec.saleIndex = s.index.toString();
      }
    } catch (e) {
      log(`[answer] saleOf read failed: ${(e as Error).message}`);
    }
    rec.servedAt = new Date().toISOString();
    cfg.store.append(rec);
    if (rec.served === false) return log(`[answer] unserved record ${rec.questionId} ${rec.from} ${rec.nonce} epoch ${rec.epoch} sale ${rec.saleIndex}`);
    log(`[answer] served ${rec.questionId} (${rec.mode}) to ${rec.from} epoch ${rec.epoch} sale ${rec.saleIndex} hash ${rec.responseHash}`);
  }

  return app;
}
