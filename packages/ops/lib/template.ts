// The dispute template exactly as registered: packages/template/dispute-template.json (its policyURI is
// literal and must equal the policy URI in packages/template/cids.json) and data-mappings.json, minified.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cids, TEMPLATE_DIR } from "./config.js";

export const TEMPLATE_TAG = "bellwether-v0";

export function templateStrings(): { templateJson: string; mappingsJson: string; policyUri: string } {
  const policyUri = cids().policy.uri;
  if (!/^\/ipfs\/[A-Za-z0-9]{46,64}$/.test(policyUri)) throw new Error(`bad policy uri ${policyUri}`);
  const raw = readFileSync(join(TEMPLATE_DIR, "dispute-template.json"), "utf8");
  const parsed = JSON.parse(raw) as { policyURI?: string };
  if (parsed.policyURI !== policyUri) throw new Error(`dispute-template.json policyURI ${parsed.policyURI} != cids.json policy ${policyUri}`);
  const templateJson = JSON.stringify(parsed);
  const mappingsJson = JSON.stringify(JSON.parse(readFileSync(join(TEMPLATE_DIR, "data-mappings.json"), "utf8")));
  return { templateJson, mappingsJson, policyUri };
}
