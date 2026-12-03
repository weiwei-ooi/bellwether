// Fork-only (FORK_RPC_URL=http://127.0.0.1:<port> of an anvil fork of Arbitrum Sepolia): the receipt typed data
// the buyers verify is exactly what the deployed vault's receiptDigest() hashes (the vault checks disclosures with it).
import { describe, expect, it } from "vitest";
import { getAddress, hashTypedData, keccak256, toHex } from "viem";
import { clients, vaultAbi } from "../../ops/lib/chain.js";
import { loadDeployments, NETWORKS } from "../../ops/lib/config.js";
import { RECEIPT_TYPES, receiptDomain } from "../src/receipt.js";

describe.skipIf(!process.env.FORK_RPC_URL)("receipt digest vs deployed vault (fork)", () => {
  it("hashTypedData(Receipt) == vault.receiptDigest for vaults A and B", async () => {
    const net = NETWORKS.fork;
    const { pub } = clients(net);
    for (const cls of ["A", "B"] as const) {
      const vault = getAddress(loadDeployments(net).vaults[cls]!.address);
      const buyer = getAddress("0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447");
      const nonce = keccak256(toHex(`n-${cls}`));
      const responseHash = keccak256(toHex(`h-${cls}`));
      const onchain = await pub.readContract({ address: vault, abi: vaultAbi, functionName: "receiptDigest", args: [buyer, nonce, responseHash] });
      const local = hashTypedData({ domain: receiptDomain(421614, vault), types: RECEIPT_TYPES, primaryType: "Receipt", message: { vault, buyer, nonce, responseHash } });
      expect(local).toBe(onchain);
    }
  });
});
