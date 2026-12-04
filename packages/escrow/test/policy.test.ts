// Facilitator pre-checks and the buyer's payment policy: each pins the escrow terms, and each off-spec field alone
// is refused. Plus the facilitator's HTTP surface refuses an expired pre-approval and an unknown operator.
import type { Server } from "node:http";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { getAddress, zeroAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { escrowOnlyPolicy, CLOCK_SLACK_SECONDS, type EscrowTarget } from "../src/buyer.js";
import { DEADLINE_MARGIN_SECONDS, ESCROW, NETWORK, USDC } from "../src/config.js";
import { createEscrowFacilitator, preCheck } from "../src/facilitator.js";
import { routeExtra } from "../src/seller.js";
import { AuthCaptureClientScheme, toClientEvmSigner } from "../src/x402.js";

const OPERATOR = getAddress("0x70330ce7647D3Da848be37208A8F7DCDf20b92C3");
const SELLER = getAddress("0xacF1526916AF9D009e64F70E9151296767E8E888");
const OTHER = getAddress("0x000000000000000000000000000000000000bEEF");
const MIN_HOLD = 40n * 86400n;
const NOW = 1_800_000_000;
const target: EscrowTarget = { sellerUrl: "http://127.0.0.1:1", chainId: 421614, vault: OTHER, operator: OPERATOR, payTo: SELLER, signer: OTHER, price: 20000n, minHold: MIN_HOLD, maxHold: MIN_HOLD + 86400n };

/** What the seller's route offers once the stock server scheme has turned the relative deadlines into absolute ones. */
function offered(over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  const x = routeExtra({ operator: OPERATOR, minHold: MIN_HOLD }) as Record<string, unknown>;
  const deadline = NOW + Number(x.captureDeadlineSeconds);
  delete x.captureDeadlineSeconds;
  delete x.refundDeadlineSeconds;
  return { scheme: "auth-capture", network: NETWORK, amount: "20000", asset: USDC, payTo: SELLER, maxTimeoutSeconds: 120, extra: { ...x, captureDeadline: deadline, refundDeadline: deadline, ...over }, ...top };
}

const OFF_SPEC: [string, Record<string, unknown>, Record<string, unknown>][] = [
  ["another operator", { captureAuthorizer: OTHER }, {}],
  ["operatorType not custom", { operatorType: "commerce" }, {}],
  ["another escrow", { authCaptureEscrow: OTHER }, {}],
  ["escrow left to the default", { authCaptureEscrow: undefined }, {}],
  ["a malformed operator", { captureAuthorizer: "0x1234" }, {}],
  ["paymentFlow charge", { paymentFlow: "charge" }, {}],
  ["captureMode sync", { captureMode: "sync" }, {}],
  ["captureMode missing", { captureMode: undefined }, {}],
  ["permit2", { assetTransferMethod: "permit2" }, {}],
  ["min fee", { minFeeBps: 1 }, {}],
  ["max fee", { maxFeeBps: 100 }, {}],
  ["another receiver", {}, { payTo: OTHER }],
  ["a malformed receiver", {}, { payTo: "seller" }],
  ["another scheme", {}, { scheme: "exact" }],
  ["another network", {}, { network: "eip155:84532" }],
];

describe("facilitator preCheck", () => {
  const cfg = { operator: OPERATOR, seller: SELLER };
  it("admits the seller's own offer", () => expect(preCheck(offered() as never, cfg)).toBeUndefined());
  for (const [what, x, top] of OFF_SPEC) it(`refuses ${what}`, () => expect(preCheck(offered(x, top) as never, cfg)).toBeTypeOf("string"));
});

describe("buyer escrowOnlyPolicy", () => {
  const pol = escrowOnlyPolicy(target, () => NOW);
  const keep = (r: object) => pol(2, [r as never]).length === 1;
  it("keeps the seller's own offer", () => expect(keep(offered())).toBe(true));
  for (const [what, x, top] of OFF_SPEC) it(`drops ${what}`, () => expect(keep(offered(x, top))).toBe(false));
  it("drops another amount or asset", () => {
    expect(keep(offered({}, { amount: "20001" }))).toBe(false);
    expect(keep(offered({}, { asset: OTHER }))).toBe(false);
  });
  it("drops a fee recipient other than zero", () => expect(keep(offered({ feeRecipient: OTHER }))).toBe(false));
  it("drops deadlines that would lock the money past maxHold, or end before the court can rule", () => {
    const max = NOW + Number(target.maxHold);
    expect(keep(offered({ captureDeadline: max + 1, refundDeadline: max + 1 }))).toBe(false);
    expect(keep(offered({ captureDeadline: max, refundDeadline: max }))).toBe(true);
    const early = NOW + Number(MIN_HOLD) - CLOCK_SLACK_SECONDS - 1;
    expect(keep(offered({ captureDeadline: early, refundDeadline: early }))).toBe(false);
    expect(keep(offered({ refundDeadline: NOW + Number(MIN_HOLD) }))).toBe(false); // refund < capture
  });
  it("drops a missing or too long maxTimeoutSeconds", () => {
    expect(keep(offered({}, { maxTimeoutSeconds: 0 }))).toBe(false);
    expect(keep(offered({}, { maxTimeoutSeconds: 601 }))).toBe(false);
  });
  it("route deadlines sit inside the operator window with the margin", () => {
    const x = routeExtra({ operator: OPERATOR, minHold: MIN_HOLD });
    expect(x.captureDeadlineSeconds).toBe(Number(MIN_HOLD) + DEADLINE_MARGIN_SECONDS);
    expect(x.captureDeadlineSeconds).toBeLessThan(Number(target.maxHold));
    expect(x.captureMode).toBe("deferred");
    expect(x.receiverAuthorizer).toBe(zeroAddress);
    expect(x.authCaptureEscrow).toBe(ESCROW);
  });
});

describe("facilitator HTTP", () => {
  let server: Server;
  let url = "";
  const logs: string[] = [];
  const buyer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
  beforeAll(async () => {
    // RPC pointed at a closed port: anything that reaches the chain fails, so a refusal here is a local check.
    const { app } = createEscrowFacilitator({ rpcUrl: "http://127.0.0.1:9", relayer: privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"), operator: OPERATOR, seller: SELLER, log: (m) => logs.push(m) });
    await new Promise<void>((r) => (server = app.listen(0, "127.0.0.1", () => r())));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => server?.close());
  const post = async (path: string, body: unknown) => (await fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<Record<string, unknown>>;
  async function payload(req: ReturnType<typeof offered>) {
    const scheme = new AuthCaptureClientScheme(toClientEvmSigner(buyer as never) as never);
    const res = (await scheme.createPaymentPayload(2, req as never)) as { payload: Record<string, unknown> };
    return { x402Version: 2, accepted: req, payload: res.payload, resource: { url: "http://x/answer", description: "", mimeType: "application/json" } };
  }
  it("refuses an unknown operator on /verify and /settle without touching the chain", async () => {
    const req = offered({ captureAuthorizer: OTHER });
    const p = await payload(req);
    expect(await post("/verify", { paymentPayload: p, paymentRequirements: req })).toMatchObject({ isValid: false, invalidReason: expect.stringContaining("operator_not_admitted") });
    expect(await post("/settle", { paymentPayload: p, paymentRequirements: req })).toMatchObject({ success: false, transaction: "" });
  });
  it("refuses an expired pre-approval", async () => {
    const now = Math.floor(Date.now() / 1000);
    const req = offered({ captureDeadline: now + Number(MIN_HOLD), refundDeadline: now + Number(MIN_HOLD) });
    const p = await payload(req);
    (p.payload as { authorization: Record<string, unknown> }).authorization.validBefore = String(now - 10);
    const out = await post("/verify", { paymentPayload: p, paymentRequirements: req });
    expect(out).toMatchObject({ isValid: false, invalidReason: expect.stringContaining("expired") });
  });
  it("rejects a malformed body", async () => {
    const r = await fetch(`${url}/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(400);
  });
  it("encodes a header the stock client would send", async () => {
    expect(encodePaymentSignatureHeader((await payload(offered())) as never)).toMatch(/^[A-Za-z0-9+/=]+$/);
  });
});
