// Final audit: find look-alike "Case file" evidence on Bellwether disputes (lib/lookalike.ts says why). Read-only
// unless --send: then the deployer posts one notice per look-alike that names it and the genuine Case file.
//   tsx scripts/lookalike.ts --network fork|arbitrumSepolia --dispute 240,241,242 --from-block <block of the filing tx>
//   tsx scripts/lookalike.ts --network arbitrumSepolia --dispute 240 --from-block N --send
import { getAddress, type Address } from "viem";
import { arg, assertRpcMatches, flag, networkFromArgs } from "../lib/config.js";
import { clients, evidenceAbi, send } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { lookalikeCaseFiles, lookalikeNotice, type EvidenceLog } from "../lib/lookalike.js";

const net = networkFromArgs();
await assertRpcMatches(net);
const ids = (arg("dispute") ?? "").split(",").filter(Boolean).map((s) => BigInt(s));
if (!ids.length) throw new Error("--dispute <id,id,...> is required");
const fromBlock = BigInt(arg("from-block") ?? "0");
if (!fromBlock) throw new Error("--from-block <block of the filing tx> is required (the RPC limits log ranges)");
const owner: Address = getAddress(arg("owner") ?? "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9");
const { pub } = clients(net);
const latest = await pub.getBlockNumber();
const logs: EvidenceLog[] = [];
for (let b = fromBlock; b <= latest; b += 100_000n) {
  const to = b + 99_999n > latest ? latest : b + 99_999n;
  const got = await pub.getContractEvents({ address: net.evidenceModule, abi: evidenceAbi, eventName: "Evidence", args: { _externalDisputeID: ids }, fromBlock: b, toBlock: to });
  for (const l of got) logs.push({ disputeId: String(l.args._externalDisputeID), party: l.args._party as Address, evidence: l.args._evidence as string, txHash: l.transactionHash! });
}
const found = lookalikeCaseFiles(logs, owner);
console.log(`${logs.length} evidence item(s) on ${ids.length} dispute(s); ${found.length} look-alike Case file(s)`);
for (const f of found) console.log(`  LOOK-ALIKE dispute ${f.disputeId}: ${f.txHash} from ${f.party}; genuine ${f.genuine ?? "none yet"}`);
if (found.length && flag("send")) {
  const me = account("DEPLOYER_PK");
  if (me.address.toLowerCase() !== owner.toLowerCase()) throw new Error(`DEPLOYER_PK is ${me.address}, not ${owner}`);
  for (const f of found) await send(net, me, { address: net.evidenceModule, abi: evidenceAbi, functionName: "submitEvidence", args: [BigInt(f.disputeId), lookalikeNotice(f, owner)] }, "evidence", `notice #${f.disputeId}`);
} else if (found.length) console.log("dry run: add --send to post a notice from the deployer for each");
