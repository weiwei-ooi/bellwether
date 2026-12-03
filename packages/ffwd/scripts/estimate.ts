// Real-network ETH estimate for the FAST-FORWARD demo from the fork's gas log
// (packages/ops/state/ffwd-fork-gas.json). Like packages/ops/scripts/estimate.ts: anvil charges no Arbitrum
// L1 data fee, so for one tx per label it asks Arbitrum Sepolia's NodeInterface (0xC8, eth_call only, nothing
// is sent) for gasEstimateL1Component and scales it per calldata byte. Fork-only rows (impersonation) are skipped.
//   tsx scripts/estimate.ts [--rpc http://127.0.0.1:8553] [--gwei 0.02]
import { createPublicClient, http, parseAbi, type Hex } from "viem";
import { arg, NETWORKS, type NetworkName } from "../../ops/lib/config.js";
import { clients, gasRows } from "../../ops/lib/chain.js";

const fork = { ...NETWORKS.fork, name: "ffwd-fork" as NetworkName, rpcUrl: arg("rpc") ?? process.env.FFWD_FORK_RPC ?? "http://127.0.0.1:8553" };
const { pub } = clients(fork);
const real = createPublicClient({ transport: http(NETWORKS.arbitrumSepolia.rpcUrl) });
const nodeInterface = parseAbi(["function gasEstimateL1Component(address to, bool contractCreation, bytes data) payable returns (uint64 gasEstimateForL1, uint256 baseFee, uint256 l1BaseFeeEstimate)"]);
const all = gasRows(fork);
const start = all.map((r) => r.label).lastIndexOf("deploy MockArbitrator (ffwd)");
const rows = all.slice(Math.max(0, start)).filter((r) => r.step !== "fork-only");
const liveGp = await real.getGasPrice();
const gp = arg("gwei") ? BigInt(Math.round(Number(arg("gwei")) * 1e9)) : liveGp > 20_000_000n ? liveGp : 20_000_000n;

const ratio = new Map<string, number>();
type G = { n: number; l2: bigint; l1: bigint };
const once: G = { n: 0, l2: 0n, l1: 0n };
const perEpoch = new Map<string, G>();
let epochs = 0;
for (const r of rows) {
  const tx = await pub.getTransaction({ hash: r.tx });
  const kind = r.label.split(/[ #(]/).slice(0, 2).join(" ");
  const bytes = Math.max((tx.input.length - 2) / 2, 1);
  if (!ratio.has(kind)) {
    const { result } = await real.simulateContract({
      address: "0x00000000000000000000000000000000000000C8",
      abi: nodeInterface,
      functionName: "gasEstimateL1Component",
      args: [tx.to ?? "0x0000000000000000000000000000000000000000", tx.to === null, tx.input as Hex],
    });
    ratio.set(kind, Number(result[0]) / bytes);
  }
  const l1 = BigInt(Math.round(ratio.get(kind)! * bytes));
  if (r.step === "ffwd-commit") epochs++;
  const g = r.step === "ffwd-deploy" ? once : (perEpoch.get(r.step) ?? { n: 0, l2: 0n, l1: 0n });
  g.n++;
  g.l2 += BigInt(r.gasUsed);
  g.l1 += l1;
  if (r.step !== "ffwd-deploy") perEpoch.set(r.step, g);
}
const eth = (w: bigint) => (Number(w) / 1e18).toFixed(6);
console.log(`gas price ${Number(gp) / 1e9} gwei (live ${Number(liveGp) / 1e9}); ${epochs} epoch(s) in the log`);
console.log(`one-time deploy (MockArbitrator, FfwdEvidenceModule, vault, setTemplateId, addConsumer): ${once.n} txs, ${once.l2 + once.l1} gas -> ${eth((once.l2 + once.l1) * gp)} ETH`);
let tot = 0n;
for (const [s, g] of perEpoch) {
  tot += g.l2 + g.l1;
  console.log(`  ${s.padEnd(15)} ${String(g.n / Math.max(epochs, 1)).padStart(4)} txs/epoch  ${((g.l2 + g.l1) / BigInt(Math.max(epochs, 1))).toString().padStart(9)} gas/epoch`);
}
const per = tot / BigInt(Math.max(epochs, 1));
console.log(`per demo epoch: ${per} gas -> ${eth(per * gp)} ETH gas + 4 gwei fee pool + VRF request (paid from the subscription)`);
console.log(`first live run total: ${eth((once.l2 + once.l1 + per) * gp)} ETH (+ 0.12 USDC to buyers, mostly returned to the seller)`);
