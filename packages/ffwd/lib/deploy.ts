// Deploys the FAST-FORWARD (not Kleros) pair: MockArbitrator (owner = deployer, cost 1 gwei) and a
// BellwetherVault "Sage Research API ffwd" pointed at it, then reuses the real template id and VRF
// subscription from packages/ops/deployments/arbitrumSepolia.json (setTemplateId, addConsumer). Idempotent.
import { getAddress, type Address } from "viem";
import { PRICE as OPS_PRICE, type Network } from "../../ops/lib/config.js";
import { clients, fmtEth, logGas, send, VAULT, vaultAbi, vrfAbi } from "../../ops/lib/chain.js";
import { account } from "../../ops/lib/keys.js";
import { getSubscription } from "../../ops/lib/vrf.js";
import { EVIDENCE, FFWD_CFG, LABEL, loadFfwd, MOCK, MOCK_COST, NAME_RE, opsReal, PRICE, saveFfwd, txLink, type FfwdDeployments } from "./net.js";

export function vaultConfig(net: Network, arbitrator: Address, seller: Address, agreementCid: string, vrfSubId: bigint) {
  if (!NAME_RE.test(FFWD_CFG.sellerName)) throw new Error(`sellerName "${FFWD_CFG.sellerName}" fails the vault charset`);
  if (PRICE !== OPS_PRICE) throw new Error("ffwd price differs from the ops price");
  return {
    arbitrator,
    arbitratorExtraData: "0x" as const, // MockArbitrator ignores it
    legacyDisputeRequest: false,
    usdc: net.usdc,
    vrfCoordinator: net.vrfCoordinator,
    vrfKeyHash: net.vrfKeyHash,
    vrfSubId,
    seller,
    signer: seller,
    agreementCid,
    sellerName: FFWD_CFG.sellerName,
    price: PRICE,
    epochDuration: BigInt(FFWD_CFG.epochDuration),
    holdback: BigInt(FFWD_CFG.holdback),
    disclosureWindow: BigInt(FFWD_CFG.disclosureWindow),
    auditBps: FFWD_CFG.auditBps,
    k: FFWD_CFG.k,
    spares: FFWD_CFG.spares,
  };
}

