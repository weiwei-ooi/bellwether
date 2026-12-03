// The seller's EIP-712 Receipt: Receipt(address vault, address buyer, bytes32 nonce, bytes32 responseHash),
// domain ("Bellwether", "1", chainId, vault). Identical to packages/ops/lib/flow.ts signReceipt and to the
// vault's receiptDigest(buyer, nonce, responseHash) (checked against the deployed vault on a fork).
import { hashTypedData, recoverTypedDataAddress, type Address, type Hex } from "viem";

export const RECEIPT_TYPES = {
  Receipt: [
    { name: "vault", type: "address" },
    { name: "buyer", type: "address" },
    { name: "nonce", type: "bytes32" },
    { name: "responseHash", type: "bytes32" },
  ],
} as const;

export type ReceiptFields = { chainId: number; vault: Address; buyer: Address; nonce: Hex; responseHash: Hex };

export function receiptTypedData(r: ReceiptFields) {
  return {
    domain: { name: "Bellwether", version: "1", chainId: r.chainId, verifyingContract: r.vault },
    types: RECEIPT_TYPES,
    primaryType: "Receipt" as const,
    message: { vault: r.vault, buyer: r.buyer, nonce: r.nonce, responseHash: r.responseHash },
  };
}

/** The digest the vault's receiptDigest(buyer, nonce, responseHash) returns. */
export const receiptDigest = (r: ReceiptFields): Hex => hashTypedData(receiptTypedData(r));

export type TypedDataSigner = { address: Address; signTypedData: (td: ReturnType<typeof receiptTypedData>) => Promise<Hex> };

export const signReceipt = (signer: TypedDataSigner, r: ReceiptFields): Promise<Hex> => signer.signTypedData(receiptTypedData(r));

export const recoverReceiptSigner = (r: ReceiptFields, signature: Hex): Promise<Address> => recoverTypedDataAddress({ ...receiptTypedData(r), signature });
