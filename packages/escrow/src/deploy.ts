// Deploys the escrow rail (spec §5.7): BellwetherEscrowVault with the operator's predicted address as its recorder,
// then BellwetherEscrowOperator (which checks vault.recorder() == itself), setTemplateId, fundFees, and on a fork the
// VRF consumer (impersonating the subscription owner). From the escrow keeper key (HD 9100) only. On a real network
// addConsumer is a sub-owner transaction outside this script (spec §5.7: after class D's VRF request).
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { getAddress, getContractAddress, type Address, type Hex } from "viem";
import { OPERATOR, VAULT, coreAbi, escrowAbi, operatorAbi, vaultAbi, vrfCoordinatorAbi } from "./abi.js";
import { asImpersonated, clients, logGas, sender } from "./chain.js";
import {
  ARBITRATOR_EXTRA_DATA,
  COLLECTOR,
  ESCROW,
  FALLBACK_TEMPLATE_ID,
  KLEROS_CORE,
  REPO_DIR,
  USDC,
  VRF_COORDINATOR,
  VRF_KEY_HASH,
  deployJournalPath,
  deploymentPath,
  readJson,
  writeJson,
  type EscrowDeployment,
  type EscrowNet,
} from "./config.js";
import type { EscrowAccount } from "./keys.js";

export type EscrowClassConfig = {
  sellerName: string;
  price: bigint;
  k: number;
  spares: number;
  auditBps: number;
  epochDuration: number;
  holdback: number;
  disclosureWindow: number;
};

/** Class "E" (spec §10.2): 0.02 USDC, k 3, one spare, always audited, 1 h epochs, 2 h holdback. */
export const CLASS_E: EscrowClassConfig = { sellerName: "Sage Research API - escrow", price: 20_000n, k: 3, spares: 1, auditBps: 10_000, epochDuration: 3600, holdback: 7200, disclosureWindow: 600 };

/** The exact rail's VRF subscription and agreement CID (read-only from packages/ops/deployments). */
export function exactRailRefs(): { vrfSubId: bigint; agreementCid: string } {
  const j = JSON.parse(readFileSync(join(REPO_DIR, "packages", "ops", "deployments", "arbitrumSepolia.json"), "utf8")) as { vrfSubId: string; agreementCid: string };
  return { vrfSubId: BigInt(process.env.ESCROW_VRF_SUB_ID ?? j.vrfSubId), agreementCid: j.agreementCid };
}

/** Audit round 2: the deploy journal. Each mined step is recorded at once, so a failure after the vault is mined
 *  (receipt timeout, a short balance, a revert) can be resumed instead of deploying a second rail. */
export type DeployJournal = {
  owner: Address;
  nonceBase: number;
  predictedOperator: Address;
  vault?: { address: Address; block: string };
  operator?: { address: Address; block: string };
  txs: Record<string, Hex>;
};

