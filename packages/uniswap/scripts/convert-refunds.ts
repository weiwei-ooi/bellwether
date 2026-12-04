// Buyer kit, step 2: the relayer submits signed orders with convertBatch (spec §2.4 steps 5-6). It drops orders that
// are expired, already used, already converted, for another converter or chain, or for a vault that is not a known
// Bellwether vault; simulates each chunk with eth_call; sends chunks of 10 from the gas-only REFUNDER key; and records
// one row per order (converted / fell-back / skipped, with the gas, the output and the effective price against
// Chainlink at that block) in state/refunder-status-<network>.json.
//
//   tsx scripts/convert-refunds.ts --network fork --vault A --epoch 1 [--chunk 10] [--simulate-only]
//   BELLWETHER_LIVE=1 tsx scripts/convert-refunds.ts --network arbitrumSepolia --vault A --epoch 1
import { decodeErrorResult, encodeFunctionData, formatEther, getAddress, parseEventLogs, type Abi, type Hex } from "viem";
import { clients } from "@bellwether/ops/lib/chain.js";
import { arg, flag, networkFromArgs, readJson, writeJson } from "@bellwether/ops/lib/config.js";
import { account, ensureExtraKeys } from "@bellwether/ops/lib/keys.js";
import {
  ADDR,
  POOL_ID,
  assertAnvilIfFork,
  chainlinkAbi,
  converterAbi,
  knownVaults,
  loadState,
  ordersPath,
  poolManagerAbi,
  statusPath,
  usdc3009Abi,
  vaultFromArg,
  wethAbi,
} from "../src/config.js";
import type { SignedOrder } from "../src/order.js";
import { bpsVsOracle, effectivePrice, oracleOut } from "../src/price.js";
import { readOrders } from "../src/signer.js";

const net = networkFromArgs();
await assertAnvilIfFork(net);
const { pub, wallet } = clients(net);
const chainId = await pub.getChainId();
const s = loadState(net);
const converter = s.converter?.address;
if (!converter) throw new Error(`no converter in state/${net.name}.json`);
ensureExtraKeys();
const relayer = account("REFUNDER_PK");
const vault = vaultFromArg(net, arg("vault") ?? "A");
const epoch = Number(arg("epoch") ?? "1");
const chunk = Number(arg("chunk") ?? "10");
const known = new Set(Object.values(knownVaults(net)).map((a) => a.toLowerCase()));
const file = arg("orders") ?? ordersPath(net, vault.name, epoch);
const now = (await pub.getBlock()).timestamp;

// the PoolManager's and the vault-side errors a fallback reason can carry, for readable rows
const reasonAbi = [
  ...(converterAbi as Abi),
  ...([
    { type: "error", name: "PriceLimitAlreadyExceeded", inputs: [{ type: "uint160" }, { type: "uint160" }] },
    { type: "error", name: "PoolNotInitialized", inputs: [] },
    { type: "error", name: "Error", inputs: [{ type: "string" }] },
  ] as Abi),
];
const readReason = (data: Hex) => {
  if (!data || data === "0x") return "(empty: out of gas?)";
  try {
    const d = decodeErrorResult({ abi: reasonAbi, data });
    return `${d.errorName}(${(d.args ?? []).map(String).join(", ")})`;
  } catch {
    return data.slice(0, 10);
  }
};

type Row = {
  label: string;
  buyer: string;
  saleIndex: number;
  orderNonce: Hex;
  usdcIn: string;
  assetOut: "eth" | "weth";
  decision: "converted" | "fell-back" | "skipped" | "skip:expired" | "skip:used" | "skip:already" | "skip:foreign" | "simulated";
  tx?: Hex;
  amountOut?: string;
  effectivePrice?: number;
  chainlink?: number;
  bpsWorseThanChainlink?: number;
  reason?: string;
};
const rows: Row[] = [];
const rowOf = (o: SignedOrder, decision: Row["decision"]): Row => ({
  label: o.label,
  buyer: o.order.buyer,
  saleIndex: o.saleIndex,
  orderNonce: o.orderNonce,
  usdcIn: o.refund.toString(),
  assetOut: o.order.assetOut === ADDR.weth ? "weth" : "eth",
  decision,
});

// ---------------------------------------------------------------- filter
const orders = readOrders(file);
console.log(`convert-refunds on ${net.name}: ${orders.length} order(s) in ${file}`);
console.log(`  relayer ${relayer.address}  ${formatEther(await pub.getBalance({ address: relayer.address }))} ETH, converter ${converter}`);
const live: SignedOrder[] = [];
const seen = new Set<string>();
for (const o of orders) {
  if (seen.has(o.orderNonce)) continue;
  seen.add(o.orderNonce);
  if (getAddress(o.converter) !== getAddress(converter) || o.chainId !== chainId || !known.has(o.order.vault.toLowerCase())) {
    rows.push(rowOf(o, "skip:foreign"));
    continue;
  }
  if (o.order.validBefore <= now + 30n) {
    rows.push(rowOf(o, "skip:expired"));
    continue;
  }
  const used = await pub.readContract({ address: ADDR.usdc, abi: usdc3009Abi, functionName: "authorizationState", args: [o.order.buyer, o.orderNonce] });
  if (used) {
    rows.push(rowOf(o, "skip:used"));
    continue;
  }
  const conv = (await pub.readContract({ address: converter, abi: converterAbi, functionName: "converted", args: [o.order.vault, o.order.buyer, o.order.saleNonce] } as never)) as boolean;
  if (conv) {
    rows.push(rowOf(o, "skip:already"));
    continue;
  }
  live.push(o);
}

