// Copies the two escrow contracts' ABI + bytecode from packages/contracts/out (after `forge build`) into abi/, so a
// later rebuild or `forge clean` cannot change what the escrow processes deploy and talk to.
//   tsx scripts/refresh-abi.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ESCROW_PKG_DIR, REPO_DIR } from "../src/config.js";

for (const name of ["BellwetherEscrowVault", "BellwetherEscrowOperator"]) {
  const out = JSON.parse(readFileSync(join(REPO_DIR, "packages", "contracts", "out", `${name}.sol`, `${name}.json`), "utf8"));
  const j = { contractName: name, source: `packages/contracts/src/escrow/${name}.sol`, abi: out.abi, bytecode: out.bytecode.object, deployedBytecode: out.deployedBytecode.object };
  writeFileSync(join(ESCROW_PKG_DIR, "abi", `${name}.json`), JSON.stringify(j, null, 2) + "\n");
  console.log(`abi/${name}.json refreshed (${(out.deployedBytecode.object.length - 2) / 2} bytes runtime)`);
}
