// The facilitator's chain side: one gas-only key (FACILITATOR_PK, loaded via packages/ops/lib/keys.ts) with a
// nonce manager, the stock x402 FacilitatorEvmSigner over it, and the vault settler.
import { toFacilitatorEvmSigner } from "@x402/evm";
import { createPublicClient, createWalletClient, defineChain, http, nonceManager, publicActions, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Network } from "../../ops/lib/config.js";
import { revertReason } from "../../ops/lib/chain.js";
import { saleOfAbi, settleAbi, type SettleArgs, type VaultSettler } from "./scheme.js";

/** The facilitator's receipt wait. The seller's HTTPFacilitatorClient timeout (packages/seller/src/app.ts,
 *  SETTLE_CLIENT_TIMEOUT_MS) must stay well above send + this wait (F3). */
export const RECEIPT_WAIT_MS = 60_000;

export function chainOf(net: Network) {
  return defineChain({
    id: net.chainId,
    name: net.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [net.rpcUrl] } },
    fees: { maxPriorityFeePerGas: 0n, baseFeeMultiplier: 2 },
  });
}

/** Re-wraps an ops account (whose key never leaves keys.ts' process memory) with viem's nonce manager. */
export function withNonceManager(acct: PrivateKeyAccount): PrivateKeyAccount {
  return { ...acct, nonceManager } as PrivateKeyAccount;
}

export function facilitatorClients(net: Network, account: PrivateKeyAccount) {
  const chain = chainOf(net);
  const transport = http(net.rpcUrl, { retryCount: 3, retryDelay: 400, timeout: 60_000 });
  const wallet = createWalletClient({ account, chain, transport }).extend(publicActions);
  const pub = createPublicClient({ chain, transport, pollingInterval: net.isFork ? 200 : 1000 });

  const evmSigner = toFacilitatorEvmSigner({
    address: account.address,
    getCode: (args) => wallet.getCode(args),
    readContract: (args) => wallet.readContract({ ...args, args: args.args ?? [] } as Parameters<typeof wallet.readContract>[0]),
    simulateCalls: (args) => wallet.simulateCalls(args as Parameters<typeof wallet.simulateCalls>[0]),
    verifyTypedData: (args) => wallet.verifyTypedData(args as Parameters<typeof wallet.verifyTypedData>[0]),
    writeContract: (args) => wallet.writeContract(args as Parameters<typeof wallet.writeContract>[0]),
    sendTransaction: (args) => wallet.sendTransaction(args as Parameters<typeof wallet.sendTransaction>[0]),
    waitForTransactionReceipt: (args) => wallet.waitForTransactionReceipt(args),
  });

  const settler: VaultSettler = {
    async send(vault: Address, args: SettleArgs): Promise<Hex> {
      let request;
      try {
        ({ request } = await pub.simulateContract({ address: vault, abi: settleAbi, functionName: "settleX402", args, account }));
      } catch (e) {
        throw new Error(`settleX402 would revert: ${revertReason(e)}`);
      }
      return wallet.writeContract(request);
    },
    async wait(hash: Hex) {
      const r = await pub.waitForTransactionReceipt({ hash, timeout: RECEIPT_WAIT_MS });
      return { status: r.status, logs: r.logs };
    },
    async saleOf(vault: Address, from: Address, nonce: Hex) {
      const [epoch, plus1] = await pub.readContract({ address: vault, abi: saleOfAbi, functionName: "saleOf", args: [from, nonce] });
      return plus1 === 0n ? null : { epoch, index: plus1 - 1n };
    },
  };
  return { evmSigner, settler, pub };
}
