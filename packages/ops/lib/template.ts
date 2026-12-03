// The dispute template exactly as registered: packages/template/dispute-template.json with the
// policy URI from packages/template/cids.json filled in, and data-mappings.json verbatim.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cids, TEMPLATE_DIR } from "./config.js";

export const TEMPLATE_TAG = "bellwether-v0";

export function templateStrings(): { templateJson: string; mappingsJson: string; policyUri: string } {
  const policyUri = cids().policy.uri;
  if (!/^\/ipfs\/[A-Za-z0-9]{46,64}$/.test(policyUri)) throw new Error(`bad policy uri ${policyUri}`);
  const raw = readFileSync(join(TEMPLATE_DIR, "dispute-template.json"), "utf8");
  if (!raw.includes('"/ipfs/POLICY_CID"')) throw new Error("dispute-template.json no longer has the POLICY_CID placeholder");
  const templateJson = JSON.stringify(JSON.parse(raw.replace('"/ipfs/POLICY_CID"', JSON.stringify(policyUri))));
  const mappingsJson = JSON.stringify(JSON.parse(readFileSync(join(TEMPLATE_DIR, "data-mappings.json"), "utf8")));
  return { templateJson, mappingsJson, policyUri };
}
