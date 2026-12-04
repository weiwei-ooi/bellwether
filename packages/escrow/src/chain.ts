// viem clients, a checked sender with the escrow rail's own gas log (state/<net>-escrow-gas.json, never the ops
// log), and anvil-only helpers for fork rehearsals. Mirrors packages/ops/lib/chain.ts without importing it, so the
// escrow rail cannot write to the exact rail's state.
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeAbiParameters,
  keccak256,
  numberToHex,
  http,
  type Abi,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { usdcAbi } from "./abi.js";
import { readJson, STATE_DIR, USDC, writeJson, type EscrowNet } from "./config.js";

export function clients(net: EscrowNet) {
  const chain = defineChain({
    id: net.chainId,
    name: `escrow-${net.name}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [net.rpcUrl] } },
    fees: { maxPriorityFeePerGas: 0n, baseFeeMultiplier: 2 },
  });
  const transport = http(net.rpcUrl, { retryCount: 5, retryDelay: 400, timeout: 60_000 });
  const pub = createPublicClient({ chain, transport, pollingInterval: net.isFork ? 200 : 1000 }) as PublicClient;
  const wallet = (account: Account) => createWalletClient({ chain, transport, account });
  return { chain, pub, wallet };
}

export type GasRow = { step: string; label: string; from: Address; tx: Hex; gasUsed: string; gasPrice: string; costWei: string; at: string };
export const gasLogPath = (net: EscrowNet) => join(STATE_DIR, `${net.name}-escrow-gas.json`);
export function logGas(net: EscrowNet, step: string, label: string, from: Address, r: TransactionReceipt) {
  const rows = readJson<GasRow[]>(gasLogPath(net), []);
  rows.push({ step, label, from, tx: r.transactionHash, gasUsed: r.gasUsed.toString(), gasPrice: r.effectiveGasPrice.toString(), costWei: (r.gasUsed * r.effectiveGasPrice).toString(), at: new Date().toISOString() });
  writeJson(gasLogPath(net), rows);
}
export const gasRows = (net: EscrowNet) => readJson<GasRow[]>(gasLogPath(net), []);

export type Call = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint };

/** Short revert reason from a viem error (custom error name + args when the ABI knows it). */
export function revertReason(e: unknown): string {
  const err = e as { walk?: (f: (x: unknown) => boolean) => unknown; shortMessage?: string; message?: string };
  const inner = err.walk?.((x) => (x as { data?: { errorName?: string } }).data?.errorName !== undefined) as { data: { errorName: string; args?: readonly unknown[] } } | undefined;
  if (inner) return `${inner.data.errorName}(${(inner.data.args ?? []).map(String).join(", ")})`;
  return err.shortMessage ?? err.message ?? String(e);
}

export type Sender = (account: Account, call: Call, step: string, label?: string) => Promise<TransactionReceipt>;

/** Simulate (readable revert), send, wait, assert success, log gas. */
export function sender(net: EscrowNet, log: (m: string) => void = console.log): Sender {
  const { pub, wallet } = clients(net);
  return async (account, call, step, label = call.functionName) => {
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
    log(`  ${label}: ${hash} (gas ${r.gasUsed})`);
    return r;
  };
}

// ---------------------------------------------------------------- anvil (fork only)

function forkOnly(net: EscrowNet, what: string) {
  if (!net.isFork) throw new Error(`${what} is fork-only`);
}

export async function anvil(net: EscrowNet, method: string, params: unknown[]) {
  forkOnly(net, method);
  return clients(net).pub.request({ method: method as never, params: params as never });
}

export async function setEth(net: EscrowNet, who: Address, wei: bigint) {
  await anvil(net, "anvil_setBalance", [who, numberToHex(wei)]);
}

/** Runs `fn` as `who` (impersonated, with gas money). Fork only. */
export async function asImpersonated<T>(net: EscrowNet, who: Address, fn: (acct: Account) => Promise<T>): Promise<T> {
  forkOnly(net, "impersonation");
  await anvil(net, "anvil_impersonateAccount", [who]);
  if ((await clients(net).pub.getBalance({ address: who })) < 10n ** 17n) await setEth(net, who, 10n ** 18n);
  try {
    return await fn({ address: who, type: "json-rpc" } as Account);
  } finally {
    await anvil(net, "anvil_stopImpersonatingAccount", [who]);
  }
}

export async function increaseTime(net: EscrowNet, seconds: number) {
  await anvil(net, "evm_increaseTime", [seconds]);
  await anvil(net, "evm_mine", []);
}

/** The VRF coordinator calls ArbSys(0x64).arbBlockNumber(); anvil has no Arbitrum precompiles. */
export async function installArbSysStub(net: EscrowNet) {
  if (!net.isFork) return;
  const code = await clients(net).pub.getCode({ address: "0x0000000000000000000000000000000000000064" });
  if (code === "0x4360005260206000f3") return;
  await anvil(net, "anvil_setCode", ["0x0000000000000000000000000000000000000064", "0x4360005260206000f3"]);
}

/** Sets a USDC balance on the fork by writing the FiatToken balance slot (found by probing, like forge `deal`). */
export async function setUsdc(net: EscrowNet, who: Address, amount: bigint) {
  const { pub } = clients(net);
  const read = () => pub.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [who] });
  const want = amount;
  for (let slot = 0n; slot < 32n; slot++) {
    const key = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [who, slot]));
    const before = await pub.getStorageAt({ address: USDC, slot: key });
    await anvil(net, "anvil_setStorageAt", [USDC, key, numberToHex(want, { size: 32 })]);
    if ((await read()) === want) return slot;
    await anvil(net, "anvil_setStorageAt", [USDC, key, before ?? numberToHex(0n, { size: 32 })]);
  }
  throw new Error("USDC balance slot not found");
}

export const fmtUsdc = (u: bigint) => `${u / 1_000_000n}.${(u % 1_000_000n).toString().padStart(6, "0")} USDC`;
