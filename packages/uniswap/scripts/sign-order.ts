// Buyer kit, step 1: sign conversion orders for paid refunds (spec §2.4 steps 2-4). Reads each buyer's preference
// (its ENS name's ENSIP-31 payment-preference if config/refund-prefs.json gives it a name, else the config file),
// skips what should not be converted, quotes with the v4 Quoter, refuses when the quote is more than --max-worse-bps
// worse than Chainlink, and signs ReceiveWithAuthorization with nonce = converter.orderNonce(order). Gasless.
//
//   tsx scripts/sign-order.ts --network fork --vault A --epoch 1 --index-range 3000-3004 [--named WATCHDOG_PK]
//        [--asset eth|weth|usdc] [--slippage-bps 100] [--max-worse-bps 500] [--min-out-override <wei>] [--ttl 3600]
//
// ENS reads go to ENS_RPC_URL (Sepolia; a Sepolia anvil fork in the rehearsal). --no-ens skips them.
import { arg, flag, networkFromArgs } from "@bellwether/ops/lib/config.js";
import { account, buyerAccount, type KeyName } from "@bellwether/ops/lib/keys.js";
import type { LocalAccount } from "viem";
import { PREFS_FILE, assertAnvilIfFork, loadState, vaultFromArg } from "../src/config.js";
import { loadPrefsFile } from "../src/prefs.js";
import { ensReaderFromEnv, signOrders, type Wallet } from "../src/signer.js";
import type { Asset } from "../src/plan.js";

const net = networkFromArgs();
await assertAnvilIfFork(net);
const s = loadState(net);
const converter = (arg("converter") ?? s.converter?.address) as `0x${string}` | undefined;
if (!converter) throw new Error(`no converter in state/${net.name}.json: run scripts/deploy.ts first (or pass --converter)`);
const vault = vaultFromArg(net, arg("vault") ?? "A");
const epoch = Number(arg("epoch") ?? "1");
const prefs = loadPrefsFile(PREFS_FILE);

const wallets: Wallet[] = [];
const range = arg("index-range");
if (range) {
  const [a, b] = range.split("-").map(Number);
  for (let i = a; i <= (b ?? a); i++) wallets.push({ label: `hd:${i}`, account: buyerAccount(i) as LocalAccount, hdIndex: i });
}
for (const key of (arg("named") ?? "").split(",").filter(Boolean)) {
  const entry = prefs.named.find((n) => n.key === key);
  wallets.push({ label: key.replace(/_PK$/, "").toLowerCase(), account: account(key as KeyName), ens: entry?.ens, asset: entry?.asset });
}
if (!wallets.length) throw new Error("no wallets: pass --index-range a-b and/or --named KEY_PK");

const asset = arg("asset") as Asset | undefined;
if (asset && !["eth", "weth", "usdc"].includes(asset)) throw new Error("--asset eth|weth|usdc");
const minOutOverride = arg("min-out-override");

console.log(`sign-order on ${net.name}: vault ${vault.name} ${vault.address} epoch ${epoch}, converter ${converter}, ${wallets.length} wallet(s)`);
const rows = await signOrders({
  net,
  vault,
  epoch,
  converter,
  wallets,
  prefs,
  assetOverride: asset,
  slippageBps: BigInt(arg("slippage-bps") ?? "100"),
  maxWorseBps: BigInt(arg("max-worse-bps") ?? "500"),
  minOutOverride: minOutOverride ? BigInt(minOutOverride) : undefined,
  ttlSeconds: Number(arg("ttl") ?? "3600"),
  ensReader: flag("no-ens") ? null : ensReaderFromEnv(),
});
for (const r of rows) {
  const q = r.quote ? ` quote ${r.quote} wei (oracle ${r.oracleOut})` : "";
  const m = r.minOut ? ` minOut ${r.minOut}` : "";
  console.log(`  ${r.wallet.padEnd(9)} sale ${String(r.saleIndex).padStart(3)}  refund ${r.refund.padStart(6)}  ${r.pref.padEnd(4)} (${r.prefSource})  ${r.decision}${q}${m}`);
}
const n = rows.filter((r) => r.decision === "sign").length;
console.log(`signed ${n} order(s); ${rows.length - n} not signed`);