export async function ensureDeployed(net: Network): Promise<FfwdDeployments> {
  const { pub, wallet } = clients(net);
  const deployer = account("DEPLOYER_PK");
  const seller = account(FFWD_CFG.sellerKey);
  const real = opsReal();
  let d = loadFfwd(net);
  // A restarted anvil forgets the fork's deployments: start over.
  const gone = async (a?: Address) => a !== undefined && (await pub.getCode({ address: a })) === undefined;
  if (net.isFork && ((await gone(d.vault?.address)) || (await gone(d.mockArbitrator?.address)) || (await gone(d.evidenceModule?.address)))) {
    console.log("  fork: recorded ffwd contracts are gone (new anvil); redeploying");
    d = { network: net.name, label: LABEL, steps: {} };
  }
  console.log(`== ${LABEL} deploy on ${net.name}`);

  if (!d.mockArbitrator) {
    const hash = await wallet(deployer).deployContract({ abi: MOCK.abi, bytecode: MOCK.bytecode, args: [MOCK_COST], chain: undefined } as never);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success" || !r.contractAddress) throw new Error(`MockArbitrator deploy failed: ${hash}`);
    logGas(net, "ffwd-deploy", "deploy MockArbitrator (ffwd)", deployer.address, r);
    const address = getAddress(r.contractAddress);
    const [owner, cost] = await Promise.all([
      pub.readContract({ address, abi: MOCK.abi, functionName: "owner" }) as Promise<Address>,
      pub.readContract({ address, abi: MOCK.abi, functionName: "cost" }) as Promise<bigint>,
    ]);
    if (owner !== deployer.address || cost !== MOCK_COST) throw new Error("MockArbitrator read-back mismatch");
    d.mockArbitrator = { address, owner, cost: cost.toString(), tx: hash, block: r.blockNumber.toString() };
    saveFfwd(net, d);
    console.log(`  MockArbitrator (${LABEL}): ${address}, owner ${owner}, cost ${fmtEth(cost)} (${txLink(net, hash)})`);
  } else console.log(`  MockArbitrator: ${d.mockArbitrator.address}`);

  if (!d.evidenceModule) {
    const hash = await wallet(deployer).deployContract({ abi: EVIDENCE.abi, bytecode: EVIDENCE.bytecode, args: [], chain: undefined } as never);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success" || !r.contractAddress) throw new Error(`FfwdEvidenceModule deploy failed: ${hash}`);
    logGas(net, "ffwd-deploy", "deploy FfwdEvidenceModule", deployer.address, r);
    d.evidenceModule = { address: getAddress(r.contractAddress), tx: hash, block: r.blockNumber.toString() };
    saveFfwd(net, d);
    console.log(`  FfwdEvidenceModule (${LABEL}): ${d.evidenceModule.address} (${txLink(net, hash)})`);
  } else console.log(`  FfwdEvidenceModule: ${d.evidenceModule.address}`);

  if (!d.vault) {
    const config = vaultConfig(net, d.mockArbitrator.address, seller.address, real.agreementCid, real.vrfSubId);
    const hash = await wallet(deployer).deployContract({ abi: vaultAbi, bytecode: VAULT.bytecode, args: [config], chain: undefined } as never);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success" || !r.contractAddress) throw new Error(`ffwd vault deploy failed: ${hash}`);
    logGas(net, "ffwd-deploy", "deploy vault ffwd", deployer.address, r);
    const address = getAddress(r.contractAddress);
    const [arb, nm, k] = await Promise.all([
      pub.readContract({ address, abi: vaultAbi, functionName: "arbitrator" }) as Promise<Address>,
      pub.readContract({ address, abi: vaultAbi, functionName: "sellerName" }) as Promise<string>,
      pub.readContract({ address, abi: vaultAbi, functionName: "k" }) as Promise<number | bigint>,
    ]);
    if (arb !== d.mockArbitrator.address || nm !== FFWD_CFG.sellerName || Number(k) !== FFWD_CFG.k) throw new Error("ffwd vault read-back mismatch");
    d.vault = { address, seller: seller.address, signer: seller.address, sellerName: nm, tx: hash, block: r.blockNumber.toString(), config: FFWD_CFG };
    d.vrfSubId = real.vrfSubId.toString();
    saveFfwd(net, d);
    console.log(`  vault "${nm}" (${LABEL}): ${address}, arbitrator = MockArbitrator, seller ${seller.address} (${txLink(net, hash)})`);
  } else console.log(`  vault: ${d.vault.address}`);

  const V = { address: d.vault.address, abi: vaultAbi } as const;
  const cur = (await pub.readContract({ ...V, functionName: "templateId" })) as bigint;
  const set = (await pub.readContract({ ...V, functionName: "templateSet" })) as boolean;
  if (!set || cur !== real.templateId) {
    const r = await send(net, deployer, { ...V, functionName: "setTemplateId", args: [real.templateId] }, "ffwd-deploy", "setTemplateId ffwd");
    d.steps.setTemplateId = r.transactionHash;
  }
  d.templateId = real.templateId.toString();

  const sub = await getSubscription(net, real.vrfSubId);
  if (!sub.consumers.some((a) => a.toLowerCase() === d.vault!.address.toLowerCase())) {
    if (sub.owner !== deployer.address) throw new Error(`VRF subscription owned by ${sub.owner}, not the deployer`);
    const r = await send(net, deployer, { address: net.vrfCoordinator, abi: vrfAbi, functionName: "addConsumer", args: [real.vrfSubId, d.vault.address] }, "ffwd-deploy", "addConsumer ffwd");
    d.steps.addConsumer = r.transactionHash;
  }
  console.log(`  template ${real.templateId}; VRF sub consumer ok (sub native balance ${fmtEth(sub.nativeBalance)})`);
  saveFfwd(net, d);
  return d;
}

/** Tops the fee pool up to (k + spares) x MockArbitrator cost (a few gwei). */
export async function ensureFeePool(net: Network, d: FfwdDeployments) {
  const { pub } = clients(net);
  const V = { address: d.vault!.address, abi: vaultAbi } as const;
  const cost = (await pub.readContract({ address: d.mockArbitrator!.address, abi: MOCK.abi, functionName: "arbitrationCost", args: ["0x"] })) as bigint;
  const target = BigInt(FFWD_CFG.k + FFWD_CFG.spares) * cost;
  const pool = (await pub.readContract({ ...V, functionName: "feePool" })) as bigint;
  if (pool < target) await send(net, account("DEPLOYER_PK"), { ...V, functionName: "fundFees", value: target - pool }, "ffwd-fees", `fundFees ffwd ${target - pool} wei`);
}
