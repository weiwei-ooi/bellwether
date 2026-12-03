// Fork-only rehearsal of the demo beat through the real Universal Resolver on an anvil Sepolia fork:
// writes the synthetic "class A ruled 2/5" record (test/fixtures/synthetic.ts) through the writer as the keeper,
// then runs guardedFetch against a mocked x402 seller: Sage (0.40) is refused at maxHarmRate 0.2, Atlas is paid.
//   ENS_FORK_RPC_URL=http://127.0.0.1:8571 ENS_STATE_FILE=... tsx scripts/rehearse-fork.ts
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createWalletClient, http, type Abi, type Address } from "viem";
import { sepolia } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { encodePaymentRequiredHeader } from "@x402/core/http";
import { account } from "@bellwether/ops/lib/keys.js";
import { NETWORKS } from "@bellwether/ops/lib/config.js";
import { ensClient, FORK_RPC } from "../src/clients.js";
import { dnsEncodeName } from "../src/resolve.js";
import { computeRecord, toWriterRecord } from "../src/record.js";
import { guardedFetch, GuardRefusal, resolveSeller } from "../src/guard.js";
import { syntheticA } from "../test/fixtures/synthetic.js";

const ENS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const pub = ensClient("fork");
const ver = (await pub.request({ method: "web3_clientVersion" as never })) as string;
if (!/anvil/i.test(ver)) throw new Error(`refusing: ${FORK_RPC} is not anvil (${ver})`);
const state = JSON.parse(readFileSync(process.env.ENS_STATE_FILE ?? join(ENS_DIR, "state", "fork.json"), "utf8"));
const abi = JSON.parse(readFileSync(join(ENS_DIR, "abi", "BellwetherENSWriter.json"), "utf8")).abi as Abi;

const keeper = account("ENS_KEEPER_PK");
const wallet = createWalletClient({ chain: sepolia, transport: http(FORK_RPC), account: keeper });
const rec = toWriterRecord(computeRecord([syntheticA()]), new Date());
const { request } = await pub.simulateContract({
  address: state.writer,
  abi,
  functionName: "writeRecord",
  args: [state.resolvers.sage, dnsEncodeName("sage.bellwether.eth"), rec],
  account: keeper,
});
const tx = await wallet.writeContract(request);
console.log(`fork: wrote synthetic 2/5 record for sage: ${(await pub.waitForTransactionReceipt({ hash: tx })).status} ${tx}`);

const sage = await resolveSeller("sage.bellwether.eth", { client: pub });
const atlas = await resolveSeller("atlas.bellwether.eth", { client: pub });
console.log(`UR: sage harm ${sage.harmRate} ci ${sage.ci95} cases ${sage.cases} payee ${sage.payee}`);
console.log(`UR: atlas harm ${atlas.harmRate} ci ${atlas.ci95} cases ${atlas.cases} payee ${atlas.payee}`);

const USDC = NETWORKS.arbitrumSepolia.usdc; // the vault asset (ops config), not re-typed
const sellerFetch = (payTo: Address) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input as any, init);
    if (r.headers.get("PAYMENT-SIGNATURE")) return new Response('{"ok":true}', { status: 200 });
    const pr = {
      x402Version: 2,
      resource: { url: r.url, description: "q", mimeType: "application/json" },
      accepts: [{ scheme: "exact", network: "eip155:421614", asset: USDC, amount: "20000", payTo, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } }],
    };
    return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr as any) } });
  }) as typeof fetch;
const client = new x402Client().register("eip155:421614", new ExactEvmScheme(privateKeyToAccount(generatePrivateKey())));
for (const [name, payee] of [["sage.bellwether.eth", sage.payee!], ["atlas.bellwether.eth", atlas.payee!]] as const) {
  try {
    const res = await guardedFetch(name, "http://seller.invalid/answer", { maxHarmRate: 0.2, minCases: 3, client, fetch: sellerFetch(payee), ensClient: pub });
    console.log(`guard ${name}: PAID (status ${res.status})`);
  } catch (e) {
    console.log(`guard ${name}: ${e instanceof GuardRefusal ? `REFUSED [${e.reason}] ${e.message}` : `error ${(e as Error).message}`}`);
  }
}
// payTo spoof against a clean name
try {
  await guardedFetch("atlas.bellwether.eth", "http://seller.invalid/answer", { maxHarmRate: 0.2, client, fetch: sellerFetch("0x000000000000000000000000000000000000dEaD"), ensClient: pub });
  console.log("guard atlas (spoofed payTo): PAID (unexpected)");
} catch (e) {
  console.log(`guard atlas (spoofed payTo): REFUSED [${(e as GuardRefusal).reason}]`);
}
