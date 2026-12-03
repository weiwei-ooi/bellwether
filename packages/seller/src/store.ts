// The seller store: data/seller-<network>.jsonl, one line per SERVED (paid and settled) response, plus the exact
// response bytes in data/responses-<network>/<responseHash>.json. The keeper commits the epoch root from it
// (leaf = (from, nonce, responseHash)) and discloses sampled slots (it pins the bytes at disclosure time).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, type Address, type Hex } from "viem";
import type { Mode } from "./cheat.js";

export const SELLER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.SELLER_DATA_DIR ?? join(SELLER_DIR, "data");

export type StoreRecord = {
  v: 1;
  network: string;
  chainId: number;
  vault: Address;
  signer: Address;
  from: Address;
  nonce: Hex;
  /** Vault epoch and sale index from saleOf(from, nonce) right after settlement (null if the read failed). */
  epoch: string | null;
  saleIndex: string | null;
  responseHash: Hex;
  /** Path of the exact response bytes, relative to packages/seller. keccak256(file) == responseHash. */
  responseFile: string;
  receiptSig: Hex;
  mode: Mode;
  questionId: string;
  answerOrigin: string;
  settleTx: Hex | null;
  servedAt: string;
  /** false: verify passed but the response was not sent (settle failed or timed out). Such a Sale may still land
   *  on chain; the keeper may disclose it, and prefers a served record of the same (from, nonce). Absent = served. */
  served?: false;
};

export class SellerStore {
  readonly file: string;
  readonly responsesDir: string;
  constructor(readonly network: string, dataDir = DATA_DIR) {
    this.file = join(dataDir, `seller-${network}.jsonl`);
    this.responsesDir = join(dataDir, `responses-${network}`);
  }

  /** Writes the exact bytes (idempotent: content-addressed). Returns the path relative to packages/seller. */
  writeResponse(bytes: Uint8Array, responseHash: Hex): string {
    if (keccak256(bytes) !== responseHash) throw new Error("response bytes do not hash to responseHash");
    mkdirSync(this.responsesDir, { recursive: true });
    const p = join(this.responsesDir, `${responseHash}.json`);
    if (!existsSync(p)) writeFileSync(p, bytes);
    return relative(SELLER_DIR, p);
  }

  append(r: StoreRecord) {
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify(r) + "\n");
  }

  records(): StoreRecord[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as StoreRecord);
  }

  /** The exact bytes of a record's response, hash-checked. */
  responseBytes(r: StoreRecord): Uint8Array {
    const p = isAbsolute(r.responseFile) ? r.responseFile : join(SELLER_DIR, r.responseFile);
    const b = new Uint8Array(readFileSync(p));
    if (keccak256(b) !== r.responseHash) throw new Error(`${r.responseFile}: keccak != ${r.responseHash}`);
    return b;
  }

  /** Records of one vault epoch (deduped on (from, nonce): the first served record, else the first unserved). */
  epochRecords(vault: Address, epoch: bigint | string): StoreRecord[] {
    const by = new Map<string, StoreRecord>();
    for (const r of this.records()) {
      if (r.vault.toLowerCase() !== vault.toLowerCase() || r.epoch !== epoch.toString()) continue;
      const k = `${r.from.toLowerCase()}:${r.nonce.toLowerCase()}`;
      const had = by.get(k);
      if (!had || (had.served === false && r.served !== false)) by.set(k, r);
    }
    return [...by.values()];
  }
}
