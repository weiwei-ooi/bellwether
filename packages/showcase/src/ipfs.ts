// IPFS upload through the Kleros pinning function, with a byte-for-byte round trip
// through cdn.kleros.link.
//
// Adapted from kleros/kleros-disputant-cli src/core/upload.ts (MIT License, Copyright (c)
// Kleros): same endpoint, multipart field "file", the required (ignored) `operation`
// query parameter, `pinToGraph=false`, "a 2xx with an empty cids array is a failure",
// and the read-back check. See docs/CREDITS.md.
export const UPLOAD_URL = "https://kleros-api.netlify.app/.netlify/functions/upload-to-ipfs";
export const GATEWAY = "https://cdn.kleros.link";

export type Uploaded = { uri: `/ipfs/${string}`; cid: string; bytes: number; verified: boolean; verifyNote?: string };

/** Pin `bytes` as `filename`; returns "/ipfs/<cid>". Throws on any failure. */
export async function uploadToIpfs(
  bytes: Uint8Array | string,
  filename: string,
  opts: { verify?: boolean; attempts?: number; endpoint?: string } = {},
): Promise<Uploaded> {
  const body: Uint8Array<ArrayBuffer> = typeof bytes === "string" ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  if (body.length === 0) throw new Error("refusing to upload an empty file (the endpoint would return 200 with no CID)");
  const form = new FormData();
  form.append("file", new Blob([body]), filename);
  const url = `${opts.endpoint ?? UPLOAD_URL}?operation=evidence&pinToGraph=false`;
  const res = await fetch(url, { method: "POST", body: form });
  if (!res.ok) throw new Error(`upload endpoint returned ${res.status}`);
  const parsed = (await res.json()) as { cids?: unknown };
  const first = Array.isArray(parsed.cids) ? parsed.cids[0] : undefined;
  if (typeof first !== "string" || !first.trim()) throw new Error("upload endpoint returned no CID (nothing pinned)");
  const cid = first.startsWith("/ipfs/") ? first.slice(6) : first;
  if (!/^[A-Za-z0-9]{46,64}$/.test(cid)) throw new Error(`unexpected CID shape: ${cid}`); // same charset the vault checks
  const uri = `/ipfs/${cid}` as const;
  if (opts.verify === false) return { uri, cid, bytes: body.length, verified: false, verifyNote: "skipped" };
  const v = await verifyIpfs(uri, body, opts.attempts ?? 5);
  return { uri, cid, bytes: body.length, ...v };
}

/**
 * Read the CID back through the gateway. Different bytes = hard failure (the CID does
 * not address the file); a gateway that never answers = a warning (verified: false).
 */
export async function verifyIpfs(uri: string, expected: Uint8Array, attempts = 5): Promise<{ verified: boolean; verifyNote?: string }> {
  let note = "gateway not reached";
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500 * i));
    try {
      const res = await fetch(`${GATEWAY}${uri}`);
      if (!res.ok) {
        note = `gateway returned ${res.status}`;
        continue;
      }
      const got = new Uint8Array(await res.arrayBuffer());
      if (got.length !== expected.length || got.some((b, j) => b !== expected[j]))
        throw new Error(`MISMATCH: ${uri} resolves to ${got.length} bytes, uploaded ${expected.length}; do not use this CID`);
      return { verified: true };
    } catch (e) {
      if ((e as Error).message.startsWith("MISMATCH")) throw e;
      note = (e as Error).message;
    }
  }
  return { verified: false, verifyNote: note };
}
