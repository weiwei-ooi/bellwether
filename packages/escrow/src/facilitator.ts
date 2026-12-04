// Escrow facilitator (port 4031): the stock x402 auth-capture facilitator (vendored @x402/evm 2.33.0 with Diogo's
// escrow-address patch) on the stock @x402/core x402Facilitator, admitting exactly one "custom" operator: our
// BellwetherEscrowOperator. It relays only operator.authorize(paymentInfo, amount, collector, signature), after an
// eth_simulateV1 dry run (1M gas cap) that must show the escrow's PaymentAuthorized for this payment, the payer down
// by the price, the operator's TokenStore up by it and the relayer's own balance unchanged. Lifecycle calls
// (capture/void/refund) are never relayed: settlement is BellwetherEscrowOperator.settle, run by the keeper.
// Skeleton after kleros-x402/demo/facilitator.ts (Diogo) and packages/facilitator/src/app.ts.
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import express from "express";
import { createWalletClient, defineChain, getAddress, http, nonceManager, publicActions, type Account, type Address } from "viem";
import { CHAIN_ID, ESCROW, KEY_INDEX, NETWORK, PORTS, loadDeployment, netFromArgs, type EscrowNet } from "./config.js";
import { escrowAccount } from "./keys.js";
import { AuthCaptureFacilitatorScheme, toFacilitatorEvmSigner } from "./x402.js";

export const MAX_CONCURRENT_SETTLES = 8;
export const CUSTOM_OPERATOR_AUTHORIZE_GAS_LIMIT = 1_000_000n;

export type EscrowFacilitatorConfig = {
  rpcUrl: string;
  relayer: Account;
  /** The only operator admitted (custom). */
  operator: Address;
  /** The only receiver (seller payout) admitted. */
  seller: Address;
  log?: (m: string) => void;
};

/** Bellwether's own pre-checks, before the stock scheme: the one operator, the one seller, the Kleros escrow, the
 *  escrow flow with deferred capture, no fees. The operator contract enforces all of this again on chain. */
export function preCheck(r: PaymentRequirements, cfg: Pick<EscrowFacilitatorConfig, "operator" | "seller">): string | undefined {
  const x = (r.extra ?? {}) as Record<string, unknown>;
  if (r.scheme !== "auth-capture") return "scheme is not auth-capture";
  if (r.network !== NETWORK) return "wrong network";
  if (typeof x.captureAuthorizer !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(x.captureAuthorizer) || getAddress(x.captureAuthorizer) !== getAddress(cfg.operator)) return "operator not admitted";
  if (x.operatorType !== "custom") return "operatorType must be custom";
  if (typeof r.payTo !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(r.payTo) || getAddress(r.payTo) !== getAddress(cfg.seller)) return "receiver is not the escrow seller";
  // Required, not defaulted: without it the stock scheme would resolve the stock Coinbase escrow, not Diogo's.
  if (typeof x.authCaptureEscrow !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(x.authCaptureEscrow) || getAddress(x.authCaptureEscrow) !== ESCROW) return "escrow is not the Kleros x402 escrow";
  if (x.paymentFlow !== "escrow") return "paymentFlow must be escrow";
  if (x.captureMode !== "deferred") return "captureMode must be deferred";
  if (x.minFeeBps !== 0 || x.maxFeeBps !== 0) return "fees must be zero";
  if ((x.assetTransferMethod ?? "eip3009") !== "eip3009") return "only eip3009";
  return undefined;
}

