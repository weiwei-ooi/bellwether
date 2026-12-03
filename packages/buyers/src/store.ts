// Buyer evidence store: data/receipts/<address>.json (gitignored), one file per buyer, a list of verified
// receipts. Written atomically; a record is only ever appended after verifyReceipt passed.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, type Address, type Hex } from "viem";

export const BUYERS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_RECEIPTS_DIR = process.env.BELLWETHER_RECEIPTS_DIR ?? join(BUYERS_DIR, "data", "receipts");

export type ReceiptRecord = {
  schema: "bellwether.buyer-receipt.v1";
  network: string;
  chainId: number;
  vault: Address;
  signer: Address;
  buyer: Address;
  nonce: Hex;
  questionId: string;
  responseHash: Hex;
  receiptSig: Hex;
  body: string; // exact response bytes (untrusted seller data)
  settlementTx?: string;
  sellerUrl: string;
  boughtAt: string;
};

export type BuyerFile = { buyer: Address; receipts: ReceiptRecord[] };

export const receiptPath = (dir: string, buyer: Address) => join(dir, `${getAddress(buyer)}.json`);

export function loadBuyerFile(dir: string, buyer: Address): BuyerFile {
  const p = receiptPath(dir, buyer);
  if (!existsSync(p)) return { buyer: getAddress(buyer), receipts: [] };
  return JSON.parse(readFileSync(p, "utf8")) as BuyerFile;
}

export function appendReceipt(dir: string, rec: ReceiptRecord) {
  const f = loadBuyerFile(dir, rec.buyer);
  if (f.receipts.some((r) => r.nonce === rec.nonce && r.vault === rec.vault)) return;
  f.receipts.push(rec);
  mkdirSync(dir, { recursive: true });
  const p = receiptPath(dir, rec.buyer);
  writeFileSync(`${p}.tmp`, JSON.stringify(f, null, 2) + "\n");
  renameSync(`${p}.tmp`, p);
}

export function allReceipts(dir: string): ReceiptRecord[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^0x[0-9a-fA-F]{40}\.json$/.test(f))
    .flatMap((f) => (JSON.parse(readFileSync(join(dir, f), "utf8")) as BuyerFile).receipts);
}
