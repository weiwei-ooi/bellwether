// Pre-commit check (night-2 review N2-M5): fails when a committed keeper or ops file holds a planted honest/cheat
// label for a dispute that has no ruling yet. Run before committing or pushing keeper/ops state:
//   pnpm --filter @bellwether/keeper check:labels
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ruledIds, unruledLabels } from "../src/disputes.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const dirs = [join(ROOT, "packages", "keeper", "data"), join(ROOT, "packages", "ops", "state")];
const files = dirs.flatMap((d) => (existsSync(d) ? readdirSync(d).filter((x) => x.endsWith(".json") && !x.includes("fork")).map((f) => join(d, f)) : []));
const docs = files.map((f) => ({ f, v: JSON.parse(readFileSync(f, "utf8")) as unknown }));
const ruled = new Set<string>();
for (const { v } of docs) ruledIds(v, ruled);
let bad = 0;
for (const { f, v } of docs) {
  const hits = unruledLabels(v, ruled);
  for (const h of hits) console.log(`LABEL BEFORE RULING: ${f.slice(ROOT.length + 1)} ${h}`);
  bad += hits.length;
}
console.log(bad ? `${bad} label(s) of unruled cases: do not commit these files now` : "no labels of unruled cases in keeper/ops state");
process.exit(bad ? 1 : 0);
