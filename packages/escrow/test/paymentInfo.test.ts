import { encodePaymentSignatureHeader } from "@x402/core/http";
import { privateKeyToAccount } from "viem/accounts";
import { getAddress, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { CHAIN_ID, ESCROW, NETWORK, USDC } from "../src/config.js";
import { fromJson, paymentHash, paymentInfoFromHeader, payerAgnosticHash, toJson, type PaymentInfoJson } from "../src/paymentInfo.js";
import { AuthCaptureClientScheme, toClientEvmSigner } from "../src/x402.js";

/** A payment authorized on an anvil fork of Arbitrum Sepolia through the real escrow: its hash is the
 *  EscrowSale.paymentHash the operator read from AuthCaptureEscrow.getHash (scripts/demo.ts run). */
const VECTOR: { info: PaymentInfoJson; hash: Hex } = {
  info: {
    operator: "0x70330ce7647D3Da848be37208A8F7DCDf20b92C3",
    payer: "0xE9a36a26493A46950fb596afCC168830838CB066",
    receiver: "0xacF1526916AF9D009e64F70E9151296767E8E888",
    token: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    maxAmount: "20000",
    preApprovalExpiry: 1796371956,
    authorizationExpiry: 1799882400,
    refundExpiry: 1799882400,
    minFeeBps: 0,
    maxFeeBps: 0,
    feeReceiver: "0x0000000000000000000000000000000000000000",
    salt: "52024111295375556513138713905576107313777940299194600764653501169144790789051",
  },
  hash: "0x7fe42e50d2d5363fb786b8b6125caee4515712d62468fd6d492c214edfae7626",
};

const OPERATOR = getAddress("0x70330ce7647D3Da848be37208A8F7DCDf20b92C3");
const PAYTO = getAddress("0xacF1526916AF9D009e64F70E9151296767E8E888");
const buyer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

function requirements(over: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    scheme: "auth-capture",
    network: NETWORK,
    amount: "20000",
    asset: USDC,
    payTo: PAYTO,
    maxTimeoutSeconds: 120,
    extra: {
      name: "USD Coin",
      version: "2",
      authCaptureEscrow: ESCROW,
      captureAuthorizer: OPERATOR,
      operatorType: "custom",
      paymentFlow: "escrow",
      captureMode: "deferred",
      assetTransferMethod: "eip3009",
      receiverAuthorizer: zeroAddress,
      captureDeadline: now + 40 * 86400,
      refundDeadline: now + 40 * 86400,
      feeRecipient: zeroAddress,
      minFeeBps: 0,
      maxFeeBps: 0,
      ...over,
    },
  };
}

async function header(reqOver: Record<string, unknown> = {}, mutate?: (p: { payload: Record<string, unknown>; accepted: Record<string, unknown> }) => void) {
  const scheme = new AuthCaptureClientScheme(toClientEvmSigner(buyer as never) as never);
  const r = requirements(reqOver);
  const res = (await scheme.createPaymentPayload(2, r as never)) as { x402Version: number; payload: Record<string, unknown> };
  const p = { x402Version: 2, accepted: r, payload: res.payload, resource: { url: "http://x/answer", description: "", mimeType: "application/json" } };
  mutate?.(p as never);
  return encodePaymentSignatureHeader(p as never);
}

describe("PaymentInfo hashes", () => {
  it("matches AuthCaptureEscrow.getHash for a fork-authorized payment", () => {
    expect(paymentHash(fromJson(VECTOR.info), CHAIN_ID, ESCROW)).toBe(VECTOR.hash);
  });
  it("round-trips through JSON", () => {
    expect(toJson(fromJson(VECTOR.info))).toEqual(VECTOR.info);
  });
  it("binds every field: changing any one changes the hash", () => {
    const base = fromJson(VECTOR.info);
    const h0 = paymentHash(base, CHAIN_ID, ESCROW);
    const muts = [
      { operator: PAYTO },
      { payer: PAYTO },
      { receiver: OPERATOR },
      { token: ESCROW },
      { maxAmount: 20001n },
      { preApprovalExpiry: base.preApprovalExpiry + 1 },
      { authorizationExpiry: base.authorizationExpiry + 1 },
      { refundExpiry: base.refundExpiry + 1 },
      { minFeeBps: 1 },
      { maxFeeBps: 1 },
      { feeReceiver: PAYTO },
      { salt: base.salt + 1n },
    ];
    for (const m of muts) expect(paymentHash({ ...base, ...m }, CHAIN_ID, ESCROW)).not.toBe(h0);
    expect(paymentHash(base, CHAIN_ID + 1, ESCROW)).not.toBe(h0);
    expect(payerAgnosticHash(base, CHAIN_ID, ESCROW)).toBe(paymentHash({ ...base, payer: zeroAddress }, CHAIN_ID, ESCROW));
  });
});

describe("paymentInfoFromHeader (the stock client's payload)", () => {
  it("rebuilds the PaymentInfo whose payer-agnostic hash the buyer signed as the ERC-3009 nonce", async () => {
    const pi = paymentInfoFromHeader(await header(), CHAIN_ID, ESCROW)!;
    expect(pi).toBeDefined();
    expect(pi.info.payer).toBe(buyer.address);
    expect(pi.info.operator).toBe(OPERATOR);
    expect(pi.info.receiver).toBe(PAYTO);
    expect(pi.info.maxAmount).toBe(20000n);
    expect(pi.hash).toBe(paymentHash(pi.info, CHAIN_ID, ESCROW));
  });
  it("refuses a payload whose accepted terms were changed after signing (nonce no longer matches)", async () => {
    expect(paymentInfoFromHeader(await header({}, (p) => ((p.accepted as { payTo: string }).payTo = OPERATOR)), CHAIN_ID, ESCROW)).toBeUndefined();
    expect(paymentInfoFromHeader(await header({}, (p) => ((p.accepted.extra as Record<string, unknown>).captureDeadline = 1)), CHAIN_ID, ESCROW)).toBeUndefined();
  });
  it("refuses a value that differs from the amount, a foreign escrow, garbage and nothing", async () => {
    expect(paymentInfoFromHeader(await header({}, (p) => (((p.payload as { authorization: Record<string, unknown> }).authorization.value = "1"))), CHAIN_ID, ESCROW)).toBeUndefined();
    expect(paymentInfoFromHeader(await header({}, (p) => ((p.accepted.extra as Record<string, unknown>).authCaptureEscrow = PAYTO)), CHAIN_ID, ESCROW)).toBeUndefined();
    expect(paymentInfoFromHeader(await header({}, (p) => delete (p.accepted.extra as Record<string, unknown>).authCaptureEscrow), CHAIN_ID, ESCROW)).toBeUndefined();
    expect(paymentInfoFromHeader("bm9wZQ==", CHAIN_ID, ESCROW)).toBeUndefined();
    expect(paymentInfoFromHeader(undefined, CHAIN_ID, ESCROW)).toBeUndefined();
  });
});
