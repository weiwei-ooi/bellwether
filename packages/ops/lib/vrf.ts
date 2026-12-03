// Chainlink VRF v2.5 subscription helpers (our own subscription; the vault is its own consumer).
import { decodeEventLog, type Address } from "viem";
import { loadDeployments, saveDeployments, type Network } from "./config.js";
import { clients, send, vrfAbi } from "./chain.js";
import { account } from "./keys.js";

/** Creates the subscription once (subId from the SubscriptionCreated log) and records it. */
export async function ensureSubscription(net: Network): Promise<bigint> {
  const d = loadDeployments(net);
  if (d.vrfSubId) return BigInt(d.vrfSubId);
  const deployer = account("DEPLOYER_PK");
  const r = await send(net, deployer, { address: net.vrfCoordinator, abi: vrfAbi, functionName: "createSubscription" }, "vrf", "createSubscription");
  let subId: bigint | undefined;
  for (const log of r.logs) {
    if (log.address.toLowerCase() !== net.vrfCoordinator.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: vrfAbi, data: log.data, topics: log.topics });
      if (ev.eventName === "SubscriptionCreated") subId = ev.args.subId;
    } catch {
      /* other coordinator events */
    }
  }
  if (subId === undefined) throw new Error("no SubscriptionCreated log");
  d.vrfSubId = subId.toString();
  d.steps.createSubscription = { tx: r.transactionHash, gasUsed: r.gasUsed.toString() };
  saveDeployments(net, d);
  console.log(`  VRF subscription ${subId}`);
  return subId;
}

export async function getSubscription(net: Network, subId: bigint) {
  const { pub } = clients(net);
  const [balance, nativeBalance, reqCount, owner, consumers] = await pub.readContract({
    address: net.vrfCoordinator,
    abi: vrfAbi,
    functionName: "getSubscription",
    args: [subId],
  });
  return { balance, nativeBalance, reqCount, owner, consumers: consumers as readonly Address[] };
}
