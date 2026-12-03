// The Claude juror bot of the FAST-FORWARD demo (NOT Kleros), standalone: polls MockArbitrator for unruled
// disputes of the ffwd vault, reads each dispute's Case file from the EvidenceModule logs, asks Claude (Haiku)
// under packages/template/policy.md, and calls giveRuling (owner = deployer). Justifications go to
// data/ffwd-rulings.json (data/ffwd-rulings-fork.json on a fork).
//   tsx scripts/juror.ts [--network fork|arbitrumSepolia] [--rpc ...] [--loop <seconds>] [--evidence-wait <seconds>]
import { arg } from "../../ops/lib/config.js";
import { sleep } from "../../ops/lib/chain.js";
import { jurorTick, JUROR_MODEL } from "../lib/juror.js";
import { ffwdNetwork, LABEL, loadFfwd } from "../lib/net.js";

const net = ffwdNetwork();
const d = loadFfwd(net);
if (!d.vault || !d.mockArbitrator) throw new Error(`ffwd not deployed on ${net.name}: run scripts/deploy.ts or scripts/demo.ts`);
const loop = Number(arg("loop") ?? 0);
const firstSeen = new Map<string, number>();
console.log(`${LABEL} juror bot (${JUROR_MODEL}) on ${net.name}: MockArbitrator ${d.mockArbitrator.address}, vault ${d.vault.address}`);
for (;;) {
  const { given, open } = await jurorTick(net, d, { firstSeen, evidenceWaitMs: Number(arg("evidence-wait") ?? 120) * 1000 });
  console.log(`  ${given.length} ruling(s) given, ${open} dispute(s) still open`);
  if (!loop) break;
  await sleep(loop * 1000);
}
