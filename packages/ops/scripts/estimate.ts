// Estimates what the real run costs from the fork rehearsal's gas log (state/fork-gas.json).
// anvil does not charge Arbitrum's L1 data component, so for one representative tx per label the
// script asks Arbitrum Sepolia's NodeInterface (0xC8, eth_call only, nothing is sent) for
// gasEstimateL1Component and scales it per calldata byte to the other txs with that label.
//   tsx scripts/estimate.ts [--gwei 0.02]
import { createPublicClient, http, parseAbi, type Hex } from "viem";
import { arg, NETWORKS } from "../lib/config.js";
import { clients, gasRows } from "../lib/chain.js";

const fork = NETWORKS.fork;
const { pub } = clients(fork);
const real = createPublicClient({ transport: http(NETWORKS.arbitrumSepolia.rpcUrl) });
const nodeInterface = parseAbi(["function gasEstimateL1Component(address to, bool contractCreation, bytes data) payable returns (uint64 gasEstimateForL1, uint256 baseFee, uint256 l1BaseFeeEstimate)"]);
const all = gasRows(fork);
const start = all.map((r) => r.label).lastIndexOf("createSubscription");
const rows = all.slice(Math.max(0, start)).filter((r) => r.step !== "fork-only");
const liveGp = await real.getGasPrice();
const gp = arg("gwei") ? BigInt(Math.round(Number(arg("gwei")) * 1e9)) : liveGp;

type G = { n: number; l2: bigint; bytes: number; l1: bigint };
const perLabel = new Map<string, { ratio: number; l1BaseFee: bigint }>();
const perStep = new Map<string, G>();
for (const r of rows) {
  const tx = await pub.getTransaction({ hash: r.tx });
  const kind = r.label.split(/[ #]/)[0];
  const bytes = (tx.input.length - 2) / 2;
  if (!perLabel.has(kind)) {
    const { result } = await real.simulateContract({
      address: "0x00000000000000000000000000000000000000C8",
      abi: nodeInterface,
      functionName: "gasEstimateL1Component",
      args: [tx.to ?? "0x0000000000000000000000000000000000000000", tx.to === null, tx.input as Hex],
    });
    perLabel.set(kind, { ratio: Number(result[0]) / Math.max(bytes, 1), l1BaseFee: result[2] });
  }
  const l1 = BigInt(Math.round(perLabel.get(kind)!.ratio * Math.max(bytes, 1)));
  const g = perStep.get(r.step) ?? { n: 0, l2: 0n, bytes: 0, l1: 0n };
  g.n++;
  g.l2 += BigInt(r.gasUsed);
  g.l1 += l1;
  g.bytes += bytes;
  perStep.set(r.step, g);
}
const eth = (w: bigint) => (Number(w) / 1e18).toFixed(6);
let tl2 = 0n,
  tl1 = 0n;
console.log(`gas price ${Number(gp) / 1e9} gwei (live ${Number(liveGp) / 1e9}); L1 base fee estimate ${Number([...perLabel.values()][0]?.l1BaseFee ?? 0n) / 1e9} gwei`);
console.log("step            txs   L2 gas (fork)   L1 gas (est)    ETH");
for (const [s, g] of perStep) {
  tl2 += g.l2;
  tl1 += g.l1;
  console.log(`${s.padEnd(15)} ${String(g.n).padStart(4)} ${g.l2.toString().padStart(14)} ${g.l1.toString().padStart(14)}   ${eth((g.l2 + g.l1) * gp)}`);
}
console.log(`TOTAL gas       ${rows.length} txs ${(tl2 + tl1).toString()} -> ${eth((tl2 + tl1) * gp)} ETH at ${Number(gp) / 1e9} gwei`);
