// Fork proof of the x402 rail: STOCK @x402/fetch client -> seller -> Bellwether facilitator -> vault.settleX402.
// Fork only (anvil --fork-url <Arbitrum Sepolia>); refuses any other RPC. Start the facilitator and the seller first:
//   FORK_RPC_URL=http://127.0.0.1:8550 tsx ../facilitator/src/main.ts --network fork --deployments arbitrumSepolia
//   FORK_RPC_URL=http://127.0.0.1:8550 tsx src/main.ts --network fork --deployments arbitrumSepolia --class A
//   FORK_RPC_URL=http://127.0.0.1:8550 tsx scripts/demo-fork.ts [--count 3] [--parallel]
import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme, registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { join } from "node:path";
import { createWalletClient, getAddress, http, keccak256, recoverAddress, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { anvil, asImpersonated, clients, fmtUsdc, usdcAbi, vaultAbi } from "../../ops/lib/chain.js";
import { arg, loadDeployments, networkFromArgs, NETWORKS, writeJson, type ClassName } from "../../ops/lib/config.js";
import { account } from "../../ops/lib/keys.js";
import { H } from "../src/app.js";
import { deriveCheatSalt, modeFor } from "../src/cheat.js";
import { receiptDigest, recoverReceiptSigner } from "../src/receipt.js";
import { DATA_DIR, SellerStore } from "../src/store.js";

const net = networkFromArgs();
if (!net.isFork) throw new Error("demo-fork is fork-only");
const { pub, chain } = clients(net);
if ((await pub.getChainId()) !== 421614) throw new Error("expected an Arbitrum Sepolia fork");
const cls = (arg("class") ?? "A") as ClassName;
const count = Number(arg("count") ?? 3);
const sellerUrl = arg("seller") ?? "http://127.0.0.1:4021";
const facUrl = arg("facilitator") ?? "http://127.0.0.1:4022";
const DEPLOYER = getAddress("0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9");

const v = loadDeployments(NETWORKS.arbitrumSepolia).vaults[cls]!;
const vault = getAddress(v.address);
const read = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: vault, abi: vaultAbi, functionName, args }) as Promise<T>;

// Fork setup: gas for the facilitator, 0.02 USDC x count for an ephemeral buyer (from the deployer, impersonated).
const fac = account("FACILITATOR_PK").address;
if ((await pub.getBalance({ address: fac })) < 10n ** 16n) await anvil(pub as PublicClient, "anvil_setBalance", [fac, "0x2386F26FC10000"]);
const buyer = privateKeyToAccount(generatePrivateKey());
const price = await read<bigint>("price");
await asImpersonated(net, DEPLOYER, async (acct) => {
  const hash = await createWalletClient({ chain, transport: http(net.rpcUrl), account: acct }).writeContract({ address: net.usdc, abi: usdcAbi, functionName: "transfer", args: [buyer.address, price * BigInt(count)] });
  await pub.waitForTransactionReceipt({ hash });
});
const usdcOf = (a: Address) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [a] }) as Promise<bigint>;
console.log(`buyer ${buyer.address} funded ${fmtUsdc(await usdcOf(buyer.address))} (no ETH: ${await pub.getBalance({ address: buyer.address })} wei)`);

const epoch = await read<bigint>("currentEpoch");
const ep = await read<{ status: number; revenue: bigint }>("epochView", [epoch]);
const salesBefore = await read<bigint>("salesCount", [epoch]);
const vaultUsdcBefore = await usdcOf(vault);
const signer = getAddress(await read<Address>("signer"));
const cheatSalt = await deriveCheatSalt((m) => account(v.config.sellerKey).signMessage(m), vault); // same salt as the seller
console.log(`vault ${cls} ${vault}: epoch ${epoch} status ${ep.status} (1 = Open), ${salesBefore} sales, revenue ${fmtUsdc(ep.revenue)}`);

// The STOCK x402 client: x402Client + ExactEvmScheme (eip155:*) + wrapFetchWithPayment.
const client = new x402Client();
registerExactEvmScheme(client, { signer: buyer });
const pay = wrapFetchWithPayment(fetch, client);

