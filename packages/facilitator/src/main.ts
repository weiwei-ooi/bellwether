// tsx src/main.ts [--network fork|arbitrumSepolia] [--deployments arbitrumSepolia] [--port 4022] [--host 127.0.0.1]
// A real network needs BELLWETHER_LIVE=1 (ops networkFromArgs). On a fork of Arbitrum Sepolia pass
// --deployments arbitrumSepolia so the allowlist is the live vaults that exist on the fork.
import { arg, networkFromArgs, type NetworkName, assertRpcMatches } from "../../ops/lib/config.js";
import { account } from "../../ops/lib/keys.js";
import { createApp } from "./app.js";
import { buildFacilitator } from "./build.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
const deployments = (arg("deployments") ?? net.name) as NetworkName;
const port = Number(arg("port") ?? process.env.FACILITATOR_PORT ?? 4022);
const host = arg("host") ?? process.env.FACILITATOR_HOST ?? "127.0.0.1";
const signer = account("FACILITATOR_PK");
const { facilitator, allow } = buildFacilitator(net, deployments, signer);
createApp(facilitator, allow).listen(port, host, () => {
  console.log(`Bellwether facilitator on http://${host}:${port} (network ${net.name}, rpc ${net.rpcUrl})`);
  console.log(`  gas signer ${signer.address}`);
  for (const v of allow.vaults.values()) console.log(`  allowlisted vault ${v.name} ${v.address} (${v.sellerName})`);
});
