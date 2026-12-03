// Buyer-guard rehearsal against live ENS records (read-only; nothing is sent to any chain). It starts a local
// mock x402 seller (real HTTP on 127.0.0.1, ephemeral port) that answers 402 with PaymentRequirements whose
// payTo is the vault in each name's ENS address record, then runs guardedFetch with the stock x402 client:
//   - sage  (0.40 after vault A's rulings) must be refused at --max-harm-rate before any request or signature;
//   - atlas (0.00) must be paid: one 402, then one request carrying PAYMENT-SIGNATURE to the ENS payee;
//   - atlas with a spoofed payTo must be refused after the 402, with nothing signed.
// The payer is an ephemeral in-memory key (EIP-3009 typed data is signed off-chain, never settled).
//
//   tsx scripts/guard-rehearsal.ts --network fork|sepolia [--max-harm-rate 0.2] [--min-cases 1]
// Exit code 0 only when all three outcomes are as expected.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x402Client, type PaymentRequirements } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import { NETWORKS } from "@bellwether/ops/lib/config.js";
import { ensClient, FORK_RPC, type EnsNetwork } from "../src/clients.js";
import { guardedFetch, GuardRefusal, resolveSeller, type SellerProfile } from "../src/guard.js";

const argv = process.argv.slice(2);
const arg = (n: string) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const network = (arg("network") ?? "fork") as EnsNetwork;
const maxHarmRate = Number(arg("max-harm-rate") ?? 0.2);
const minCases = Number(arg("min-cases") ?? 1);
const parent = process.env.ENS_PARENT_NAME ?? "bellwether.eth";
const SAGE = `sage.${parent}`;
const ATLAS = `atlas.${parent}`;
const USDC: Address = NETWORKS.arbitrumSepolia.usdc; // Circle USDC, Arbitrum Sepolia (the vault asset; ops config)

const pub = ensClient(network);
if (network === "fork") {
  const ver = (await pub.request({ method: "web3_clientVersion" as never })) as string;
  if (!/anvil/i.test(ver)) throw new Error(`refusing: --network fork but ${FORK_RPC} is not anvil (${ver})`);
}

// ---------------------------------------------------------------- the mock seller (honest by default)

type Route = { payTo: Address; hits: number; paid: { payTo: string; amount: string; from?: string }[] };
const routes: Record<string, Route> = {};
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const route = routes[req.url ?? ""];
  if (!route) return res.writeHead(404).end();
  route.hits++;
  const sig = req.headers["payment-signature"];
  if (typeof sig === "string") {
    const p = decodePaymentSignatureHeader(sig) as any;
    const a = p.payload?.authorization ?? {};
    route.paid.push({ payTo: p.accepted?.payTo ?? a.to, amount: p.accepted?.amount ?? a.value, from: a.from });
    return res.writeHead(200, { "content-type": "application/json" }).end('{"answer":"EIP-1559 excerpt"}');
  }
  const accepts: PaymentRequirements[] = [
    { scheme: "exact", network: "eip155:421614", asset: USDC, amount: "20000", payTo: route.payTo, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } } as PaymentRequirements,
  ];
  const pr = { x402Version: 2, resource: { url: `http://${req.headers.host}${req.url}`, description: "answer", mimeType: "application/json" }, accepts };
  res.writeHead(402, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr as any), "content-type": "application/json" }).end("{}");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// ---------------------------------------------------------------- the buyer

const signed: PaymentRequirements[] = [];
const scheme = new ExactEvmScheme(privateKeyToAccount(generatePrivateKey()));
const inner = scheme.createPaymentPayload.bind(scheme);
scheme.createPaymentPayload = (async (v: number, r: PaymentRequirements, ctx?: any) => {
  signed.push(r);
  return inner(v, r, ctx);
}) as typeof scheme.createPaymentPayload;
const client = new x402Client().register("eip155:421614", scheme);

const show = (p: SellerProfile) =>
  `harm-rate ${p.harmRate?.toFixed(2) ?? "n/a"} ci95 ${p.ci95} cases ${p.cases} epochs ${p.epochs} refunded ${p.refunded} USDC payee ${p.payee}\n    source ${p.source}`;

let ok = true;
async function attempt(label: string, name: string, path: string, payTo: Address, expect: "refused-before-request" | "paid" | "refused-after-402") {
  routes[path] = { payTo, hits: 0, paid: [] };
  const before = signed.length;
  let outcome: string;
  let pass: boolean;
  try {
    const res = await guardedFetch(name, `${base}${path}`, { maxHarmRate, minCases, client, ensClient: pub, parent });
    const body = await res.text();
    const p = routes[path].paid[0];
    outcome = `PAID: HTTP ${res.status} ${body}; seller saw ${routes[path].hits} request(s); signed payTo ${p?.payTo} amount ${p?.amount}`;
    pass = expect === "paid" && res.status === 200 && routes[path].hits === 2 && p?.payTo?.toLowerCase() === payTo.toLowerCase();
  } catch (e) {
    if (!(e instanceof GuardRefusal)) throw e;
    outcome = `REFUSED [${e.reason}] ${e.message}; seller saw ${routes[path].hits} request(s); signatures ${signed.length - before}`;
    pass =
      signed.length === before &&
      ((expect === "refused-before-request" && e.reason === "harm-rate" && routes[path].hits === 0) ||
        (expect === "refused-after-402" && e.reason === "pay-to" && routes[path].hits === 1));
  }
  ok &&= pass;
  console.log(`${pass ? "OK  " : "FAIL"} ${label}: ${outcome}`);
}

console.log(`guard rehearsal on ${network}: maxHarmRate ${maxHarmRate}, minCases ${minCases}, mock x402 seller at ${base}`);
const sage = await resolveSeller(SAGE, { client: pub, parent });
const atlas = await resolveSeller(ATLAS, { client: pub, parent });
console.log(`  ${SAGE}: ${show(sage)}`);
console.log(`  ${ATLAS}: ${show(atlas)}`);
if (!sage.payee || !atlas.payee) throw new Error("a name has no address record: run setup.ts first");

await attempt(`${SAGE} (honest 402)`, SAGE, "/sage", sage.payee, "refused-before-request");
await attempt(`${ATLAS} (honest 402)`, ATLAS, "/atlas", atlas.payee, "paid");
await attempt(`${ATLAS} (402 with spoofed payTo)`, ATLAS, "/atlas-spoof", "0x000000000000000000000000000000000000dEaD", "refused-after-402");
server.close();
console.log(ok ? "guard rehearsal: all outcomes as expected" : "guard rehearsal: UNEXPECTED OUTCOME");
process.exit(ok ? 0 : 1);
