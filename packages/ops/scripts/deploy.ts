// Deploys the three BellwetherVaults (smoke, A, B) from the forge artifacts. Idempotent: a class
// already in deployments/<network>.json is skipped. Creates the VRF subscription first if needed
// (vrfSubId is immutable in the vault).
//   tsx scripts/deploy.ts --network fork|arbitrumSepolia [--class smoke|A|B]
import { getAddress, type Address } from "viem";
import { arg, CLASS_CONFIG, CLASSES, cids, loadDeployments, networkFromArgs, PRICE, saveDeployments, type ClassName } from "../lib/config.js";
import { clients, logGas, VAULT, vaultAbi } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { ensureSubscription } from "../lib/vrf.js";

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flag, REPO_DIR } from "../lib/config.js";
import { forgeArtifact, VAULT_ABI_FILE } from "../lib/chain.js";

// --refresh-abi: copy the current forge build (packages/contracts/out) into packages/ops/abi/ first.
if (flag("refresh-abi")) {
  const a = forgeArtifact("BellwetherVault.sol", "BellwetherVault");
  const src = join(REPO_DIR, "packages", "contracts", "src", "BellwetherVault.sol");
  const sourceSha256 = createHash("sha256").update(readFileSync(src)).digest("hex");
  writeFileSync(VAULT_ABI_FILE, JSON.stringify({ contractName: "BellwetherVault", builtFrom: "packages/contracts/src/BellwetherVault.sol", sourceSha256, abi: a.abi, bytecode: { object: a.bytecode } }, null, 2) + "\n");
  console.log(`refreshed ${VAULT_ABI_FILE} (source sha256 ${sourceSha256}); rerun without --refresh-abi`);
  process.exit(0);
}
const net = networkFromArgs();
const { pub, wallet } = clients(net);
const deployer = account("DEPLOYER_PK");
const only = arg("class") as ClassName | undefined;
const subId = await ensureSubscription(net);
const agreementCid = cids().agreement.cid;

for (const name of CLASSES) {
  if (only && only !== name) continue;
  const d = loadDeployments(net);
  const cfg = CLASS_CONFIG[name];
  const sellerAcct = account(cfg.sellerKey);
  if (d.vaults[name]) {
    console.log(`${name}: already deployed at ${d.vaults[name]!.address}`);
    continue;
  }
  const config = {
    arbitrator: net.klerosCore,
    arbitratorExtraData: net.arbitratorExtraData,
    legacyDisputeRequest: false,
    usdc: net.usdc,
    vrfCoordinator: net.vrfCoordinator,
    vrfKeyHash: net.vrfKeyHash,
    vrfSubId: subId,
    seller: sellerAcct.address,
    signer: sellerAcct.address,
    agreementCid,
    sellerName: cfg.sellerName,
    price: PRICE,
    epochDuration: BigInt(cfg.epochDuration),
    holdback: BigInt(cfg.holdback),
    disclosureWindow: BigInt(cfg.disclosureWindow),
    auditBps: cfg.auditBps,
    k: cfg.k,
    spares: cfg.spares,
  };
  console.log(`${name}: deploying "${cfg.sellerName}" k=${cfg.k} spares=${cfg.spares} auditBps=${cfg.auditBps}`);
  const hash = await wallet(deployer).deployContract({ abi: vaultAbi, bytecode: VAULT.bytecode, args: [config], chain: undefined } as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success" || !r.contractAddress) throw new Error(`deploy ${name} failed: ${hash}`);
  logGas(net, "deploy", `deploy ${name}`, deployer.address, r);
  const address = getAddress(r.contractAddress) as Address;
  // read back a few immutables
  const [k, seller, nm] = await Promise.all([
    pub.readContract({ address, abi: vaultAbi, functionName: "k" }),
    pub.readContract({ address, abi: vaultAbi, functionName: "seller" }),
    pub.readContract({ address, abi: vaultAbi, functionName: "sellerName" }),
  ]);
  if (Number(k) !== cfg.k || seller !== sellerAcct.address || nm !== cfg.sellerName) throw new Error("read-back mismatch");
  d.agreementCid = agreementCid;
  d.vaults[name] = { address, seller: sellerAcct.address, signer: sellerAcct.address, tx: hash, block: r.blockNumber.toString(), config: cfg };
  saveDeployments(net, d);
  console.log(`  ${name}: ${address} (gas ${r.gasUsed})`);
}
