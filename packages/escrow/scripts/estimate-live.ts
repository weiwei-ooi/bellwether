// Live cost estimate for one escrow class, from a finished fork rehearsal (read-only on both networks).
//   ESCROW_FORK_RPC_URL=http://127.0.0.1:8744 tsx scripts/estimate-live.ts [--live-rpc URL] [--buyers 9]
// The fork's receipts give each transaction's L2 execution gas. Arbitrum also charges an L1 data component that an
// anvil fork does not model, so every rehearsal transaction's calldata is priced on the real network with the
// NodeInterface's gasEstimateL1Component (an eth_call: nothing is sent). Live-only steps the fork skipped
// (passPeriod/executeRuling, addConsumer, funding transfers) use the exact rail's live medians from
// packages/ops/state/arbitrumSepolia-gas.json. Writes data/escrow-live-estimate.json.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, decodeFunctionResult, encodeFunctionData, formatEther, getAddress, http, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";
import { coreAbi } from "../src/abi.js";
import { arg, ARBITRATOR_EXTRA_DATA, ESCROW_PKG_DIR, KLEROS_CORE, NETS, readJson, REPO_DIR, writeJson, type EscrowDeployment } from "../src/config.js";
import { CLASS_E } from "../src/deploy.js";
import { escrowKeys } from "../src/keys.js";

const NODE_INTERFACE = "0x00000000000000000000000000000000000000C8" as const;
const niAbi = parseAbi(["function gasEstimateL1Component(address to, bool contractCreation, bytes data) payable returns (uint64 gasEstimateForL1, uint256 baseFee, uint256 l1BaseFeeEstimate)"]);

const fork = NETS.fork;
const liveRpc = arg("live-rpc") ?? process.env.ARB_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc";
if (liveRpc === fork.rpcUrl || /127\.0\.0\.1|localhost/.test(liveRpc)) throw new Error("--live-rpc must be the real Arbitrum Sepolia RPC (read-only calls)");
const liveBuyers = Number(arg("buyers") ?? 9);
/** Arbitrum Sepolia's L1 data price moves a lot: 0 on 4 Dec, but on 3 Dec the exact rail's live receipts were up to
 *  9.6x the fork's gas (Case files), 5.6x (disclose), 3.1x (deploy). The budget multiplies gas by this headroom. */
const headroom = Number(arg("l1-headroom") ?? 10);
const fpub = createPublicClient({ transport: http(fork.rpcUrl) });
const lpub = createPublicClient({ transport: http(liveRpc, { retryCount: 5, retryDelay: 500 }) });
if (!/anvil/i.test(String(await fpub.request({ method: "web3_clientVersion" as never })))) throw new Error(`${fork.rpcUrl} is not an anvil fork`);
if ((await lpub.getChainId()) !== 421614) throw new Error("live RPC is not Arbitrum Sepolia");

const d = readJson<EscrowDeployment | null>(join(process.env.ESCROW_STATE_DIR ?? join(ESCROW_PKG_DIR, "state"), "fork-escrow-deployment.json"), null);
if (!d) throw new Error("no fork deployment: run scripts/demo.ts --fork on this fork first");
const k = await escrowKeys(fork, 20);
const role = new Map<string, string>([
  [k.keeper.address, "keeper"],
  [k.signer.address, "signer"],
  [k.relayer.address, "relayer"],
  ...k.buyers.map((b) => [b.address, "buyer"] as [string, string]),
]);

// ---------------------------------------------------------------- every rehearsal tx, L2 gas + live L1 component
type Row = { block: number; from: Address; role: string; to: Address | null; selector: string; bytes: number; l2Gas: number; l1Gas: number };
const rows: Row[] = [];
const latest = Number(await fpub.getBlockNumber());
let liveBaseFee = 0n;
let l1BaseFee = 0n;
for (let b = Number(d.deployBlock); b <= latest; b++) {
  const blk = await fpub.getBlock({ blockNumber: BigInt(b), includeTransactions: true });
  for (const tx of blk.transactions) {
    if (typeof tx === "string") continue;
    const r = await fpub.getTransactionReceipt({ hash: tx.hash });
    const data = encodeFunctionData({ abi: niAbi, functionName: "gasEstimateL1Component", args: [tx.to ?? "0x0000000000000000000000000000000000000000", tx.to === null, tx.input] });
    const out = await lpub.call({ to: NODE_INTERFACE, data });
    const [l1, base, l1base] = decodeFunctionResult({ abi: niAbi, functionName: "gasEstimateL1Component", data: out.data as Hex });
    liveBaseFee = base;
    l1BaseFee = l1base;
    const from = getAddress(tx.from);
    rows.push({ block: b, from, role: role.get(from) ?? "fork-only", to: tx.to ? getAddress(tx.to) : null, selector: tx.input.slice(0, 10), bytes: (tx.input.length - 2) / 2, l2Gas: Number(r.gasUsed), l1Gas: Number(l1) });
  }
}
// Buyer A's reclaim is fork-only (the live run shows no expiry); the second settleBatch is kept (a live run may need
// a second settle too). Everything a fork-only account sent (impersonated coordinator, KlerosCore, sub owner) is
// excluded: live, Chainlink and Kleros pay for those.
const reclaimSel = toFunctionSelector("reclaim((address,address,address,address,uint120,uint48,uint48,uint48,uint16,uint16,address,uint256))");
const live = rows.filter((r) => r.role !== "fork-only" && r.selector !== reclaimSel);

