// The seller store: data/seller-<network>.jsonl, one line per sale the seller answered (served: paid and settled; or `served: false` when verify passed but settlement was not confirmed, written before settling), plus the exact
// response bytes in data/responses-<network>/<responseHash>.json. The keeper commits the epoch root from it
// (leaf = (from, nonce, responseHash)) and discloses sampled slots (it pins the bytes at disclosure time).
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, type Address, type Hex } from "viem";
import type { CheatKind, Mode } from "./cheat.js";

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
  /** Cheats only: how the answer cheats (private, like mode). Absent on records written before class D: those are
   *  misattributions. misattribution = true claim citing the wrong section; falseClaim = the correct section cited
   *  for a claim it contradicts. */
  cheatKind?: CheatKind;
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
    // N2-L1: if an earlier append was cut short (ENOSPC, crash), start this record on a fresh line so only the
    // partial line is lost, not this one too.
    let lead = "";
    try {
      const size = statSync(this.file).size;
      if (size > 0) {
        const fd = openSync(this.file, "r");
        try {
          const b = Buffer.alloc(1);
          readSync(fd, b, 0, 1, size - 1);
          if (b[0] !== 0x0a) lead = "\n";
        } finally {
          closeSync(fd);
        }
      }
    } catch {
      /* no file yet */
    }
    appendFileSync(this.file, lead + JSON.stringify(r) + "\n");
  }

  /** Lines that did not parse in the last records() call (N2-L1), with their 1-based line numbers. */
  skipped: { line: number; text: string }[] = [];

  /** Every parseable record. A malformed line (a partial write) is skipped and reported in `skipped`, never thrown:
   *  one bad line must not stop the keeper for every vault (N2-L1). */
  records(): StoreRecord[] {
    this.skipped = [];
    if (!existsSync(this.file)) return [];
    const out: StoreRecord[] = [];
    readFileSync(this.file, "utf8")
      .split("\n")
      .forEach((l, i) => {
        if (!l.trim()) return;
        try {
          const r = JSON.parse(l) as StoreRecord;
          if (r && typeof r === "object" && typeof r.from === "string" && typeof r.nonce === "string" && typeof r.vault === "string") out.push(r);
          else this.skipped.push({ line: i + 1, text: l.slice(0, 200) });
        } catch {
          this.skipped.push({ line: i + 1, text: l.slice(0, 200) });
        }
      });
    return out;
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