export async function deployEscrowRail(
  net: EscrowNet,
  a: {
    owner: EscrowAccount;
    seller: Address;
    signer: Address;
    cfg?: EscrowClassConfig;
    fundFeeCases?: number;
    log?: (m: string) => void;
    /** Test hook: called after each mined step ("vault", "operator", "setTemplateId", "fundFees"). */
    afterStep?: (step: string) => void | Promise<void>;
  },
): Promise<EscrowDeployment> {
  const log = a.log ?? console.log;
  const cfg = a.cfg ?? CLASS_E;
  const { pub, wallet } = clients(net);
  const send = sender(net, log);
  const chainId = await pub.getChainId();
  if (chainId !== net.chainId) throw new Error(`RPC chain ${chainId} != ${net.chainId}`);
  for (const [n, addr] of [["escrow", ESCROW], ["collector", COLLECTOR], ["KlerosCore", KLEROS_CORE]] as const) {
    if (!(await pub.getCode({ address: addr }))) throw new Error(`${n} ${addr} has no code on ${net.name}`);
  }
  const { vrfSubId, agreementCid } = exactRailRefs();
  const jpath = deployJournalPath(net);
  const j0 = readJson<DeployJournal | null>(jpath, null);
  if (j0 && getAddress(j0.owner) !== getAddress(a.owner.address)) throw new Error(`${jpath} belongs to owner ${j0.owner}, not ${a.owner.address}`);
  const journal: DeployJournal = j0 ?? (() => {
    return { owner: a.owner.address, nonceBase: -1, predictedOperator: "0x0000000000000000000000000000000000000000" as Address, txs: {} };
  })();
  if (journal.nonceBase < 0) {
    journal.nonceBase = await pub.getTransactionCount({ address: a.owner.address, blockTag: "pending" });
    journal.predictedOperator = getContractAddress({ from: a.owner.address, nonce: BigInt(journal.nonceBase + 1) });
    writeJson(jpath, journal); // before the first tx: a crash after it is mined still finds the vault by its address
  } else log(`  resuming the deploy from ${jpath} (vault ${journal.vault?.address ?? "not yet"}, operator ${journal.operator?.address ?? "not yet"})`);
  const nonce = journal.nonceBase;
  const predicted = journal.predictedOperator;
  const config = {
    arbitrator: KLEROS_CORE,
    arbitratorExtraData: ARBITRATOR_EXTRA_DATA,
    legacyDisputeRequest: false,
    recorder: predicted,
    vrfCoordinator: VRF_COORDINATOR,
    vrfKeyHash: VRF_KEY_HASH,
    vrfSubId,
    seller: getAddress(a.seller),
    signer: getAddress(a.signer),
    agreementCid,
    sellerName: cfg.sellerName,
    price: cfg.price,
    epochDuration: BigInt(cfg.epochDuration),
    holdback: BigInt(cfg.holdback),
    disclosureWindow: BigInt(cfg.disclosureWindow),
    auditBps: cfg.auditBps,
    k: cfg.k,
    spares: cfg.spares,
  };
  const txs: Record<string, Hex> = journal.txs;
  const w = wallet(a.owner);
  const step = async (name: string) => {
    writeJson(jpath, journal);
    await a.afterStep?.(name);
  };
  /** A contract this owner created at `n` (sent before a crash, mined, never journaled). */
  const createdAt = async (n: number) => {
    const at = getContractAddress({ from: a.owner.address, nonce: BigInt(n) });
    return (await pub.getCode({ address: at })) ? getAddress(at) : null;
  };
  const deploy = async (name: string, abi: typeof vaultAbi, bytecode: Hex, args: unknown[], n: number) => {
    const hash = await w.deployContract({ abi, bytecode, args, nonce: n, chain: undefined } as never);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success" || !r.contractAddress) throw new Error(`deploy ${name} failed: ${hash}`);
    logGas(net, "deploy", `deploy ${name}`, a.owner.address, r);
    log(`  deploy ${name}: ${r.contractAddress} (gas ${r.gasUsed})`);
    txs[name] = hash;
    return { address: getAddress(r.contractAddress), block: r.blockNumber };
  };
  const ownerNonce = async () => pub.getTransactionCount({ address: a.owner.address, blockTag: "pending" });
  if (!journal.vault) {
    const at = await createdAt(nonce);
    if (at) {
      const blk = await pub.getBlockNumber();
      journal.vault = { address: at, block: blk.toString() };
      log(`  vault already mined at ${at} (found by address): reusing it`);
    } else {
      if ((await ownerNonce()) !== nonce) throw new Error(`cannot resume: owner nonce moved past ${nonce} without a vault; inspect, then delete ${jpath} and pass --again`);
      const v = await deploy("BellwetherEscrowVault", vaultAbi, VAULT.bytecode, [config], nonce);
      journal.vault = { address: v.address, block: v.block.toString() };
    }
    await step("vault");
  }
  const vault = { address: getAddress(journal.vault.address), block: BigInt(journal.vault.block) };
  if (!journal.operator) {
    const at = await createdAt(nonce + 1);
    if (at) {
      journal.operator = { address: at, block: (await pub.getBlockNumber()).toString() };
      log(`  operator already mined at ${at} (found by address): reusing it`);
    } else {
      if ((await ownerNonce()) !== nonce + 1) throw new Error(`cannot resume: the operator must be created at owner nonce ${nonce + 1} (the vault's recorder), but the nonce is ${await ownerNonce()}; the vault ${vault.address} is unusable: inspect, then delete ${jpath} and pass --again`);
      const o = await deploy("BellwetherEscrowOperator", operatorAbi, OPERATOR.bytecode, [ESCROW, COLLECTOR, USDC, vault.address], nonce + 1);
      journal.operator = { address: o.address, block: o.block.toString() };
    }
    await step("operator");
  }
  const op = { address: getAddress(journal.operator.address) };
  if (op.address !== predicted) throw new Error(`operator at ${op.address}, predicted ${predicted}`);
  const read = <T>(address: Address, abi: typeof vaultAbi, functionName: string, args: unknown[] = []) => pub.readContract({ address, abi, functionName, args } as never) as Promise<T>;
  const [recorder, minHold, maxHold, opSeller, opPrice, tokenStore] = await Promise.all([
    read<Address>(vault.address, vaultAbi, "recorder"),
    read<bigint>(op.address, operatorAbi, "minHold"),
    read<bigint>(op.address, operatorAbi, "maxHold"),
    read<Address>(op.address, operatorAbi, "seller"),
    read<bigint>(op.address, operatorAbi, "price"),
    pub.readContract({ address: ESCROW, abi: escrowAbi, functionName: "getTokenStore", args: [op.address] }),
  ]);
  if (getAddress(recorder) !== op.address || getAddress(opSeller) !== config.seller || opPrice !== cfg.price) throw new Error("read-back mismatch (recorder/seller/price)");

  if ((await read<bigint>(vault.address, vaultAbi, "templateId")) !== FALLBACK_TEMPLATE_ID) {
    txs.setTemplateId = (await send(a.owner, { address: vault.address, abi: vaultAbi, functionName: "setTemplateId", args: [FALLBACK_TEMPLATE_ID] }, "deploy", "setTemplateId")).transactionHash;
    await step("setTemplateId");
  }
  const cost = await pub.readContract({ address: KLEROS_CORE, abi: coreAbi, functionName: "arbitrationCost", args: [ARBITRATOR_EXTRA_DATA] });
  const cases = BigInt(a.fundFeeCases ?? cfg.k + cfg.spares);
  const pool = await read<bigint>(vault.address, vaultAbi, "feePool");
  if (cases > 0n && pool < cost * cases) {
    txs.fundFees = (await send(a.owner, { address: vault.address, abi: vaultAbi, functionName: "fundFees", args: [], value: cost * cases - pool }, "fees", `fundFees ${cases} cases${pool ? ` (pool had ${pool} wei)` : ""}`)).transactionHash;
    await step("fundFees");
  }

  const [, , , subOwner, consumers] = await pub.readContract({ address: VRF_COORDINATOR, abi: vrfCoordinatorAbi, functionName: "getSubscription", args: [vrfSubId] });
  if (!consumers.some((c) => getAddress(c) === vault.address)) {
    if (net.isFork) {
      txs.addConsumer = (await asImpersonated(net, getAddress(subOwner), (acct) => send(acct, { address: VRF_COORDINATOR, abi: vrfCoordinatorAbi, functionName: "addConsumer", args: [vrfSubId, vault.address] }, "fork-only", "fork: addConsumer (impersonated sub owner)"))).transactionHash;
    } else {
      log(`  VRF: the subscription owner ${subOwner} must addConsumer(${vrfSubId}, ${vault.address}) before the first request`);
    }
  }

  const d: EscrowDeployment = {
    network: net.name,
    chainId,
    vault: vault.address,
    operator: op.address,
    tokenStore: getAddress(tokenStore),
    owner: a.owner.address,
    seller: config.seller,
    signer: config.signer,
    arbitrator: KLEROS_CORE,
    vrfCoordinator: VRF_COORDINATOR,
    vrfSubId: vrfSubId.toString(),
    templateId: FALLBACK_TEMPLATE_ID.toString(),
    price: cfg.price.toString(),
    minHold: minHold.toString(),
    maxHold: maxHold.toString(),
    deployBlock: vault.block.toString(),
    txs,
    config: { sellerName: cfg.sellerName, k: cfg.k, spares: cfg.spares, auditBps: cfg.auditBps, epochDuration: cfg.epochDuration, holdback: cfg.holdback, disclosureWindow: cfg.disclosureWindow },
  };
  writeJson(deploymentPath(net), d);
  if (existsSync(jpath)) rmSync(jpath);
  log(`  escrow rail on ${net.name}: vault ${d.vault}, operator ${d.operator}, TokenStore ${d.tokenStore}, minHold ${minHold}s`);
  return d;
}
