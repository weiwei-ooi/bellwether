// Receipt digest vs the DEPLOYED vault's receiptDigest. Runs only with BELLWETHER_FORK_RPC set to an anvil fork
// of Arbitrum Sepolia (read-only calls; nothing is sent):
//   BELLWETHER_FORK_RPC=http://127.0.0.1:8550 pnpm test
import { createPublicClient, getAddress, http, recoverAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { vaultAbi } from "../../ops/lib/chain.js";
import { loadDeployments, NETWORKS } from "../../ops/lib/config.js";
import { receiptDigest, signReceipt } from "../src/receipt.js";

const rpc = process.env.BELLWETHER_FORK_RPC;
describe.skipIf(!rpc)("receipt digest on the deployed vaults (fork)", () => {
  it("local EIP-712 digest == vault.receiptDigest for every deployed vault", async () => {
    const pub = createPublicClient({ transport: http(rpc) });
    const d = loadDeployments(NETWORKS.arbitrumSepolia);
    const signer = privateKeyToAccount(generatePrivateKey());
    for (const v of Object.values(d.vaults)) {
      const vault = getAddress(v!.address);
      const r = { chainId: 421614, vault, buyer: getAddress("0x2222222222222222222222222222222222222222"), nonce: ("0x" + "ab".repeat(32)) as Hex, responseHash: ("0x" + "cd".repeat(32)) as Hex };
      const onchain = (await pub.readContract({ address: vault, abi: vaultAbi, functionName: "receiptDigest", args: [r.buyer, r.nonce, r.responseHash] })) as Hex;
      expect(receiptDigest(r)).toBe(onchain);
      expect(await recoverAddress({ hash: onchain, signature: await signReceipt(signer, r) })).toBe(signer.address);
    }
  });
});
