// Records real vault reads (Arbitrum Sepolia, read-only) into test/fixtures/live-<class>.json for the
// aggregation tests. Usage: NODE_USE_ENV_PROXY=1 tsx scripts/record-fixture.ts
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { arbClient } from "../src/clients.js";
import { readVault, computeRecord, recordJson } from "../src/record.js";
import { loadSellers } from "../src/sellers.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures");
const client = arbClient();
const blockNumber = await client.getBlockNumber();
for (const s of loadSellers()) {
  for (const v of s.vaults) {
    const snap = await readVault(client, v.address, { fromBlock: v.block, blockNumber, deployTx: v.deployTx, deployBlock: v.block });
    const out = join(dir, `live-${v.cls}.json`);
    writeFileSync(out, JSON.stringify(snap, null, 2) + "\n");
    console.log(`${s.label} (${v.cls}) @${blockNumber}: ${snap.epochs.length} epochs, ${snap.disputes.length} disputes ->`, out);
    console.log(JSON.stringify(recordJson(computeRecord([snap]))));
  }
}
