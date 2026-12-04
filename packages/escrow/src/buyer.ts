// Escrow buyer: stock @x402/fetch wrapFetchWithPayment + stock @x402/core x402Client, with the vendored (patched)
// auth-capture client scheme registered. A payment policy pins everything a malicious or misconfigured seller
// could change: only our operator, only Diogo's escrow, only the escrow flow with deferred capture, zero fees,
// exactly `price` of USDC to the expected receiver, and capture deadlines inside the operator's accepted window.
// After paying, the buyer verifies the seller's receipt locally and keeps its PaymentInfo, so it can `reclaim`
// after authorizationExpiry without any Bellwether component, and `openClaim` on the escrow vault.
import { join } from "node:path";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { wrapFetchWithPayment, x402Client, type PaymentRequirements } from "@x402/fetch";
import { getAddress, isAddressEqual, type Address, type Hex } from "viem";
import { recoverReceiptSigner } from "../../seller/src/receipt.js";
import { COLLECTOR, DEADLINE_MARGIN_SECONDS, ESCROW, NETWORK, USDC, writeJson } from "./config.js";
import { paymentInfoFromHeader, toJson, type PaymentInfoJson } from "./paymentInfo.js";
import { AuthCaptureClientScheme, toClientEvmSigner } from "./x402.js";

export type EscrowTarget = {
  sellerUrl: string;
  chainId: number;
  vault: Address; // BellwetherEscrowVault (receipt domain)
  operator: Address;
  payTo: Address; // seller payout (escrow receiver)
  signer: Address; // vault signer (receipt key)
  price: bigint;
  minHold: bigint;
  maxHold: bigint;
};

/** Seconds of slack allowed between the seller's deadline clock and ours (both sides use wall time). */
export const CLOCK_SLACK_SECONDS = 3600;

/** Policy: keep only requirements that match the pinned escrow terms exactly. */
export function escrowOnlyPolicy(t: EscrowTarget, nowSeconds: () => number = () => Math.floor(Date.now() / 1000)) {
  return (_v: number, reqs: PaymentRequirements[]) =>
    reqs.filter((r) => {
      const x = (r.extra ?? {}) as Record<string, unknown>;
      const addrEq = (v: unknown, a: Address) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && isAddressEqual(getAddress(v), a);
      if (r.scheme !== "auth-capture" || r.network !== `eip155:${t.chainId}`) return false;
      if (!addrEq(r.payTo, t.payTo) || !addrEq(r.asset, USDC) || BigInt(r.amount) !== t.price) return false;
      if (!addrEq(x.captureAuthorizer, t.operator) || x.operatorType !== "custom") return false;
      if (!addrEq(x.authCaptureEscrow, ESCROW)) return false;
      if (x.paymentFlow !== "escrow" || x.captureMode !== "deferred") return false;
      if ((x.assetTransferMethod ?? "eip3009") !== "eip3009") return false;
      if (x.minFeeBps !== 0 || x.maxFeeBps !== 0 || !addrEq(x.feeRecipient, "0x0000000000000000000000000000000000000000")) return false;
      if (typeof x.captureDeadline !== "number" || typeof x.refundDeadline !== "number") return false;
      if (x.refundDeadline < x.captureDeadline) return false;
      const now = nowSeconds();
      // The operator accepts [now + minHold, now + maxHold]; refuse anything that would lock our money longer.
      if (x.captureDeadline < now + Number(t.minHold) - CLOCK_SLACK_SECONDS) return false;
      if (x.captureDeadline > now + Number(t.maxHold)) return false;
      if (typeof r.maxTimeoutSeconds !== "number" || r.maxTimeoutSeconds <= 0 || r.maxTimeoutSeconds > 600) return false;
      return true;
    });
}

type Signer = { address: Address; signTypedData: (a: never) => Promise<Hex> };

