// One buyer = one stock x402 client (@x402/fetch wrapFetchWithPayment + @x402/evm exact client scheme).
// A payment policy only lets the client pay exactly `price` of the network's USDC to the expected vault on
// the expected network; the receipt is verified locally before anything is stored.
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader, type PaymentRequirements } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { getAddress, isAddressEqual, type Account, type Address, type Hex } from "viem";
import { verifyReceipt } from "./receipt.js";
import type { ReceiptRecord } from "./store.js";

export type SellerTarget = {
  sellerUrl: string; // e.g. http://127.0.0.1:4021
  chainId: number; // 421614
  vault: Address; // payTo
  signer: Address; // vault signer (receipt key)
  usdc: Address;
  price: bigint; // 20000
  network: string; // label stored with the receipt (fork | arbitrumSepolia)
};

type Signer = Account & { address: Address; signTypedData: NonNullable<Account["signTypedData"]> };

/** The policy: keep only requirements that pay exactly `price` of USDC to the vault on eip155:<chainId>. */
export function vaultOnlyPolicy(t: SellerTarget) {
  return (_v: number, reqs: PaymentRequirements[]) =>
    reqs.filter(
      (r) =>
        r.scheme === "exact" &&
        r.network === `eip155:${t.chainId}` &&
        isAddressEqual(getAddress(r.payTo), t.vault) &&
        isAddressEqual(getAddress(r.asset), t.usdc) &&
        BigInt(r.amount) === t.price,
    );
}

/** A payment-enabled fetch for one buyer, plus a probe that captures the payment header it sent. */
export function paidFetch(account: Signer, t: SellerTarget, baseFetch: typeof fetch = fetch) {
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: account, networks: [`eip155:${t.chainId}`], policies: [vaultOnlyPolicy(t)] });
  const sent: { header?: string } = {};
  const probe: typeof fetch = async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const h = req.headers.get("PAYMENT-SIGNATURE") ?? req.headers.get("X-PAYMENT");
    if (h) sent.header = h;
    return baseFetch(req);
  };
  return { fetch: wrapFetchWithPayment(probe, client), sent };
}

export class BuyError extends Error {
  constructor(
    msg: string,
    readonly retryable: boolean,
  ) {
    super(msg);
  }
}

/** GET /questions (free). Seller data: validated shape only. */
export async function listQuestions(sellerUrl: string, baseFetch: typeof fetch = fetch): Promise<{ id: string; question: string }[]> {
  const r = await baseFetch(new URL("/questions", sellerUrl));
  if (!r.ok) throw new BuyError(`GET /questions ${r.status}`, true);
  const j = (await r.json()) as unknown;
  const arr = Array.isArray(j) ? j : (j as { questions?: unknown }).questions;
  if (!Array.isArray(arr)) throw new BuyError("GET /questions: not a list", false);
  return arr
    .filter((q): q is { id: string; question: string } => typeof q?.id === "string" && typeof q?.question === "string" && /^[a-z0-9-]{1,64}$/.test(q.id))
    .map((q) => ({ id: q.id, question: q.question }));
}

/** Buys one answer, verifies the receipt, and returns the record to store (nothing is stored on failure). */
export async function buyAnswer(account: Signer, t: SellerTarget, questionId: string, baseFetch: typeof fetch = fetch): Promise<ReceiptRecord> {
  const { fetch: pay, sent } = paidFetch(account, t, baseFetch);
  const url = new URL("/answer", t.sellerUrl);
  url.searchParams.set("q", questionId);
  let res: Response;
  try {
    res = await pay(url);
  } catch (e) {
    throw new BuyError(`payment flow failed: ${(e as Error).message}`, true);
  }
  const body = await res.text();
  if (res.status !== 200) throw new BuyError(`GET /answer ${res.status}: ${body.slice(0, 200)}`, res.status >= 500 || res.status === 402);
  if (!sent.header) throw new BuyError("seller served without payment (no PAYMENT-SIGNATURE was sent)", false);
  const payload = decodePaymentSignatureHeader(sent.header);
  const auth = (payload.payload as { authorization?: { from: string; to: string; value: string; nonce: string } }).authorization;
  if (!auth) throw new BuyError("payment payload has no EIP-3009 authorization", false);
  if (!isAddressEqual(getAddress(auth.from), account.address)) throw new BuyError("authorization.from is not this buyer", false);
  if (!isAddressEqual(getAddress(auth.to), t.vault) || BigInt(auth.value) !== t.price) throw new BuyError("authorization does not pay the vault exactly the price", false);
  const nonce = auth.nonce as Hex;
  const v = await verifyReceipt({
    chainId: t.chainId,
    vault: t.vault,
    buyer: account.address,
    nonce,
    body,
    expectedSigner: t.signer,
    headers: {
      receipt: res.headers.get("X-Bellwether-Receipt"),
      responseHash: res.headers.get("X-Bellwether-Response-Hash"),
      vault: res.headers.get("X-Bellwether-Vault"),
      nonce: res.headers.get("X-Bellwether-Nonce"),
    },
  });
  let settlement: { transaction?: string; network?: string } | undefined;
  const pr = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
  if (pr) {
    try {
      const s = decodePaymentResponseHeader(pr);
      settlement = { transaction: s.transaction, network: s.network };
    } catch {
      /* optional */
    }
  }
  return {
    schema: "bellwether.buyer-receipt.v1",
    network: t.network,
    chainId: t.chainId,
    vault: t.vault,
    signer: t.signer,
    buyer: account.address,
    nonce,
    questionId,
    responseHash: v.responseHash,
    receiptSig: v.receiptSig,
    body,
    settlementTx: settlement?.transaction,
    sellerUrl: t.sellerUrl,
    boughtAt: new Date().toISOString(),
  };
}
