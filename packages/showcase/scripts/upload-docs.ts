// Pins packages/template/policy.md and agreement.md and records their CIDs in
// packages/template/cids.json. dispute-template.json's literal policyURI must equal the policy URI
// (template/check.ts and ops/lib/template.ts check it); agreement is the vault's agreementCid.
//   tsx scripts/upload-docs.ts   (set NODE_USE_ENV_PROXY=1 behind the proxy)
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256 } from "viem";
import { uploadToIpfs } from "../src/ipfs.js";

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = join(here, "..", "..", "template");
const out: Record<string, unknown> = { uploadedAt: new Date().toISOString(), gateway: "https://cdn.kleros.link" };
for (const [key, file] of [["policy", "policy.md"], ["agreement", "agreement.md"]] as const) {
  const bytes = readFileSync(join(TEMPLATE_DIR, file));
  const r = await uploadToIpfs(bytes, file);
  out[key] = {
    file: `packages/template/${file}`,
    uri: r.uri,
    cid: r.cid,
    bytes: r.bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    keccak256: keccak256(bytes),
    roundTripVerified: r.verified,
    ...(r.verifyNote ? { verifyNote: r.verifyNote } : {}),
  };
  console.log(`${file}: ${r.uri} verified=${r.verified}${r.verifyNote ? ` (${r.verifyNote})` : ""}`);
}
writeFileSync(join(TEMPLATE_DIR, "cids.json"), JSON.stringify(out, null, 2) + "\n");
