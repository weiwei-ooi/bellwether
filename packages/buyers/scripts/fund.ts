// Funds buyer wallets with exactly the price (0.02 USDC) each from the deployer, USDC only (no ETH).
// Tops up to exactly PRICE: a wallet already holding >= PRICE is skipped, one holding less gets the difference.
// Nonce-pipelined via packages/ops sendBatch. Idempotent.
//   tsx scripts/fund.ts --network fork|arbitrumSepolia --index-range 3000-3059 [--watchdog <n answers>] [--only-watchdog] [--dry-run]
import { getAddress, type Address } from "viem";
import { clients, fmtUsdc, sendBatch, usdcAbi } from "../../ops/lib/chain.js";
import { arg, flag, networkFromArgs, PRICE, assertRpcMatches } from "../../ops/lib/config.js";
import { account, buyerAccount } from "../../ops/lib/keys.js";
import { assertFreshRange, CLASS_C_RANGE, parseRange } from "../src/target.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
const { pub } = clients(net);
const indices = parseRange(arg("index-range") ?? CLASS_C_RANGE);
assertFreshRange(indices, flag("allow-reuse"));
const deployer = account("DEPLOYER_PK");

// The watchdog buys a handful of answers itself: it needs PRICE x n.
const watchdogN = Number(arg("watchdog") ?? 0);
// --only-watchdog: top up just the watchdog (e.g. for a second round of buys after the swarm; re-running with the
// buyer range would re-fund every buyer that already spent its 0.02).
const onlyWatchdog = flag("only-watchdog");
if (onlyWatchdog && watchdogN <= 0) throw new Error("--only-watchdog needs --watchdog <n>");
const targets: { label: string; addr: Address; want: bigint }[] = onlyWatchdog
  ? []
  : indices.map((i) => ({ label: `buyer#${i}`, addr: buyerAccount(i).address, want: PRICE }));
if (watchdogN > 0) targets.push({ label: "watchdog", addr: account("WATCHDOG_PK").address, want: PRICE * BigInt(watchdogN) });

const bals = await Promise.all(targets.map((t) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [t.addr] })));
const need = targets.map((t, i) => ({ ...t, amount: t.want - bals[i] })).filter((t) => t.amount > 0n);
const total = need.reduce((s, t) => s + t.amount, 0n);
const have = await pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [deployer.address] });
console.log(`fund (${net.name}): ${need.length}/${targets.length} wallets need USDC, total ${fmtUsdc(total)}; deployer ${getAddress(deployer.address)} has ${fmtUsdc(have)}`);
if (total > have) throw new Error("deployer lacks USDC");
if (flag("dry-run") || need.length === 0) process.exit(0);
await sendBatch(
  net,
  deployer,
  need.map((t) => ({ address: net.usdc, abi: usdcAbi, functionName: "transfer", args: [t.addr, t.amount] })),
  "fund-buyers-C",
  need.map((t) => `fund ${t.label} ${fmtUsdc(t.amount)}`),
);
const after = await Promise.all(targets.map((t) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [t.addr] })));
const short = targets.filter((t, i) => after[i] < t.want);
console.log(short.length ? `WARNING: ${short.length} wallets still short` : `all ${targets.length} wallets funded`);
