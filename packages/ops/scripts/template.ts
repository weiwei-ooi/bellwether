// Registers the dispute template in the (permissionless) DisputeTemplateRegistry once, then points
// every deployed vault at it with setTemplateId (owner = deployer). Idempotent; re-registers only
// with --force (e.g. after a template fix, before the first dispute locks the vault's templateId).
//   tsx scripts/template.ts --network fork|arbitrumSepolia [--force]
import { decodeEventLog } from "viem";
import { CLASSES, flag, loadDeployments, networkFromArgs, saveDeployments } from "../lib/config.js";
import { clients, registryAbi, send, vaultAbi } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { TEMPLATE_TAG, templateStrings } from "../lib/template.js";

const net = networkFromArgs();
const { pub } = clients(net);
const deployer = account("DEPLOYER_PK");
const d = loadDeployments(net);
const { templateJson, mappingsJson, policyUri } = templateStrings();

if (!d.templateId || flag("force")) {
  const r = await send(
    net,
    deployer,
    { address: net.templateRegistry, abi: registryAbi, functionName: "setDisputeTemplate", args: [TEMPLATE_TAG, templateJson, mappingsJson] },
    "template",
    "setDisputeTemplate",
  );
  let id: bigint | undefined;
  for (const log of r.logs) {
    if (log.address.toLowerCase() !== net.templateRegistry.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: registryAbi, data: log.data, topics: log.topics });
      if (ev.eventName === "DisputeTemplate") {
        id = ev.args._templateId;
        if (ev.args._templateData !== templateJson || ev.args._templateDataMappings !== mappingsJson) throw new Error("registered template differs");
      }
    } catch (e) {
      if ((e as Error).message.includes("differs")) throw e;
    }
  }
  if (id === undefined) throw new Error("no DisputeTemplate log");
  d.templateId = id.toString();
  d.templateTag = TEMPLATE_TAG;
  d.templateTx = r.transactionHash;
  d.policyUri = policyUri;
  saveDeployments(net, d);
  console.log(`template ${id} registered (policy ${policyUri})`);
} else console.log(`template ${d.templateId} already registered`);

for (const c of CLASSES) {
  const v = d.vaults[c];
  if (!v) continue;
  const cur = await pub.readContract({ address: v.address, abi: vaultAbi, functionName: "templateId" });
  if (cur === BigInt(d.templateId!)) {
    console.log(`  ${c}: templateId ${cur}`);
    continue;
  }
  const locked = await pub.readContract({ address: v.address, abi: vaultAbi, functionName: "templateLocked" });
  if (locked) {
    console.warn(`  ${c}: templateId ${cur} is LOCKED (a dispute was filed); not changed`);
    continue;
  }
  await send(net, deployer, { address: v.address, abi: vaultAbi, functionName: "setTemplateId", args: [BigInt(d.templateId!)] }, "template", `setTemplateId ${c}`);
}
