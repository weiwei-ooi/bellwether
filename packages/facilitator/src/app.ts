// Express app: POST /verify, POST /settle, GET /supported (+ GET /health). Skeleton from
// kleros-x402/demo/facilitator.ts (itself the x402 example facilitator), with BellwetherExactScheme.
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import express from "express";
import type { Allowlist } from "./allowlist.js";

/** Global cap on concurrent /settle calls (each may broadcast a gas-paid tx). Over it: 503, no tx (F1). */
export const MAX_CONCURRENT_SETTLES = 16;

export function createApp(facilitator: x402Facilitator, allow: Allowlist, log: (m: string) => void = console.log, maxSettles = MAX_CONCURRENT_SETTLES) {
  const app = express();
  let settling = 0;
  app.use(express.json({ limit: "64kb" }));

  const body = (req: express.Request) => {
    const b = req.body as { paymentPayload?: PaymentPayload; paymentRequirements?: PaymentRequirements } | undefined;
    return b?.paymentPayload && b?.paymentRequirements ? { p: b.paymentPayload, r: b.paymentRequirements } : undefined;
  };

  app.post("/verify", async (req, res) => {
    const b = body(req);
    if (!b) return void res.status(400).json({ error: "Missing paymentPayload or paymentRequirements" });
    try {
      const out = await facilitator.verify(b.p, b.r);
      log(`[verify] payTo=${b.r.payTo} valid=${out.isValid}${out.invalidReason ? ` reason=${out.invalidReason}` : ""}`);
      res.json(out);
    } catch (e) {
      log(`[verify] error ${(e as Error).message}`);
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.post("/settle", async (req, res) => {
    const b = body(req);
    if (!b) return void res.status(400).json({ error: "Missing paymentPayload or paymentRequirements" });
    if (settling >= maxSettles) {
      log(`[settle] busy: ${settling} settles in flight (cap ${maxSettles}); refused without a tx`);
      return void res.status(503).json({ error: "facilitator busy, retry later (nothing was broadcast)" });
    }
    settling++;
    try {
      const out = await facilitator.settle(b.p, b.r);
      log(`[settle] payTo=${b.r.payTo} success=${out.success} tx=${out.transaction}${out.errorReason ? ` reason=${out.errorReason}` : ""}`);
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

  app.get("/health", (_req, res) => {
    res.json({ ok: true, deployments: allow.deployments, vaults: [...allow.vaults.values()].map((v) => ({ name: v.name, address: v.address })) });
  });
  return app;
}
