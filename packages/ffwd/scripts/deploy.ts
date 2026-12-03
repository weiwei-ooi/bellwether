// Deploys the FAST-FORWARD (not Kleros) MockArbitrator + "Sage Research API ffwd" vault (idempotent).
//   tsx scripts/deploy.ts [--network fork|arbitrumSepolia] [--rpc http://127.0.0.1:8553]
import { ensureDeployed, ensureFeePool } from "../lib/deploy.js";
import { deploymentsPath, ffwdNetwork } from "../lib/net.js";

const net = ffwdNetwork();
const d = await ensureDeployed(net);
await ensureFeePool(net, d);
console.log(`deployments: ${deploymentsPath(net)}`);
