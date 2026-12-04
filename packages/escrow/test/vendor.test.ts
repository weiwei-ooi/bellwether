// The vendored @x402/evm 2.33.0 dist (spec §5.1): every file is byte-identical to the npm tarball except the one
// patched chunk, and that chunk minus the BELLWETHER-KLEROS-PATCH blocks is byte-identical too. The patched resolver
// maps only Diogo's escrow to his deployment; the stock deployments resolve as before.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COLLECTOR, ESCROW, ESCROW_PKG_DIR } from "../src/config.js";
import { resolveAuthCaptureDeployment } from "../src/x402.js";

const V = join(ESCROW_PKG_DIR, "vendor", "x402-evm-kleros");
const PATCHED = "dist/esm/chunk-3Q3OCMZC.mjs";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const sums = readFileSync(join(V, "CHECKSUMS.npm-2.33.0.sha256"), "utf8")
  .trim()
  .split("\n")
  .map((l) => /^([0-9a-f]{64}) {2}(.+)$/.exec(l)!)
  .map((m) => ({ hash: m[1], file: m[2] }));

export const stripPatch = (s: string) => s.replace(/[ \t]*\/\* BELLWETHER-KLEROS-PATCH-BEGIN[^\n]*\n[\s\S]*?\/\* BELLWETHER-KLEROS-PATCH-END \*\/\n/g, "");

describe("vendored x402-evm (Diogo's escrow patch)", () => {
  it("lists the whole npm dist/esm plus LICENSE, NOTICE and package.json", () => {
    expect(sums.length).toBe(85);
    expect(sums.some((s) => s.file === PATCHED)).toBe(true);
  });
  it("every file except the patched chunk is byte-identical to npm 2.33.0", () => {
    for (const s of sums.filter((x) => x.file !== PATCHED)) expect(sha(readFileSync(join(V, s.file))), s.file).toBe(s.hash);
  });
  it("the patched chunk differs only inside the patch markers", () => {
    const src = readFileSync(join(V, PATCHED), "utf8");
    const want = sums.find((s) => s.file === PATCHED)!.hash;
    expect(sha(src)).not.toBe(want);
    expect((src.match(/BELLWETHER-KLEROS-PATCH-BEGIN/g) ?? []).length).toBe(2);
    expect(sha(stripPatch(src))).toBe(want);
  });
  it("resolves Diogo's Arbitrum Sepolia escrow to his collector, with no refund/permit2 collectors", () => {
    const d = resolveAuthCaptureDeployment(ESCROW) as Record<string, string>;
    expect(d.escrow).toBe(ESCROW);
    expect(d.eip3009Collector).toBe(COLLECTOR);
    expect(d.permit2Collector).toBe("0x0000000000000000000000000000000000000000");
    expect(d.operatorRefundCollector).toBe("0x0000000000000000000000000000000000000000");
    expect((resolveAuthCaptureDeployment(ESCROW.toLowerCase()) as Record<string, string>).escrow).toBe(ESCROW);
  });
  it("keeps the stock resolution for everything else", () => {
    const stock = resolveAuthCaptureDeployment(undefined) as Record<string, string>;
    expect(stock.escrow).not.toBe(ESCROW);
    expect(resolveAuthCaptureDeployment("0x000000000000000000000000000000000000dEaD")).toBeUndefined();
    expect(resolveAuthCaptureDeployment("not an address")).toBeUndefined();
  });
});