export function createEscrowFacilitator(cfg: EscrowFacilitatorConfig) {
  const log = cfg.log ?? console.log;
  const chain = defineChain({
    id: CHAIN_ID,
    name: "arbitrum-sepolia-escrow",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
    fees: { maxPriorityFeePerGas: 0n, baseFeeMultiplier: 2 },
  });
  const account = { ...cfg.relayer, nonceManager } as Account;
  const client = createWalletClient({ account, chain, transport: http(cfg.rpcUrl, { retryCount: 3, timeout: 60_000 }) }).extend(publicActions);
  const signer = toFacilitatorEvmSigner({
    address: account.address,
    getCode: (args: never) => client.getCode(args),
    readContract: (args: { args?: readonly unknown[] }) => client.readContract({ ...args, args: args.args ?? [] } as unknown as Parameters<typeof client.readContract>[0]),
    simulateCalls: (args: never) => client.simulateCalls(args as Parameters<typeof client.simulateCalls>[0]) as never,
    verifyTypedData: (args: never) => client.verifyTypedData(args as Parameters<typeof client.verifyTypedData>[0]),
    writeContract: (args: never) => client.writeContract(args as Parameters<typeof client.writeContract>[0]),
    sendTransaction: (args: never) => client.sendTransaction(args as Parameters<typeof client.sendTransaction>[0]),
    waitForTransactionReceipt: (args: never) => client.waitForTransactionReceipt(args),
  } as never);
  const facilitator = new x402Facilitator();
  facilitator.register(
    NETWORK,
    new AuthCaptureFacilitatorScheme(signer as never, {
      operators: [{ address: getAddress(cfg.operator), operatorType: "custom" as const }],
      customOperatorAuthorizeGasLimit: CUSTOM_OPERATOR_AUTHORIZE_GAS_LIMIT,
      refundFunding: false,
    } as never),
  );

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));
  let settling = 0;
  const body = (req: express.Request) => {
    const b = req.body as { paymentPayload?: PaymentPayload; paymentRequirements?: PaymentRequirements } | undefined;
    return b?.paymentPayload && b?.paymentRequirements ? { p: b.paymentPayload, r: b.paymentRequirements } : undefined;
  };

  app.post("/verify", async (req, res) => {
    const b = body(req);
    if (!b) return void res.status(400).json({ error: "Missing paymentPayload or paymentRequirements" });
    const bad = preCheck(b.r, cfg);
    if (bad) {
      log(`[verify] refused: ${bad}`);
      return void res.json({ isValid: false, invalidReason: `bellwether_escrow_${bad.replace(/\W+/g, "_")}` });
    }
    try {
      const out = await facilitator.verify(b.p, b.r);
      log(`[verify] valid=${out.isValid}${out.invalidReason ? ` reason=${out.invalidReason}` : ""}`);
      res.json(out);
    } catch (e) {
      log(`[verify] error ${(e as Error).message}`);
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.post("/settle", async (req, res) => {
    const b = body(req);
    if (!b) return void res.status(400).json({ error: "Missing paymentPayload or paymentRequirements" });
    const bad = preCheck(b.r, cfg);
    if (bad) {
      log(`[settle] refused: ${bad}`);
      return void res.json({ success: false, errorReason: `bellwether_escrow_${bad.replace(/\W+/g, "_")}`, transaction: "", network: b.r.network });
    }
    if (settling >= MAX_CONCURRENT_SETTLES) return void res.status(503).json({ error: "facilitator busy, retry later (nothing was broadcast)" });
    settling++;
    try {
      const out = await facilitator.settle(b.p, b.r);
      log(`[settle] success=${out.success} tx=${out.transaction}${out.errorReason ? ` reason=${out.errorReason}` : ""}`);
      res.json(out);
    } catch (e) {
      log(`[settle] error ${(e as Error).message}`);
      res.status(500).json({ error: (e as Error).message });
    } finally {
      settling--;
    }
  });

  app.get("/supported", (_req, res) => {
    try {
      res.json(facilitator.getSupported());
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
  app.get("/health", (_req, res) => res.json({ ok: true, rail: "escrow", operator: cfg.operator, seller: cfg.seller, relayer: account.address }));
  return { app, facilitator, relayer: account.address };
}

/** `tsx src/facilitator.ts --fork|--live`: reads the escrow deployment, relays with HD key 9103. */
export async function main(argv = process.argv) {
  const net: EscrowNet = netFromArgs(argv);
  const d = loadDeployment(net);
  const { app, relayer } = createEscrowFacilitator({ rpcUrl: net.rpcUrl, relayer: (await escrowAccount(net, KEY_INDEX.relayer)) as Account, operator: d.operator, seller: d.seller });
  app.listen(PORTS.facilitator, "127.0.0.1", () => console.log(`[escrow-facilitator] ${net.name} on :${PORTS.facilitator}, relayer ${relayer}, operator ${d.operator}`));
}

if (import.meta.url === `file://${process.argv[1]}`) void main();
