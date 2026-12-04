// Funds ETH for the night: each audit-route vault's fee pool gets exactly (k + spares) x arbitrationCost
// (read live); the watchdog gets k x cost (class A claim bond) + gas; the facilitator and sellers get gas.
// Idempotent: tops up to the target, never beyond.
//   tsx scripts/fund-fees.ts --network fork|arbitrumSepolia [--classes smoke,A,B] [--dry]
import type { Address } from "viem";
import { arg, CLASS_CONFIG, flag, loadDeployments, networkFromArgs, type ClassName, assertRpcMatches } from "../lib/config.js";
import { clients, coreAbi, fmtEth, send, sendValue, vaultAbi } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SHOWCASE_DIR } from "../lib/config.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
const { pub } = clients(net);
const deployer = account("DEPLOYER_PK");
const d = loadDeployments(net);
const classes = (arg("classes") ?? "smoke,A,B").split(",") as ClassName[];
const dry = flag("dry");

const cost = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "arbitrationCost", args: [net.arbitratorExtraData] });
// Gas price for budgeting: 2x max(live, 0.02 gwei). Arbitrum Sepolia charged 0.02 gwei on 3 Dec 2026; the
// fork rehearsal runs anvil with --base-fee/--gas-price 20000000 --no-priority-fee to match.
const FLOOR = 20_000_000n; // 0.02 gwei
const live = await pub.getGasPrice();
const gp = (live > FLOOR ? live : FLOOR) * 2n;
console.log(`arbitrationCost(court 8, 3 jurors) = ${fmtEth(cost)}; budgeting gas at ${Number(gp) / 1e9} gwei`);

const salesOf = (c: ClassName) =>
  (JSON.parse(readFileSync(join(SHOWCASE_DIR, "data", `answers-${c}.json`), "utf8")).sales as unknown[]).length;

// Gas units per tx = L2 execution measured on the fork (state/fork-gas.json) + Arbitrum's L1 data component
// from NodeInterface.gasEstimateL1Component on 3 Dec 2026 (scripts/estimate.ts), rounded up:
// settleX402 203k + 846k; commitResponses 49k + 375k and closeEpoch 108k + 307k; openClaim 121k + 375k.
// disclose (seller- or signer-only since w1 F1): 168k L2 on the fork + L1 data for ~1 KB calldata, rounded up.
const GAS = { settle: 1_100_000n, seller: 1_000_000n, disclose: 700_000n, claim: 600_000n };

let facilitatorGas = 0n;
const sellerGas = new Map<Address, bigint>();
let watchdogTarget = 0n;
let total = 0n;

for (const c of classes) {
  const v = d.vaults[c];
  if (!v) throw new Error(`${c} not deployed`);
  const cfg = CLASS_CONFIG[c];
  facilitatorGas += BigInt(salesOf(c)) * GAS.settle;
  sellerGas.set(v.seller, (sellerGas.get(v.seller) ?? 0n) + GAS.seller + BigInt(cfg.k + cfg.spares) * GAS.disclose);
  if (cfg.route === "audit") {
    const target = BigInt(cfg.k + cfg.spares) * cost;
    const pool = (await pub.readContract({ address: v.address, abi: vaultAbi, functionName: "feePool" })) as bigint;
    const top = target > pool ? target - pool : 0n;
    console.log(`${c}: feePool ${fmtEth(pool)} -> target ${fmtEth(target)} ((k ${cfg.k} + spares ${cfg.spares}) x cost)`);
    total += top;
    if (top > 0n && !dry) await send(net, deployer, { address: v.address, abi: vaultAbi, functionName: "fundFees", value: top }, "fund-fees", `fundFees ${c}`);
  } else {
    watchdogTarget += BigInt(cfg.k) * cost + GAS.claim * gp;
    console.log(`${c}: claim route, watchdog bond k ${cfg.k} x cost = ${fmtEth(BigInt(cfg.k) * cost)}`);
  }
}

async function topUp(label: string, to: Address, target: bigint) {
  const bal = await pub.getBalance({ address: to });
  const top = target > bal ? target - bal : 0n;
  console.log(`${label} ${to}: ${fmtEth(bal)} -> target ${fmtEth(target)}`);
  total += top;
  if (top > 0n && !dry) await sendValue(net, deployer, to, top, "fund-fees", `gas ${label}`);
}
if (watchdogTarget > 0n) await topUp("WATCHDOG", account("WATCHDOG_PK").address, watchdogTarget);
await topUp("FACILITATOR", account("FACILITATOR_PK").address, facilitatorGas * gp);
for (const [addr, g] of sellerGas) await topUp("SELLER", addr, g * gp);
console.log(`${dry ? "would send" : "sent"} ${fmtEth(total)} in total; deployer now ${fmtEth(await pub.getBalance({ address: deployer.address }))}`);
