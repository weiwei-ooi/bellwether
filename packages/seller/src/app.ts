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
import { cheatKindFor, cheatSaltCommitment, DEFAULT_CHEAT_MIX, modeFor, type CheatKind, type CheatMix, type Mode } from "./cheat.js";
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
  /** How cheats are made (CHEAT_MODE / CHEAT_FALSE_SHARE); default: every cheat is a misattribution. */
  cheatMix?: CheatMix;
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

/** The section a sale cites: the wrong one for a misattribution cheat, else the correct one (an honest answer, or a
 *  false claim, which cites the right section and states something it contradicts). */
export const citedSection = (item: PoolItem, mode: Mode, kind: CheatKind = "misattribution") => (mode === "cheat" && kind === "misattribution" ? item.wrong : item.correct);

/** The response for one sale: canonical bytes, hash, and the cited excerpt. Pure given the answer. The format is
 *  the same for every mode and kind. */
export function composeResponse(item: PoolItem, mode: Mode, answer: string, sellerName: string, kind: CheatKind = "misattribution") {
  const src = citedSection(item, mode, kind);
  const doc = buildResponse({ seller: sellerName, question: item.question, answer, citation: { title: src.title, url: src.url } });
  const json = serializeResponse(doc);
  return { json, bytes: new TextEncoder().encode(json), responseHash: hashBytes(json), excerpt: excerptOf(src) };
}

