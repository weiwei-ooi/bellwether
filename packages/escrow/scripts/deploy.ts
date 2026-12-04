// Deploys the escrow rail (class E config) and writes state/<net>-escrow-deployment.json.
//   tsx scripts/deploy.ts --fork     (anvil fork; test-mnemonic keys unless ESCROW_FORK_REAL_KEYS=1)
//   tsx scripts/deploy.ts --live     (refused unless ESCROW_LIVE=go: real transactions need Wei Wei's go, spec §11)
//   tsx scripts/deploy.ts --live --resume   finish a deploy that failed after some steps were mined (journal file)
import { existsSync } from "node:fs";
import { rmSync } from "node:fs";
import { deployJournalPath, deploymentPath, netFromArgs } from "../src/config.js";
import { deployEscrowRail } from "../src/deploy.js";
import { escrowKeys } from "../src/keys.js";

const net = netFromArgs();
if (!net.isFork && process.env.ESCROW_LIVE !== "go") {
  console.error("live deploy refused: set ESCROW_LIVE=go only after Wei Wei's go (spec §11). Nothing was sent.");
  process.exit(2);
}
if (existsSync(deploymentPath(net)) && !process.argv.includes("--again")) {
  console.error(`${deploymentPath(net)} exists; pass --again to deploy a new escrow rail`);
  process.exit(2);
}
// Audit round 2: a journal without a deployment file is a deploy that failed half way. Resume it (no second rail);
// --again starts over (a second vault and operator), only with Wei Wei.
if (existsSync(deployJournalPath(net))) {
  if (process.argv.includes("--again")) rmSync(deployJournalPath(net));
  else if (!process.argv.includes("--resume")) {
    console.error(`${deployJournalPath(net)} exists: a deploy stopped half way. Pass --resume to finish it (no second vault), or --again to start a new rail. Nothing was sent.`);
    process.exit(2);
  }
}
const k = await escrowKeys(net);
await deployEscrowRail(net, { owner: k.keeper, seller: k.seller.address, signer: k.signer.address });
