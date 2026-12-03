// Test double of the Sage Research API: same routes and headers as packages/seller, served through the stock
// @x402/express paymentMiddleware with a stub facilitator (verifies the EIP-3009 signature locally; settle is a
// callback, so a fork test can run vault.settleX402 for real). Not used outside tests.
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import { getAddress, isAddressEqual, verifyTypedData, type Address, type Hex, type LocalAccount } from "viem";
import { buildResponse, hashBytes, serializeResponse } from "../../showcase/src/format.js";
import { RECEIPT_TYPES, receiptDomain } from "../src/receipt.js";

export type MockAnswer = { question: string; answer: string; citation: { title: string; url: string } };

export type Authorization = { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex };

export type MockSellerOpts = {
  vault: Address;
  usdc: Address;
  signer: LocalAccount; // receipt key
  chainId?: number;
  answers: Record<string, MockAnswer>;
  /** Settles a verified payment (default: pretend). Return the tx hash. */
  settle?: (auth: Authorization, signature: Hex) => Promise<Hex>;
  /** Tamper hooks for negative tests. */
  port?: number;
  tamper?: { body?: (s: string) => string; hash?: (h: Hex) => Hex; sig?: (s: Hex) => Hex; vault?: Address };
};

const TWA = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export async function startMockSeller(o: MockSellerOpts): Promise<{ url: string; served: { from: Address; nonce: Hex; questionId: string }[]; close: () => Promise<void> }> {
  const chainId = o.chainId ?? 421614;
  const network = `eip155:${chainId}` as const;
  const served: { from: Address; nonce: Hex; questionId: string }[] = [];

  const facilitator: FacilitatorClient = {
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: "exact", network }], extensions: [], signers: {} };
    },
    async verify(p, r) {
      const { authorization: a, signature } = p.payload as { authorization: Authorization; signature: Hex };
      const ok =
        isAddressEqual(getAddress(a.to), getAddress(r.payTo)) &&
        a.value === r.amount &&
        (await verifyTypedData({
          address: a.from,
          domain: { name: "USD Coin", version: "2", chainId, verifyingContract: o.usdc },
          types: TWA,
          primaryType: "TransferWithAuthorization",
          message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
          signature,
        }));
      return ok ? { isValid: true, payer: a.from } : { isValid: false, invalidReason: "invalid_signature", payer: a.from };
    },
    async settle(p) {
      const { authorization: a, signature } = p.payload as { authorization: Authorization; signature: Hex };
      const tx = o.settle ? await o.settle(a, signature) : (`0x${"ab".repeat(32)}` as Hex);
      return { success: true, transaction: tx, network, payer: a.from };
    },
  };
  const server = new x402ResourceServer(facilitator).register(network, new ExactEvmScheme());

  const app = express();
  app.get("/questions", (_req, res) => {
    res.json(Object.entries(o.answers).map(([id, a]) => ({ id, question: a.question })));
  });
  app.use(
    paymentMiddleware(
      { "GET /answer": { accepts: { scheme: "exact", price: "$0.02", network, payTo: o.vault, maxTimeoutSeconds: 120 }, description: "answer", mimeType: "application/json" } },
      server,
    ),
  );
  app.get("/answer", async (req, res) => {
    const id = String(req.query.q ?? "");
    const a = o.answers[id];
    if (!a) {
      res.status(404).json({ error: "unknown question" });
      return;
    }
    const hdr = req.header("PAYMENT-SIGNATURE") ?? req.header("X-PAYMENT");
    const { authorization: auth } = decodePaymentSignatureHeader(hdr!).payload as { authorization: Authorization };
    let body = serializeResponse(buildResponse({ question: a.question, answer: a.answer, citation: a.citation }));
    const responseHash = hashBytes(body);
    let sig = await o.signer.signTypedData({
      domain: receiptDomain(chainId, o.vault),
      types: RECEIPT_TYPES,
      primaryType: "Receipt",
      message: { vault: o.vault, buyer: getAddress(auth.from), nonce: auth.nonce, responseHash },
    });
    if (o.tamper?.body) body = o.tamper.body(body);
    if (o.tamper?.sig) sig = o.tamper.sig(sig);
    served.push({ from: getAddress(auth.from), nonce: auth.nonce, questionId: id });
    res.setHeader("X-Bellwether-Receipt", sig);
    res.setHeader("X-Bellwether-Response-Hash", o.tamper?.hash ? o.tamper.hash(responseHash) : responseHash);
    res.setHeader("X-Bellwether-Vault", o.tamper?.vault ?? o.vault);
    res.setHeader("X-Bellwether-Nonce", auth.nonce);
    res.type("application/json").send(body);
  });
  const http: Server = await new Promise((resolve, reject) => {
    const s = app.listen(o.port ?? 0, "127.0.0.1", () => resolve(s));
    s.once("error", reject);
  });
  const port = (http.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, served, close: () => new Promise((r) => http.close(() => r())) };
}
