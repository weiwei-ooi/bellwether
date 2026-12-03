// Next's client router treats a last path segment containing a dot (sage.bellwether.eth) as a file and asks
// for "<segment>.txt" instead of "<segment>/index.txt" when it prefetches or navigates. Copy those payloads to
// the name it asks for, so client navigation to /seller/<ens-name>/ works on any static host.
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "out");
let n = 0;
function walk(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (!statSync(p).isDirectory() || e === "_next") continue;
    const idx = join(p, "index.txt");
    if (e.includes(".") && existsSync(idx)) {
      copyFileSync(idx, `${p}.txt`);
      n++;
    }
    walk(p);
  }
}
if (existsSync(OUT)) walk(OUT);
console.log(`postbuild: ${n} dotted route payload(s) copied`);
