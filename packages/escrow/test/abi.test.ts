// The pinned ABI/bytecode copies equal the current forge build (when one exists), so the demo deploys what the
// Foundry suite tested.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ESCROW_PKG_DIR, REPO_DIR } from "../src/config.js";

describe("pinned escrow ABIs", () => {
  for (const name of ["BellwetherEscrowVault", "BellwetherEscrowOperator"]) {
    const out = join(REPO_DIR, "packages", "contracts", "out", `${name}.sol`, `${name}.json`);
    it.skipIf(!existsSync(out))(`${name} matches packages/contracts/out`, () => {
      const o = JSON.parse(readFileSync(out, "utf8"));
      const a = JSON.parse(readFileSync(join(ESCROW_PKG_DIR, "abi", `${name}.json`), "utf8"));
      expect(a.deployedBytecode).toBe(o.deployedBytecode.object);
      expect(a.abi).toEqual(o.abi);
    });
  }
});
