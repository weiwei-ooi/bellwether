// Read-only: USDC, ETH and WETH9 of buyer wallets and of the converter (which must hold nothing).
//   tsx scripts/balances.ts --network fork --index-range 3000-3005 [--named WATCHDOG_PK]
import { formatEther, type Address } from "viem";
import { clients } from "@bellwether/ops/lib/chain.js";
import { arg, networkFromArgs } from "@bellwether/ops/lib/config.js";
import { account, buyerAccount, type KeyName } from "@bellwether/ops/lib/keys.js";
import { ADDR, loadState, usdc3009Abi, wethAbi } from "../src/config.js";

const net = networkFromArgs();
const { pub } = clients(net);
const who: [string, Address][] = [];
const range = arg("index-range");
if (range) {
  const [a, b] = range.split("-").map(Number);
  for (let i = a; i <= (b ?? a); i++) who.push([`hd:${i}`, buyerAccount(i).address]);
}
for (const k of (arg("named") ?? "").split(",").filter(Boolean)) who.push([k.replace(/_PK$/, "").toLowerCase(), account(k as KeyName).address]);
const conv = loadState(net).converter?.address;
if (conv) who.push(["converter", conv]);
for (const [label, a] of who) {
  const [u, e, w] = await Promise.all([
    pub.readContract({ address: ADDR.usdc, abi: usdc3009Abi, functionName: "balanceOf", args: [a] }),
    pub.getBalance({ address: a }),
    pub.readContract({ address: ADDR.weth, abi: wethAbi, functionName: "balanceOf", args: [a] }),
  ]);
  console.log(`  ${label.padEnd(10)} ${a}  USDC ${(Number(u) / 1e6).toFixed(6)}  ETH ${formatEther(e)} (${e} wei)  WETH ${w}`);
}
