// Local checks a buyer runs on every paid response before storing it as evidence:
// the body is a canonical bellwether.response.v1 file, its keccak256 equals the X-Bellwether-Response-Hash
// header, and X-Bellwether-Receipt is the vault signer's EIP-712 signature over
// Receipt(address vault,address buyer,bytes32 nonce,bytes32 responseHash), domain ("Bellwether","1",chainId,vault).
// The body is untrusted seller output: it is parsed as data only.
import { getAddress, isAddressEqual, isHex, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { hashBytes, RESPONSE_SCHEMA, serializeResponse, type ResponseDoc } from "../../showcase/src/format.js";

export const RECEIPT_TYPES = {
  Receipt: [
    { name: "vault", type: "address" },
    { name: "buyer", type: "address" },
    { name: "nonce", type: "bytes32" },
    { name: "responseHash", type: "bytes32" },
  ],
} as const;

export const receiptDomain = (chainId: number, vault: Address) => ({ name: "Bellwether", version: "1", chainId, verifyingContract: vault }) as const;

export type ReceiptInput = {
  chainId: number;
  vault: Address; // the vault the buyer paid (payTo it signed)
  buyer: Address; // the buyer's own address
  nonce: Hex; // the EIP-3009 nonce the buyer signed
  body: string; // exact response bytes
  headers: { receipt?: string | null; responseHash?: string | null; vault?: string | null; nonce?: string | null };
  expectedSigner: Address; // the vault's signer (deployments file / vault.signer())
};

export type VerifiedReceipt = { responseHash: Hex; receiptSig: Hex; doc: ResponseDoc; signer: Address };

export class ReceiptError extends Error {}

/** Parses a canonical response file; throws if it is not exactly the canonical serialization. */
export function parseCanonical(body: string): ResponseDoc {
  let doc: ResponseDoc;
  try {
    doc = JSON.parse(body) as ResponseDoc;
  } catch {
    throw new ReceiptError("body is not JSON");
  }
  if (!doc || typeof doc !== "object" || doc.schema !== RESPONSE_SCHEMA) throw new ReceiptError("body is not a bellwether.response.v1 document");
  for (const k of ["seller", "question", "answer"] as const) if (typeof doc[k] !== "string") throw new ReceiptError(`body.${k} is not a string`);
  if (!doc.citation || typeof doc.citation.title !== "string" || typeof doc.citation.url !== "string") throw new ReceiptError("body.citation malformed");
  if (serializeResponse(doc) !== body) throw new ReceiptError("body is not in canonical serialization");
  return doc;
}

export async function verifyReceipt(r: ReceiptInput): Promise<VerifiedReceipt> {
  const h = r.headers;
  if (!h.receipt || !isHex(h.receipt)) throw new ReceiptError("missing X-Bellwether-Receipt");
  if (!h.responseHash || !isHex(h.responseHash) || h.responseHash.length !== 66) throw new ReceiptError("missing X-Bellwether-Response-Hash");
  if (!h.vault || !isAddressEqual(getAddress(h.vault), r.vault)) throw new ReceiptError(`X-Bellwether-Vault ${h.vault} is not the vault paid (${r.vault})`);
  if (h.nonce != null && h.nonce.toLowerCase() !== r.nonce.toLowerCase()) throw new ReceiptError("X-Bellwether-Nonce is not the nonce the buyer signed");
  const doc = parseCanonical(r.body);
  const responseHash = hashBytes(r.body);
  if (responseHash !== h.responseHash.toLowerCase()) throw new ReceiptError(`keccak256(body) ${responseHash} != X-Bellwether-Response-Hash ${h.responseHash}`);
  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({
      domain: receiptDomain(r.chainId, r.vault),
      types: RECEIPT_TYPES,
      primaryType: "Receipt",
      message: { vault: r.vault, buyer: r.buyer, nonce: r.nonce, responseHash },
      signature: h.receipt as Hex,
    });
  } catch (e) {
    throw new ReceiptError(`receipt signature malformed: ${(e as Error).message}`);
  }
  if (!isAddressEqual(signer, r.expectedSigner)) throw new ReceiptError(`receipt signed by ${signer}, vault signer is ${r.expectedSigner}`);
  return { responseHash, receiptSig: h.receipt as Hex, doc, signer };
}