export function escrowPaidFetch(account: Signer, t: EscrowTarget, baseFetch: typeof fetch = fetch) {
  const client = new x402Client();
  client.register(NETWORK, new AuthCaptureClientScheme(toClientEvmSigner(account as never) as never) as never);
  client.registerPolicy(escrowOnlyPolicy(t));
  const sent: { header?: string } = {};
  const probe: typeof fetch = async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const h = req.headers.get("PAYMENT-SIGNATURE") ?? req.headers.get("X-PAYMENT");
    if (h) sent.header = h;
    return baseFetch(req);
  };
  return { fetch: wrapFetchWithPayment(probe, client), sent };
}

export type EscrowReceiptRecord = {
  v: 1;
  rail: "escrow";
  chainId: number;
  vault: Address;
  operator: Address;
  escrow: Address;
  collector: Address;
  questionId: string;
  paymentHash: Hex;
  paymentInfo: PaymentInfoJson;
  responseHash: Hex;
  receiptSig: Hex;
  authorizeTx: Hex | null;
  body: string;
  at: string;
};

/** Buys one answer through the escrow rail and verifies the receipt. Throws (nothing stored) on any mismatch. */
export async function buyEscrowAnswer(account: Signer, t: EscrowTarget, questionId: string, baseFetch: typeof fetch = fetch): Promise<EscrowReceiptRecord> {
  const { fetch: pay, sent } = escrowPaidFetch(account, t, baseFetch);
  const url = new URL("/answer", t.sellerUrl);
  url.searchParams.set("q", questionId);
  const res = await pay(url);
  const body = await res.text();
  if (res.status !== 200) throw new Error(`seller answered ${res.status}: ${body.slice(0, 200)}`);
  const pi = paymentInfoFromHeader(sent.header, t.chainId, ESCROW);
  if (!pi) throw new Error("could not rebuild our own PaymentInfo from the payment we sent");
  if (pi.info.payer !== getAddress(account.address)) throw new Error("payment payer is not us");
  const receiptSig = res.headers.get("X-Bellwether-Receipt") as Hex | null;
  const responseHash = res.headers.get("X-Bellwether-Response-Hash") as Hex | null;
  if (!receiptSig || !responseHash) throw new Error("no receipt headers");
  const { keccak256, toBytes } = await import("viem");
  if (keccak256(toBytes(body)) !== responseHash) throw new Error("response bytes do not hash to the receipt's responseHash");
  if ((res.headers.get("X-Bellwether-Nonce") ?? "").toLowerCase() !== pi.hash.toLowerCase()) throw new Error("receipt nonce is not our payment hash");
  const who = await recoverReceiptSigner({ chainId: t.chainId, vault: t.vault, buyer: pi.info.payer, nonce: pi.hash, responseHash }, receiptSig);
  if (!isAddressEqual(who, t.signer)) throw new Error(`receipt signed by ${who}, not the vault signer ${t.signer}`);
  let authorizeTx: Hex | null = null;
  const pr = res.headers.get("PAYMENT-RESPONSE");
  if (pr) {
    try {
      const s = decodePaymentResponseHeader(pr);
      if (/^0x[0-9a-fA-F]{64}$/.test(s.transaction)) authorizeTx = s.transaction as Hex;
    } catch {
      /* informational */
    }
  }
  return {
    v: 1,
    rail: "escrow",
    chainId: t.chainId,
    vault: t.vault,
    operator: t.operator,
    escrow: ESCROW,
    collector: COLLECTOR,
    questionId,
    paymentHash: pi.hash,
    paymentInfo: toJson(pi.info),
    responseHash,
    receiptSig,
    authorizeTx,
    body,
    at: new Date().toISOString(),
  };
}

/** Each buyer keeps its own PaymentInfo + receipt (state/<net>-buyers/<payer>-<paymentHash>.json). */
export function saveBuyerRecord(dir: string, r: EscrowReceiptRecord): string {
  const p = join(dir, `${r.paymentInfo.payer}-${r.paymentHash}.json`);
  writeJson(p, r);
  return p;
}

export { DEADLINE_MARGIN_SECONDS };