// ---------------------------------------------------------------- live-only steps (exact rail's live medians)
const opsGas = join(REPO_DIR, "packages", "ops", "state", "arbitrumSepolia-gas.json");
const opsRows = existsSync(opsGas) ? (JSON.parse(readFileSync(opsGas, "utf8")) as { label: string; gasUsed: string }[]) : [];
const median = (re: RegExp, fallback: number) => {
  const g = opsRows.filter((r) => re.test(r.label)).map((r) => Number(r.gasUsed)).sort((a, b) => a - b);
  return g.length ? g[Math.floor(g.length / 2)] : fallback;
};
const passPeriodGas = median(/^passPeriod\(/, 140_000);
const executeRulingGas = median(/^executeRuling\(/, 125_000);
const addConsumerGas = median(/^addConsumer /, 215_000);
const usdcTransferGas = median(/^fund buyer\d+ /, 111_000);
const ethTransferGas = median(/^gas (SELLER|WATCHDOG|FACILITATOR)/, 109_000);

const nDisputes = CLASS_E.k + CLASS_E.spares; // worst case: one refusal, the spare is filed too
const arbitrationCost = await lpub.readContract({ address: KLEROS_CORE, abi: coreAbi, functionName: "arbitrationCost", args: [ARBITRATOR_EXTRA_DATA] });
const gasPrice = await lpub.getGasPrice();
const price = gasPrice > liveBaseFee ? gasPrice : liveBaseFee;

const perAuthorize = live.filter((r) => r.role === "relayer");
const authAvg = perAuthorize.length ? perAuthorize.reduce((s, r) => s + r.l2Gas + r.l1Gas, 0) / perAuthorize.length : 0;
const sum = (rs: Row[]) => rs.reduce((s, r) => s + r.l2Gas + r.l1Gas, 0);
const keeperGas = sum(live.filter((r) => r.role === "keeper")) + nDisputes * (3 * passPeriodGas + executeRulingGas);
const signerGas = sum(live.filter((r) => r.role === "signer"));
const relayerGas = Math.ceil(authAvg * liveBuyers);
const deployerGas = addConsumerGas + 3 * ethTransferGas + liveBuyers * usdcTransferGas;
const wei = (g: number) => BigInt(Math.ceil(g)) * price;
const budget = (g: number, extra = 0n) => formatEther(wei(g * headroom) + extra);
const feesWei = arbitrationCost * BigInt(nDisputes);
const est = {
  v: 1,
  generatedAt: new Date().toISOString(),
  method:
    "L2 execution gas from the fork rehearsal's receipts + the L1 data component of the same calldata priced live by NodeInterface.gasEstimateL1Component; keeper adds 3 passPeriod + 1 executeRuling per dispute (exact rail live medians); priced at the live gas price. Read-only: nothing was sent.",
  live: { gasPriceWei: price.toString(), l2BaseFeeWei: liveBaseFee.toString(), l1BaseFeeEstimateWei: l1BaseFee.toString(), arbitrationCostWei: arbitrationCost.toString(), block: (await lpub.getBlockNumber()).toString() },
  budgetNote: `budgetEth = gas x ${headroom} (L1 data headroom, see the exact rail's 3 Dec receipts) + arbitration fees; fund to the budget, the rest stays on the keys`,
  assumptions: { buyers: liveBuyers, priceUsdc: Number(CLASS_E.price) / 1e6, disputesWorstCase: nDisputes, passPeriodGas, executeRulingGas, addConsumerGas, usdcTransferGas, ethTransferGas, rehearsalAuthorizes: rows.filter((r) => r.role === "relayer").length },
  perKey: {
    keeper: { gas: keeperGas, gasWei: wei(keeperGas).toString(), feesWei: feesWei.toString(), totalWei: (wei(keeperGas) + feesWei).toString(), totalEth: formatEther(wei(keeperGas) + feesWei), budgetEth: budget(keeperGas, feesWei) },
    signer: { gas: signerGas, gasWei: wei(signerGas).toString(), totalEth: formatEther(wei(signerGas)), budgetEth: budget(signerGas) },
    relayer: { gas: relayerGas, gasWei: wei(relayerGas).toString(), totalEth: formatEther(wei(relayerGas)), budgetEth: budget(relayerGas) },
    deployer: { gas: deployerGas, gasWei: wei(deployerGas).toString(), totalEth: formatEther(wei(deployerGas)), budgetEth: budget(deployerGas) },
    buyers: { usdcEach: Number(CLASS_E.price) / 1e6, usdcTotal: (Number(CLASS_E.price) * liveBuyers) / 1e6, ethEach: 0 },
  },
  totalEth: formatEther(wei(keeperGas + signerGas + relayerGas + deployerGas) + feesWei),
  budgetEth: budget(keeperGas + signerGas + relayerGas + deployerGas, feesWei),
  totalEthGasOnly: formatEther(wei(keeperGas + signerGas + relayerGas + deployerGas)),
  rows: live.map((r) => ({ ...r, liveWei: wei(r.l2Gas + r.l1Gas).toString() })),
};
writeJson(join(ESCROW_PKG_DIR, "data", "escrow-live-estimate.json"), est);
console.log(`live gas price ${price} wei, L1 base fee estimate ${l1BaseFee} wei, arbitrationCost ${formatEther(arbitrationCost)} ETH`);
for (const r of live) console.log(`  ${r.role.padEnd(8)} ${r.selector} ${String(r.bytes).padStart(6)} B  L2 ${String(r.l2Gas).padStart(8)}  L1 ${String(r.l1Gas).padStart(8)}`);
for (const [n, v] of Object.entries(est.perKey)) console.log(`${n.padEnd(8)} ${JSON.stringify(v)}`);
console.log(`total ${est.totalEth} ETH (gas only ${est.totalEthGasOnly} ETH), budget ${est.budgetEth} ETH (gas x ${headroom}) + ${est.perKey.buyers.usdcTotal} USDC; data/escrow-live-estimate.json`);
