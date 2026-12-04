// Final audit: find look-alike "Case file" evidence on Bellwether disputes (lib/lookalike.ts says why). Read-only
// unless --send: then the deployer posts one notice per look-alike that names it and the genuine Case file.
//   tsx scripts/lookalike.ts --network fork|arbitrumSepolia --dispute 240,241,242
//   tsx scripts/lookalike.ts --network arbitrumSepolia --dispute 240 --send
// Options:
//   --from-block N   start of the Evidence log scan. Default: the class vault's deployment block (audit round 2:
//                    evidence can be posted on a dispute id BEFORE the dispute exists, and the ids are predictable,
//                    so never start at the filing block).
//   --deployments arbitrumSepolia   (fork only) read the deployment block from the live deployments
//   --class A        the vault whose deployment block is the default start (default A)
//   --status FILE    keeper state/status JSON whose recorded evidenceTx is the genuine Case file (default
//                    packages/keeper/data/keeper-status.json when it exists; "none" to skip)
//   --owner 0x..     the Case file submitter (default the deployer; the escrow keeper key for escrow disputes)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress, type Address } from "viem";
import { arg, assertRpcMatches, flag, loadDeployments, networkFromArgs, NETWORKS, OPS_DIR, type ClassName, type NetworkName } from "../lib/config.js";
import { clients, evidenceAbi, send } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { genuineFromStatus, lookalikeCaseFiles, lookalikeNotice, otherEvidence, type EvidenceLog } from "../lib/lookalike.js";

const net = networkFromArgs();
await assertRpcMatches(net);
const ids = (arg("dispute") ?? "").split(",").filter(Boolean).map((s) => BigInt(s));
if (!ids.length) throw new Error("--dispute <id,id,...> is required");
const cls = (arg("class") ?? "A") as ClassName;
const deployBlock = () => {
  const d = loadDeployments(NETWORKS[(arg("deployments") ?? net.name) as NetworkName]);
  const v = d.vaults[cls];
  if (!v?.block) throw new Error(`no deployment block for vault ${cls}: pass --from-block`);
  return BigInt(v.block);
};
const fromBlock = arg("from-block") ? BigInt(arg("from-block")!) : deployBlock();
const owner: Address = getAddress(arg("owner") ?? "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9");
const statusFile = arg("status") ?? join(OPS_DIR, "..", "keeper", "data", "keeper-status.json");
const genuine = (() => {
  if (statusFile === "none" || !existsSync(statusFile)) return new Map<string, `0x${string}`>();
  try {
    return genuineFromStatus(JSON.parse(readFileSync(statusFile, "utf8")));
  } catch (e) {
    console.log(`  (could not read ${statusFile}: ${(e as Error).message}; the genuine Case file is taken from the chain)`);
    return new Map<string, `0x${string}`>();
  }
})();
const { pub } = clients(net);
const latest = await pub.getBlockNumber({ cacheTime: 0 });
const logs: EvidenceLog[] = [];
for (let b = fromBlock; b <= latest; b += 100_000n) {
  const to = b + 99_999n > latest ? latest : b + 99_999n;
  const got = await pub.getContractEvents({ address: net.evidenceModule, abi: evidenceAbi, eventName: "Evidence", args: { _externalDisputeID: ids }, fromBlock: b, toBlock: to });
  for (const l of got) logs.push({ disputeId: String(l.args._externalDisputeID), party: l.args._party as Address, evidence: l.args._evidence as string, txHash: l.transactionHash! });
}
const found = lookalikeCaseFiles(logs, owner, { genuine });
const open = found.filter((f) => !f.answered);
console.log(`${logs.length} evidence item(s) on ${ids.length} dispute(s) since block ${fromBlock}; ${found.length} look-alike Case file(s), ${open.length} not yet answered`);
for (const f of found)
  console.log(`  LOOK-ALIKE dispute ${f.disputeId}: ${f.txHash} from ${f.party} (${f.reason}); genuine ${f.genuine ?? "none yet"}${f.answered ? "; already answered by a notice" : ""}`);
for (const l of otherEvidence(logs, owner, found)) console.log(`  other evidence on ${l.disputeId}: ${l.txHash} from ${l.party} (read it): ${l.evidence.slice(0, 120)}`);
if (open.length && flag("send")) {
  const me = account("DEPLOYER_PK");
  if (me.address.toLowerCase() !== owner.toLowerCase()) throw new Error(`DEPLOYER_PK is ${me.address}, not ${owner}`);
  for (const f of open) await send(net, me, { address: net.evidenceModule, abi: evidenceAbi, functionName: "submitEvidence", args: [BigInt(f.disputeId), lookalikeNotice(f, owner)] }, "evidence", `notice #${f.disputeId}`);
} else if (open.length) console.log("dry run: add --send to post a notice from the deployer for each one not yet answered");
