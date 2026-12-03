// Pinning for ops: the real Kleros pinning endpoint (packages/showcase/src/ipfs.ts), or --no-pin stub
// CIDs for rehearsals. A stub CID is a well-formed CIDv0 (base58btc of the sha2-256 multihash of the
// raw bytes); it passes the vault's charset check but is NOT what IPFS would assign and does not resolve.
import { createHash } from "node:crypto";
import { uploadToIpfs } from "../../showcase/src/ipfs.js";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

export function stubCid(bytes: string | Uint8Array): string {
  const digest = createHash("sha256").update(bytes).digest();
  return base58(Uint8Array.from([0x12, 0x20, ...digest]));
}

export type Pinned = { cid: string; stub: boolean; verified?: boolean };

export async function pin(bytes: string, filename: string, opts: { stub: boolean; verify?: boolean; attempts?: number }): Promise<Pinned> {
  if (opts.stub) return { cid: stubCid(bytes), stub: true };
  let last: unknown;
  for (let i = 0; i < (opts.attempts ?? 4); i++) {
    try {
      if (i > 0) await new Promise((r) => setTimeout(r, 1500 * i));
      const u = await uploadToIpfs(bytes, filename, { verify: opts.verify ?? false });
      return { cid: u.cid, stub: false, verified: u.verified };
    } catch (e) {
      last = e;
      if ((e as Error).message.startsWith("MISMATCH")) throw e;
    }
  }
  throw new Error(`pin ${filename} failed: ${(last as Error)?.message}`);
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function pool<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}
