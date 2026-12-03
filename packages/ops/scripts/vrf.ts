// VRF v2.5 subscription: create (if missing), fund with native ETH up to --fund (default 0.006 ETH),
// add every deployed vault as a consumer, then print getSubscription. Idempotent.
//   tsx scripts/vrf.ts --network fork|arbitrumSepolia [--fund 0.006]
import { parseEther } from "viem";
import { arg, CLASSES, loadDeployments, networkFromArgs } from "../lib/config.js";
import { fmtEth, send, vrfAbi } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { ensureSubscription, getSubscription } from "../lib/vrf.js";

const net = networkFromArgs();
const deployer = account("DEPLOYER_PK");
const target = parseEther(arg("fund") ?? "0.006");
const subId = await ensureSubscription(net);
let sub = await getSubscription(net, subId);
if (sub.owner !== deployer.address) throw new Error(`subscription ${subId} is owned by ${sub.owner}`);
if (sub.nativeBalance < target) {
  const top = target - sub.nativeBalance;
  await send(net, deployer, { address: net.vrfCoordinator, abi: vrfAbi, functionName: "fundSubscriptionWithNative", args: [subId], value: top }, "vrf", `fundSubscriptionWithNative ${fmtEth(top)}`);
}
const d = loadDeployments(net);
for (const c of CLASSES) {
  const v = d.vaults[c];
  if (!v) continue;
  if (sub.consumers.some((a) => a.toLowerCase() === v.address.toLowerCase())) {
    console.log(`  ${c}: already a consumer`);
    continue;
  }
  await send(net, deployer, { address: net.vrfCoordinator, abi: vrfAbi, functionName: "addConsumer", args: [subId, v.address] }, "vrf", `addConsumer ${c}`);
}
sub = await getSubscription(net, subId);
console.log(`subscription ${subId}: owner ${sub.owner}, native ${fmtEth(sub.nativeBalance)}, LINK ${sub.balance}, requests ${sub.reqCount}`);
console.log(`consumers: ${sub.consumers.join(", ")}`);
for (const c of CLASSES) {
  const v = d.vaults[c];
  if (v && !sub.consumers.some((a) => a.toLowerCase() === v.address.toLowerCase())) throw new Error(`${c} vault is not a consumer`);
}