export function createSellerApp(cfg: SellerConfig) {
  const log = cfg.log ?? console.log;
  const cheatMix = cfg.cheatMix ?? DEFAULT_CHEAT_MIX;
  if (cheatMix.mode === "mix") {
    const missing = [...cfg.pool.values()].filter((it) => !it.falseClaim).map((it) => it.id);
    if (missing.length) throw new Error(`CHEAT_MODE=mix needs a false claim for every pool question; missing: ${missing.join(", ")}`);
  }
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");

  app.get("/health", (_req, res) => {
    // The disclosed demo settings only; the mode and kind of each sale stay in the (private) store.
    res.json({ ok: true, seller: cfg.sellerName, vault: cfg.vault, network: cfg.network, cheatRate: cfg.cheatRate, cheatMix, cheatSaltCommitment: cheatSaltCommitment(cfg.cheatSalt), cachedAnswers: cfg.answers.size() });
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

  // N2-H1: one response per payment authorization. The x402 middleware does not bind the payment to the URL, and
  // an EIP-3009 authorization passes /verify until its tx mines, so one header can reach this handler on several
  // concurrent requests (and the facilitator may settle them as one sale). If each composed and signed its own
  // answer, the buyer would hold two signer Receipts for one (from, nonce) with different hashes, and
  // proveEquivocation would rule the whole epoch fully liable. So the first request for an authorization fixes
  // its question and response: a request with the same authorization and question gets the identical bytes and
  // receipt, and one with another question is refused (409, no receipt). Records already in the store (an earlier
  // run of this process) are honoured the same way.
  type Composed = { questionId: string; mode: Mode; cheatKind?: CheatKind; answerOrigin: string; responseHash: Hex; responseFile: string; receiptSig: Hex; bytes: Uint8Array };
  const byAuth = new Map<string, { questionId: string; p: Promise<Composed> }>();
  const authKey = (from: Address, nonce: Hex) => `${from}:${nonce}`.toLowerCase();
  let stored: Map<string, StoreRecord> | null = null;
  const storedRecord = (k: string): StoreRecord | undefined => {
    if (!stored) {
      stored = new Map();
      for (const r of cfg.store.records()) {
        const kk = authKey(r.from, r.nonce);
        const had = stored.get(kk);
        if (!had || (had.served === false && r.served !== false)) stored.set(kk, r);
      }
    }
    return stored.get(k);
  };
  /** The one response of an authorization: the cached one, or a new one fixed to `item` (synchronously). */
  function responseFor(payer: { from: Address; nonce: Hex }, item: PoolItem): { questionId: string; p: Promise<Composed> } {
    const k = authKey(payer.from, payer.nonce);
    const had = byAuth.get(k);
    if (had) return had;
    const old = storedRecord(k);
    const entry = old
      ? {
          questionId: old.questionId,
          p: Promise.resolve().then((): Composed => ({ ...old, bytes: cfg.store.responseBytes(old) })),
        }
      : {
          questionId: item.id,
          p: (async (): Promise<Composed> => {
            const mode = modeFor(payer.from, payer.nonce, cfg.cheatRate, cfg.cheatSalt);
            const cheatKind = mode === "cheat" ? cheatKindFor(payer.from, payer.nonce, cheatMix, cfg.cheatSalt) : undefined;
            const ans = await cfg.answers.get(item, mode, cheatKind);
            const r = composeResponse(item, mode, ans.answer, cfg.sellerName, cheatKind);
            const receiptSig = await signReceipt(cfg.signer, { chainId: cfg.chainId, vault: cfg.vault, buyer: payer.from, nonce: payer.nonce, responseHash: r.responseHash });
            const responseFile = cfg.store.writeResponse(r.bytes, r.responseHash);
            return { questionId: item.id, mode, cheatKind, answerOrigin: ans.origin, responseHash: r.responseHash, responseFile, receiptSig, bytes: r.bytes };
          })(),
        };
    byAuth.set(k, entry);
    // A failed composition (model down) signed nothing: forget it so the buyer can retry with this authorization.
    entry.p.catch(() => {
      if (byAuth.get(k) === entry) byAuth.delete(k);
    });
    return entry;
  }

  app.get("/answer", async (req, res) => {
    const item = cfg.pool.get(String(req.query.q))!;
    const payer = payerOf(req.header("payment-signature") ?? req.header("x-payment"));
    if (!payer) return void res.status(400).json({ error: "no EIP-3009 authorization in the payment header" });
    if (payer.to !== getAddress(cfg.vault)) return void res.status(400).json({ error: "payment is not to this seller's vault" });
    const entry = responseFor(payer, item);
    if (entry.questionId !== item.id) {
      log(`[answer] ${payer.from} ${payer.nonce}: authorization already used for ${entry.questionId}, refused for ${item.id}`);
      return void res.status(409).json({ error: `this payment authorization was already used for question ${entry.questionId}; sign a new payment for another question` });
    }
    try {
      const r = await entry.p;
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
        responseFile: r.responseFile,
        receiptSig: r.receiptSig,
        mode: r.mode,
        ...(r.cheatKind ? { cheatKind: r.cheatKind } : {}),
        questionId: item.id,
        answerOrigin: r.answerOrigin,
        settleTx: null,
        servedAt: "",
      };
      // Final audit: persist BEFORE settlement. The x402 middleware settles after this handler returns, and the
      // facilitator is another process: if this seller dies (kill, OOM, restart) while a settle is in flight, the
      // sale still lands on chain. Without a record it could never be committed or disclosed and would count as
      // liable if sampled. So an unserved record (F3 shape, which the keeper accepts and ranks below a served
      // record of the same (from, nonce)) is appended synchronously now, and the served record follows on finish.
      const pending: StoreRecord = { ...rec, served: false, servedAt: new Date().toISOString() };
      let pendingOk = false;
      try {
        cfg.store.append(pending);
        pendingOk = true;
      } catch (e) {
        log(`[answer] STORE WRITE FAILED for ${rec.from} ${rec.nonce} (${rec.questionId}, hash ${rec.responseHash}, before settle): ${(e as Error).message}`);
      }
      // The x402 middleware sends 200 only after a successful settle. Any other status here (verify already
      // passed) may still be a settlement that lands later (facilitator timeout, settlement_pending): the
      // unserved record above covers that Sale (F3). Final audit: a buyer that disconnects mid-settle gives
      // 'close' and never 'finish', so both events lead here, once.
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (res.statusCode !== 200 || !res.writableFinished) {
          log(`[answer] ${payer.from} ${payer.nonce} not served (status ${res.statusCode}${res.writableFinished ? "" : ", connection closed first"}); kept as an unserved record`);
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
    // N2-L1: record() runs detached (void) after the response went out; a store write error (ENOSPC, EIO) must
    // not become an unhandled rejection that kills the seller for every later buyer.
    try {
      cfg.store.append(rec);
    } catch (e) {
      log(`[answer] STORE WRITE FAILED for ${rec.from} ${rec.nonce} (${rec.questionId}, hash ${rec.responseHash}): ${(e as Error).message}`);
      return;
    }
    if (rec.served === false) return log(`[answer] unserved record ${rec.questionId} ${rec.from} ${rec.nonce} epoch ${rec.epoch} sale ${rec.saleIndex}`);
    log(`[answer] served ${rec.questionId} (${rec.mode}${rec.cheatKind ? `/${rec.cheatKind}` : ""}) to ${rec.from} epoch ${rec.epoch} sale ${rec.saleIndex} hash ${rec.responseHash}`);
  }

  return app;
}