// ---------------------------------------------------------------- relay in chunks
type Gas = { tx: Hex; orders: number; gasUsed: string; gasLimit: string; costWei: string; l1Note?: string };
const txs: Gas[] = [];
for (let i = 0; i < live.length; i += chunk) {
  const part = live.slice(i, i + chunk);
  const args = [part.map((x) => x.order), part.map((x) => x.sig)] as const;
  const data = encodeFunctionData({ abi: converterAbi, functionName: "convertBatch", args } as never);
  const sim = await pub.call({ account: relayer.address, to: converter, data, gas: 30_000_000n });
  console.log(`  simulate chunk ${i / chunk + 1}: ${sim.data ? "ok" : "no data"} (${part.length} orders)`);
  if (flag("simulate-only")) {
    part.forEach((o) => rows.push(rowOf(o, "simulated")));
    continue;
  }
  // 350k per order + 150k; on Arbitrum the limit must also cover the L1 data gas, so never below estimate × 1.25
  const floor = 350_000n * BigInt(part.length) + 150_000n;
  const est = await pub.estimateGas({ account: relayer.address, to: converter, data });
  const gas = (est * 5n) / 4n > floor ? (est * 5n) / 4n : floor;
  const hash = await wallet(relayer).sendTransaction({ to: converter, data, gas, chain: undefined } as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`convertBatch reverted: ${hash}`);
  txs.push({ tx: hash, orders: part.length, gasUsed: r.gasUsed.toString(), gasLimit: gas.toString(), costWei: (r.gasUsed * r.effectiveGasPrice).toString() });
  console.log(`  convertBatch ${hash}: gas ${r.gasUsed} (limit ${gas}) for ${part.length} orders`);

  const [, answer] = await pub.readContract({ address: ADDR.chainlinkEthUsd, abi: chainlinkAbi, functionName: "latestRoundData", blockNumber: r.blockNumber });
  const ev = parseEventLogs({ abi: converterAbi, logs: r.logs.filter((l) => getAddress(l.address) === getAddress(converter)) }) as unknown as {
    eventName: string;
    args: Record<string, unknown>;
  }[];
  const swaps = parseEventLogs({ abi: poolManagerAbi, logs: r.logs, eventName: "Swap" }).filter((l) => l.args.id === POOL_ID).length;
  const auths = parseEventLogs({ abi: usdc3009Abi, logs: r.logs, eventName: "AuthorizationUsed" }).length;
  // WETH on Arbitrum Sepolia is the bridged aeWETH (a proxy): withdraw burns, i.e. Transfer(converter, 0x0), and emits
  // no WETH9-style Withdrawal event. Count either.
  const wethLogs = r.logs.filter((l) => getAddress(l.address) === getAddress(ADDR.weth));
  const withdrawals =
    parseEventLogs({ abi: wethAbi, logs: wethLogs, eventName: "Withdrawal" }).length +
    parseEventLogs({ abi: wethAbi, logs: wethLogs, eventName: "Transfer" }).filter(
      (l) => getAddress(l.args.from) === getAddress(converter) && l.args.to === "0x0000000000000000000000000000000000000000",
    ).length;
  console.log(`    logs: ${auths} AuthorizationUsed, ${swaps} PoolManager Swap on ${POOL_ID.slice(0, 10)}…, ${withdrawals} WETH unwrap (burn)`);
  for (const o of part) {
    const row = rowOf(o, "skipped");
    row.tx = hash;
    const buyer = o.order.buyer.toLowerCase();
    const conv = ev.find((e) => e.eventName === "RefundConverted" && String(e.args.buyer).toLowerCase() === buyer && Number(e.args.saleIndex) === o.saleIndex);
    const fell = ev.find((e) => e.eventName === "ConversionFellBack" && String(e.args.buyer).toLowerCase() === buyer && Number(e.args.saleIndex) === o.saleIndex);
    const skip = ev.find((e) => e.eventName === "OrderSkipped" && e.args.orderNonce === o.orderNonce);
    if (conv) {
      const out = conv.args.amountOut as bigint;
      row.decision = "converted";
      row.amountOut = out.toString();
      row.effectivePrice = effectivePrice(o.refund, out);
      row.chainlink = Number(answer) / 1e8;
      row.bpsWorseThanChainlink = bpsVsOracle(out, oracleOut(o.refund, answer));
    } else if (fell) {
      row.decision = "fell-back";
      row.reason = readReason(fell.args.reason as Hex);
    } else if (skip) {
      row.reason = readReason(skip.args.reason as Hex);
    }
    rows.push(row);
  }
}

// ---------------------------------------------------------------- report
const status = readJson<{ runs: unknown[] }>(statusPath(net), { runs: [] });
status.runs.push({ at: new Date().toISOString(), vault: vault.name, epoch, converter, relayer: relayer.address, txs, rows });
writeJson(statusPath(net), status);
for (const r of rows) {
  const px = r.effectivePrice ? `  ${r.amountOut} wei, ${r.effectivePrice.toFixed(2)} USDC/ETH vs Chainlink ${r.chainlink?.toFixed(2)} (${r.bpsWorseThanChainlink} bps)` : "";
  console.log(`  ${r.label.padEnd(9)} sale ${String(r.saleIndex).padStart(3)} -> ${r.assetOut.padEnd(4)} ${r.decision}${px}${r.reason ? `  ${r.reason}` : ""}`);
}
const count = (d: Row["decision"]) => rows.filter((r) => r.decision === d).length;
console.log(`converted ${count("converted")}, fell back ${count("fell-back")}, skipped ${rows.length - count("converted") - count("fell-back")}`);
console.log(`relayer now ${formatEther(await pub.getBalance({ address: relayer.address }))} ETH`);
