// Buyer kit, step 2: the relayer submits signed orders with convertBatch (spec §2.4 steps 5-6). It drops orders that
// are expired, already used, already converted, for another converter or chain, or for a vault that is not a known
// Bellwether vault, and keeps one order per sale; simulates each chunk with eth_call and decodes the outcome; picks a gas
// limit that gives the same outcome when simulated at exactly that limit, plus Arbitrum's L1 poster gas; sends chunks of
// 10 from the gas-only REFUNDER key; and records one row per order (converted / fell-back / skipped, with the gas, the
// asset actually paid, the output and the effective price against Chainlink at that block) in
// state/refunder-status-<network>.json.
//
//   tsx scripts/convert-refunds.ts --network fork --vault A --epoch 1 [--chunk 10] [--simulate-only] [--max-gas 8000000]
//   BELLWETHER_LIVE=1 tsx scripts/convert-refunds.ts --network arbitrumSepolia --vault A --epoch 1
import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, formatEther, getAddress, parseAbi, parseEventLogs, type Abi, type Hex } from "viem";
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
  stateViewAbi,
  statusPath,
  usdc3009Abi,
  vaultFromArg,
  wethAbi,
} from "../src/config.js";
import type { SignedOrder } from "../src/order.js";
import { bpsVsOracle, effectivePrice, oracleOut } from "../src/price.js";
import { fmtOutcome, matchBatchEvents, pickExecGas, txGasLimit, type Outcome } from "../src/relay.js";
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
const maxGas = BigInt(arg("max-gas") ?? "8000000");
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
  decision:
    | "converted"
    | "fell-back"
    | "skipped"
    | "skip:expired"
    | "skip:used"
    | "skip:already"
    | "skip:foreign"
    | "skip:duplicate"
    | "skip:no-gas"
    | "simulated";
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
const liveSales = new Set<string>();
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
  // one order per sale and run: a second live order for the same refund could only revert AlreadyConverted
  const sale = `${o.order.vault.toLowerCase()}:${o.order.buyer.toLowerCase()}:${o.order.saleNonce.toLowerCase()}`;
  if (liveSales.has(sale)) {
    rows.push(rowOf(o, "skip:duplicate"));
    continue;
  }
  liveSales.add(sale);
  live.push(o);
}

// The pool's price against the seeded range: a price pushed above the range (free while that region holds no
// liquidity) makes the first swap of the run scan down through it, which the gas search below pays for.
const [, poolTick] = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] });
const seededTop = s.pool?.mint?.tickUpper;
if (seededTop !== undefined && poolTick > seededTop)
  console.log(`  pool tick ${poolTick} is ${poolTick - seededTop} ticks above the seeded range [.., ${seededTop}]: the first swap scans down to it`);

// Arbitrum charges the L1 data (poster) gas out of the tx gas limit, before execution. anvil has no NodeInterface.
const nodeInterfaceAbi = parseAbi([
  "function gasEstimateL1Component(address to, bool contractCreation, bytes data) payable returns (uint64 gasEstimateForL1, uint256 baseFee, uint256 l1BaseFeeEstimate)",
]);
async function l1PosterGas(data: Hex): Promise<bigint> {
  if (net.isFork) return 0n;
  const { result } = await pub.simulateContract({
    account: relayer.address,
    address: "0x00000000000000000000000000000000000000C8",
    abi: nodeInterfaceAbi,
    functionName: "gasEstimateL1Component",
    args: [converter!, false, data],
  });
  return result[0];
}
async function simulate(data: Hex, gas: bigint): Promise<Outcome> {
  const r = await pub.call({ account: relayer.address, to: converter, data, gas });
  const [c, f, k] = decodeFunctionResult({ abi: converterAbi, functionName: "convertBatch", data: r.data ?? "0x" } as never) as unknown as [bigint, bigint, bigint];
  return { converted: c, fellBack: f, skipped: k };
}

// ---------------------------------------------------------------- relay in chunks
type Gas = { tx: Hex; orders: number; gasUsed: string; gasLimit: string; costWei: string; l1Note?: string };
const txs: Gas[] = [];
for (let i = 0; i < live.length; i += chunk) {
  const part = live.slice(i, i + chunk);
  const args = [part.map((x) => x.order), part.map((x) => x.sig)] as const;
  const data = encodeFunctionData({ abi: converterAbi, functionName: "convertBatch", args } as never);
  // the outcome with ample gas, then the gas limit that gives the same outcome (src/relay.ts pickExecGas)
  const want = await simulate(data, 30_000_000n);
  console.log(`  simulate chunk ${i / chunk + 1} (${part.length} orders, 30M gas): ${fmtOutcome(want)}`);
  if (flag("simulate-only")) {
    part.forEach((o) => rows.push(rowOf(o, "simulated")));
    continue;
  }
  if (want.converted + want.fellBack === 0n) {
    console.log("    every order would be skipped: not sent");
    part.forEach((o) => rows.push({ ...rowOf(o, "skipped"), reason: "simulation: every order of the chunk is skipped; not sent" }));
    continue;
  }
  const picked = await pickExecGas(part.length, want, (g) => simulate(data, g), maxGas, console.log);
  if (!picked) {
    console.log(`    at --max-gas ${maxGas} the outcome differs from the one with ample gas; not sent`);
    part.forEach((o) => rows.push({ ...rowOf(o, "skip:no-gas"), reason: `needs more than ${maxGas} gas (pool price far from the seeded range?)` }));
    continue;
  }
  const exec = picked.gas;
  const l1 = await l1PosterGas(data);
  const gas = txGasLimit(exec, l1);
  const hash = await wallet(relayer).sendTransaction({ to: converter, data, gas, chain: undefined } as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`convertBatch reverted: ${hash}`);
  txs.push({
    tx: hash,
    orders: part.length,
    gasUsed: r.gasUsed.toString(),
    gasLimit: gas.toString(),
    costWei: (r.gasUsed * r.effectiveGasPrice).toString(),
    l1Note: `execution limit ${exec}, L1 poster gas estimate ${l1}${net.isFork ? " (fork: none)" : ""}`,
  });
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
  // one event per order, in batch order (src/relay.ts matchBatchEvents): two orders of one sale never share an event
  const hits = matchBatchEvents(
    part.map((o) => ({ vault: o.order.vault, buyer: o.order.buyer, saleIndex: o.saleIndex, orderNonce: o.orderNonce })),
    ev,
  );
  for (const [k, o] of part.entries()) {
    const row = rowOf(o, "skipped");
    row.tx = hash;
    const hit = hits[k];
    const conv = hit?.eventName === "RefundConverted" ? hit : undefined;
    const fell = hit?.eventName === "ConversionFellBack" ? hit : undefined;
    const skip = hit?.eventName === "OrderSkipped" ? hit : undefined;
    if (conv) {
      const out = conv.args.amountOut as bigint;
      row.decision = "converted";
      // the asset actually paid (WETH when the buyer rejected native ETH), not the one the order asked for
      row.assetOut = getAddress(String(conv.args.assetOut)) === getAddress(ADDR.weth) ? "weth" : "eth";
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
