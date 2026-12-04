// viem clients, ABIs, a checked transaction sender with a gas log, a nonce-pipelined batch sender,
// and anvil-only helpers (impersonation, balances) for fork rehearsals.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  http,
  parseAbi,
  type Abi,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { CONTRACTS_OUT, OPS_DIR, readJson, STATE_DIR, writeJson, type Network } from "./config.js";

// ---------------------------------------------------------------- ABIs

export function forgeArtifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(join(CONTRACTS_OUT, file, `${name}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
}
/** The vault ABI + bytecode the ops scripts use: a pinned copy in packages/ops/abi/ (deploy.ts --refresh-abi
 *  copies it from packages/contracts/out), so a rebuild or a concurrent `forge clean` cannot change what the
 *  scripts talk to after the deploy. */
export const VAULT_ABI_FILE = join(OPS_DIR, "abi", "BellwetherVault.json");
export const VAULT: { abi: Abi; bytecode: Hex } = (() => {
  const j = JSON.parse(readFileSync(VAULT_ABI_FILE, "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
})();
export const vaultAbi = VAULT.abi;

// Kleros v2 (kleros-v2/contracts/deployments/arbitrumSepolia/*.json), Chainlink VRF v2.5, Circle USDC v2.2.
export const coreAbi = parseAbi([
  "function arbitrationCost(bytes extraData) view returns (uint256)",
  "function disputes(uint256) view returns (uint96 courtID, address arbitrated, uint8 period, bool ruled, uint256 lastPeriodChange)",
  "function currentRuling(uint256) view returns (uint256 ruling, bool tied, bool overridden)",
  "function getNumberOfRounds(uint256) view returns (uint256)",
  "function getTimesPerPeriod(uint96) view returns (uint256[4])",
  "function passPeriod(uint256 disputeID)",
  "function executeRuling(uint256 disputeID)",
  "event DisputeCreation(uint256 indexed _disputeID, address indexed _arbitrable)",
]);
export const registryAbi = parseAbi([
  "function setDisputeTemplate(string _templateTag, string _templateData, string _templateDataMappings) returns (uint256)",
  "function templates() view returns (uint256)",
  "event DisputeTemplate(uint256 indexed _templateId, string indexed _templateTag, string _templateData, string _templateDataMappings)",
]);
export const evidenceAbi = parseAbi([
  "function submitEvidence(uint256 _externalDisputeID, string _evidence)",
  "event Evidence(uint256 indexed _externalDisputeID, address indexed _party, string _evidence)",
]);
export const vrfAbi = parseAbi([
  "function createSubscription() returns (uint256 subId)",
  "function fundSubscriptionWithNative(uint256 subId) payable",
  "function addConsumer(uint256 subId, address consumer)",
  "function removeConsumer(uint256 subId, address consumer)",
  "function pendingRequestExists(uint256 subId) view returns (bool)",
  "function getSubscription(uint256 subId) view returns (uint96 balance, uint96 nativeBalance, uint64 reqCount, address subOwner, address[] consumers)",
  "event SubscriptionCreated(uint256 indexed subId, address owner)",
]);
export const usdcAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 value) returns (bool)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function name() view returns (string)",
  "function version() view returns (string)",
]);
// 5-argument DisputeRequest of the live testnet IArbitrableV2.
export const disputeRequestAbi = parseAbi([
  "event DisputeRequest(address indexed _arbitrator, uint256 indexed _arbitratorDisputeID, uint256 _externalDisputeID, uint256 _templateId, string _templateUri)",
]);

// ---------------------------------------------------------------- clients

export function clients(net: Network) {
  const chain = defineChain({
    id: net.chainId,
    name: net.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [net.rpcUrl] } },
    // Arbitrum ignores the priority fee; anvil would otherwise suggest 1 gwei and distort the rehearsal's costs.
    fees: { maxPriorityFeePerGas: 0n, baseFeeMultiplier: 2 },
  });
  const transport = http(net.rpcUrl, { retryCount: 5, retryDelay: 400, timeout: 60_000 });
  const pub = createPublicClient({ chain, transport, pollingInterval: net.isFork ? 200 : 1000 });
  const wallet = (account: Account) => createWalletClient({ chain, transport, account });
  return { chain, pub, wallet };
}

// ---------------------------------------------------------------- gas log

type GasRow = { step: string; label: string; from: Address; tx: Hex; gasUsed: string; gasPrice: string; costWei: string; at: string };
const gasLogPath = (net: Network) => join(STATE_DIR, `${net.name}-gas.json`);
export function logGas(net: Network, step: string, label: string, from: Address, r: TransactionReceipt) {
  const rows = readJson<GasRow[]>(gasLogPath(net), []);
  rows.push({
    step,
    label,
    from,
    tx: r.transactionHash,
    gasUsed: r.gasUsed.toString(),
    gasPrice: r.effectiveGasPrice.toString(),
    costWei: (r.gasUsed * r.effectiveGasPrice).toString(),
    at: new Date().toISOString(),
  });
  writeJson(gasLogPath(net), rows);
}
export function gasRows(net: Network): GasRow[] {
  return readJson<GasRow[]>(gasLogPath(net), []);
}

// ---------------------------------------------------------------- sending

export type Call = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint };

/** Simulate (for a readable revert), send, wait, assert success, log gas. */
export async function send(net: Network, account: Account, call: Call, step: string, label = call.functionName): Promise<TransactionReceipt> {
  const { pub, wallet } = clients(net);
  let request;
  try {
    ({ request } = await pub.simulateContract({ ...call, account } as never));
  } catch (e) {
    throw new Error(`${label} would revert: ${revertReason(e)}`);
  }
  const hash = await wallet(account).writeContract(request as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  logGas(net, step, label, account.address, r);
  console.log(`  ${label}: ${hash} (gas ${r.gasUsed})`);
  return r;
}

export async function sendValue(net: Network, account: Account, to: Address, value: bigint, step: string, label: string) {
  const { pub, wallet } = clients(net);
  const hash = await wallet(account).sendTransaction({ to, value, chain: undefined } as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`${label} failed: ${hash}`);
  logGas(net, step, label, account.address, r);
  console.log(`  ${label}: ${hash}`);
  return r;
}

/**
 * Sends independent calls from one account with consecutive nonces (no wait between sends), in
 * chunks, then waits for all receipts. Gas limit: estimate of the first call x 1.5 (calls must be
 * homogeneous). Returns receipts in call order. Throws if any reverted (after waiting for all).
 */
export async function sendBatch(net: Network, account: Account, calls: Call[], step: string, labels: string[], chunk = 25) {
  const { pub, wallet } = clients(net);
  const w = wallet(account);
  if (calls.length === 0) return [];
  const first = calls[0];
  const est = await pub.estimateContractGas({ ...first, account } as never);
  const gas = (est * 3n) / 2n;
  // Arbitrum charges the base fee only, so a generous cap costs nothing and keeps a pipelined batch from
  // stalling when the base fee moves between the estimate and inclusion.
  const est2 = await pub.estimateFeesPerGas();
  const CAP_FLOOR = 100_000_000n; // 0.1 gwei
  const fees = { maxFeePerGas: est2.maxFeePerGas * 3n > CAP_FLOOR ? est2.maxFeePerGas * 3n : CAP_FLOOR, maxPriorityFeePerGas: 0n };
  const receipts: TransactionReceipt[] = [];
  for (let s = 0; s < calls.length; s += chunk) {
    const part = calls.slice(s, s + chunk);
    let nonce = await pub.getTransactionCount({ address: account.address, blockTag: "pending" });
    const hashes: Hex[] = [];
    for (const c of part) {
      const data = encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args } as never);
      hashes.push(
        await w.sendTransaction({
          to: c.address,
          data,
          value: c.value ?? 0n,
          gas,
          nonce: nonce++,
          maxFeePerGas: fees.maxFeePerGas,
          maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
        } as never),
      );
    }
    const rs = await Promise.all(hashes.map((hash) => pub.waitForTransactionReceipt({ hash, timeout: 300_000 })));
    rs.forEach((r, i) => logGas(net, step, labels[s + i], account.address, r));
    receipts.push(...rs);
    const bad = rs.filter((r) => r.status !== "success");
    if (bad.length) throw new Error(`${bad.length} ${step} tx(s) reverted, first ${bad[0].transactionHash}`);
    console.log(`  ${step}: ${s + part.length}/${calls.length} sent and mined`);
  }
  return receipts;
}

/** Short revert reason from a viem error (custom error name + args when the ABI knows it). */
export function revertReason(e: unknown): string {
  const err = e as { walk?: (f: (x: unknown) => boolean) => unknown; shortMessage?: string; message?: string };
  const inner = err.walk?.((x) => (x as { data?: { errorName?: string } }).data?.errorName !== undefined) as
    | { data: { errorName: string; args?: readonly unknown[] } }
    | undefined;
  if (inner) return `${inner.data.errorName}(${(inner.data.args ?? []).map(String).join(", ")})`;
  return err.shortMessage ?? err.message ?? String(e);
}

// ---------------------------------------------------------------- anvil fork helpers

/** anvil has no Arbitrum precompiles; the VRF coordinator calls ArbSys(0x64).arbBlockNumber() in
 *  requestRandomWords. On the fork only, install a stub at 0x64 that returns block.number for any call. */
export async function installArbSysStub(net: Network) {
  if (!net.isFork) return;
  const { pub } = clients(net);
  const code = await pub.getCode({ address: "0x0000000000000000000000000000000000000064" });
  if (code === "0x4360005260206000f3") return; // the forked RPC reports 0xfe for the real precompile
  // NUMBER PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN
  await anvil(pub as PublicClient, "anvil_setCode", ["0x0000000000000000000000000000000000000064", "0x4360005260206000f3"]);
  console.log("  fork: installed ArbSys(0x64) stub (arbBlockNumber -> block.number)");
}

export async function anvil(pub: PublicClient, method: string, params: unknown[]) {
  return pub.request({ method: method as never, params: params as never });
}

/** Runs `fn` as `who` on an anvil fork (impersonation + 1 ETH of gas money). Fork only. */
export async function asImpersonated<T>(net: Network, who: Address, fn: (acct: Account) => Promise<T>): Promise<T> {
  if (!net.isFork) throw new Error("impersonation is fork-only");
  const { pub } = clients(net);
  await anvil(pub as PublicClient, "anvil_impersonateAccount", [who]);
  const bal = await pub.getBalance({ address: who });
  if (bal < 10n ** 17n) await anvil(pub as PublicClient, "anvil_setBalance", [who, "0xDE0B6B3A7640000"]);
  try {
    return await fn({ address: who, type: "json-rpc" } as Account);
  } finally {
    await anvil(pub as PublicClient, "anvil_stopImpersonatingAccount", [who]);
  }
}

export async function increaseTime(net: Network, seconds: number) {
  if (!net.isFork) throw new Error("time travel is fork-only");
  const { pub } = clients(net);
  await anvil(pub as PublicClient, "evm_increaseTime", [seconds]);
  await anvil(pub as PublicClient, "evm_mine", []);
}

export const fmtEth = (wei: bigint) => `${(Number(wei) / 1e18).toFixed(6)} ETH`;
export const fmtUsdc = (u: bigint) => `${(Number(u) / 1e6).toFixed(6)} USDC`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