const listing = (await (await fetch(`${sellerUrl}/questions`)).json()) as { questions: { id: string }[] };
const qids = listing.questions.slice(0, count).map((q) => q.id);
const parallel = process.argv.includes("--parallel");
const rows: Record<string, unknown>[] = [];
async function buy(q: string) {
  const t0 = Date.now();
  const res = await pay(`${sellerUrl}/answer?q=${q}`);
  if (res.status !== 200) throw new Error(`${q}: HTTP ${res.status} ${await res.text()}`);
  const body = new Uint8Array(await res.arrayBuffer());
  const hash = keccak256(body);
  const hdr = (n: string) => res.headers.get(n) as Hex;
  const nonce = hdr(H.nonce);
  const sig = hdr(H.receipt);
  const settle = decodePaymentResponseHeader(res.headers.get("PAYMENT-RESPONSE")!);
  const fields = { chainId: 421614, vault, buyer: buyer.address, nonce, responseHash: hash };
  const onchainDigest = await read<Hex>("receiptDigest", [buyer.address, nonce, hash]);
  const [saleEpoch, idxPlus1] = await read<readonly [bigint, bigint]>("saleOf", [buyer.address, nonce]);
  const [sale] = await read<readonly { buyer: Address; amount: bigint; nonce: Hex }[]>("salesPage", [saleEpoch, idxPlus1 - 1n, 1n]);
  const doc = JSON.parse(new TextDecoder().decode(body)) as { seller: string; citation: { title: string } };
  const row = {
    q,
    ms: Date.now() - t0,
    tx: settle.transaction,
    epoch: saleEpoch.toString(),
    saleIndex: (idxPlus1 - 1n).toString(),
    nonce,
    responseHash: hash,
    mode: modeFor(buyer.address, nonce, Number(process.env.CHEAT_RATE ?? 0.4), cheatSalt),
    citation: doc.citation.title,
    checks: {
      hashHeader: hdr(H.hash) === hash,
      vaultHeader: getAddress(hdr(H.vault)) === vault,
      receiptRecovers: (await recoverReceiptSigner(fields, sig)) === signer,
      digestEqualsVault: receiptDigest(fields) === onchainDigest,
      ecrecoverVaultDigest: (await recoverAddress({ hash: onchainDigest, signature: sig })) === signer,
      saleRecorded: idxPlus1 > 0n && saleEpoch === epoch && getAddress(sale.buyer) === buyer.address && sale.nonce === nonce && sale.amount === price,
      seller: doc.seller === (await read<string>("sellerName")),
    },
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}
if (parallel) await Promise.all(qids.map(buy));
else for (const q of qids) await buy(q);

// Negative: a correctly signed authorization to a NON-vault payTo is refused by the facilitator, nothing moves.
const stranger = getAddress("0x000000000000000000000000000000000000dEaD");
const reqs: PaymentRequirements = { scheme: "exact", network: "eip155:421614", asset: net.usdc, amount: price.toString(), payTo: stranger, maxTimeoutSeconds: 120, extra: { name: "USD Coin", version: "2" } };
const created = await new ExactEvmScheme(buyer).createPaymentPayload(2, reqs);
const payload = { x402Version: 2, resource: { url: `${sellerUrl}/answer`, description: "", mimeType: "application/json" }, accepted: reqs, payload: created.payload } as PaymentPayload;
const refused = (await (await fetch(`${facUrl}/settle`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: reqs }) })).json()) as { success: boolean; errorReason?: string };
const strayNonce = (created.payload as { authorization: { nonce: Hex } }).authorization.nonce;
const strayUsed = (await pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "authorizationState", args: [buyer.address, strayNonce] })) as boolean;

await new Promise((r) => setTimeout(r, 300)); // the seller appends its store line on response finish
const salesAfter = await read<bigint>("salesCount", [epoch]);
const store = new SellerStore(net.name);
const stored = store.records().filter((r) => getAddress(r.from) === buyer.address);
const summary = {
  vault,
  epoch: epoch.toString(),
  salesBefore: salesBefore.toString(),
  salesAfter: salesAfter.toString(),
  salesAdded: (salesAfter - salesBefore).toString(),
  vaultUsdcDelta: fmtUsdc((await usdcOf(vault)) - vaultUsdcBefore),
  buyerUsdcLeft: fmtUsdc(await usdcOf(buyer.address)),
  allChecks: rows.every((r) => Object.values(r.checks as Record<string, boolean>).every(Boolean)),
  storeLines: stored.length,
  storeMatches: stored.length === rows.length && stored.every((s) => rows.some((r) => r.nonce === s.nonce && r.responseHash === s.responseHash && r.epoch === s.epoch && keccak256(store.responseBytes(s)) === s.responseHash)),
  unknownPayTo: { success: refused.success, errorReason: refused.errorReason, authorizationUsed: strayUsed },
};
console.log(JSON.stringify(summary, null, 2));
writeJson(join(DATA_DIR, `demo-fork-${Date.now()}.json`), { buyer: buyer.address, rows, summary });
const ok = summary.salesAdded === String(count) && summary.allChecks && summary.storeMatches && !refused.success && !strayUsed;
console.log(ok ? "DEMO OK" : "DEMO FAILED");
process.exit(ok ? 0 : 1);
