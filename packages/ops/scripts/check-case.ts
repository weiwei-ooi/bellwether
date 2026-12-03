// Renders a filed case the way the live court UI (v2-testnet.kleros.builders, bundle read 3 Dec 2026)
// does: template + data mappings as REGISTERED (read back from the DisputeTemplate log), context
// {disputeID, arbitrableAddress, arbitrableChainID, externalDisputeID}, mustache-render each mapping,
// abi/call via viem readContract, seek/populate, then the Kleros SDK populateTemplate (mustache +
// JSON.parse + zod schema) from packages/template/kleros-sdk. Read-only: safe on any network.
//   tsx scripts/check-case.ts --network fork|arbitrumSepolia [--class smoke|A|B | --dispute <id>]
import mustache from "mustache";
import { decodeEventLog, parseAbiItem, type AbiFunction, type Address } from "viem";
import { populateTemplate } from "../../template/kleros-sdk/populateTemplate.js";
import { arg, loadDeployments, networkFromArgs, statePath, readJson, type ClassName } from "../lib/config.js";
import { clients, coreAbi, registryAbi } from "../lib/chain.js";
import type { ClassState } from "../lib/flow.js";

const net = networkFromArgs();
const { pub } = clients(net);
const d = loadDeployments(net);
if (!d.templateTx) throw new Error("no template registered");

const rcpt = await pub.getTransactionReceipt({ hash: d.templateTx });
let templateData = "";
let mappings = "";
for (const l of rcpt.logs) {
  try {
    const e = decodeEventLog({ abi: registryAbi, data: l.data, topics: l.topics });
    if (e.eventName === "DisputeTemplate" && e.args._templateId === BigInt(d.templateId!)) {
      templateData = e.args._templateData;
      mappings = e.args._templateDataMappings;
    }
  } catch {
    /* not ours */
  }
}
if (!templateData) throw new Error("registered template not found in the template tx logs");

let ids: bigint[] = [];
if (arg("dispute")) ids = [BigInt(arg("dispute")!)];
else {
  const cls = (arg("class") ?? "smoke") as ClassName;
  const s = readJson<ClassState | null>(statePath(net, cls), null);
  ids = (s?.filed ?? []).map((f) => BigInt(f.disputeId));
}
if (!ids.length) throw new Error("no disputes to check");

for (const id of ids) {
  const [, arbitrated] = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "disputes", args: [id] });
  const context: Record<string, unknown> = {
    disputeID: id.toString(),
    arbitrableAddress: arbitrated as Address,
    arbitrableChainID: String(net.chainId),
    externalDisputeID: id.toString(),
  };
  for (const raw of JSON.parse(mappings) as Record<string, unknown>[]) {
    const m = JSON.parse(JSON.stringify(raw), (_k, v) => {
      if (typeof v !== "string") return v;
      for (const tag of mustache.parse(v).filter((t) => t[0] === "name")) {
        if (context[tag[1]] === undefined) throw new Error(`data mapping needs "${tag[1]}", which the court UI does not provide`);
      }
      return mustache.render(v, context);
    }) as { type: string; abi: string; address: Address; functionName: string; args: unknown[]; seek: string[]; populate: string[] };
    if (m.type !== "abi/call") throw new Error(`unsupported mapping ${m.type}`);
    const fn = parseAbiItem(m.abi) as AbiFunction;
    const data = await pub.readContract({ address: m.address, abi: [fn], functionName: m.functionName, args: m.args } as never);
    const src = typeof data !== "object" ? { value: data } : (data as Record<string, unknown>);
    m.seek.forEach((k, i) => {
      const v = k.split(".").reduce<unknown>((acc, p) => (acc as Record<string, unknown> | undefined)?.[p], src);
      if (v !== undefined) context[m.populate[i]] = v;
    });
  }
  const rendered = populateTemplate(templateData, context);
  console.log(`\n===== dispute ${id} (${net.courtUi(id)}) =====`);
  console.log(JSON.stringify(rendered, null, 2));
}
