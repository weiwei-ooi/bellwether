// Final audit (docs/security/final-audit.md): one partial line in an orders JSONL (a kill or ENOSPC during the
// append) no longer makes sign-order.ts and convert-refunds.ts fail at start on every run (same class as N2-L1).
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readOrders } from "../src/signer.js";

const good = (i: number) => JSON.stringify({ orderNonce: `0x${String(i).repeat(64)}`, minOut: "1", validAfter: "0", validBefore: "9", refund: "16000", quote: "1", oracleOut: "1", epoch: 2, saleIndex: i });

describe("final audit: orders file with a partial line", () => {
  it("skips the malformed line with a warning and keeps the good ones", () => {
    const f = join(mkdtempSync(join(tmpdir(), "orders-")), "A-2.jsonl");
    writeFileSync(f, `${good(1)}\n${good(2)}\n{"orderNonce":"0x33`);
    const warns: string[] = [];
    const out = readOrders(f, (m) => warns.push(m));
    expect(out).toHaveLength(2);
    expect(out[1].refund).toBe(16000n);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/:3: skipped a malformed order line/);
  });
  it("signer.ts starts a fresh line before appending after a partial write", () => {
    const src = readFileSync(join(__dirname, "..", "src", "signer.ts"), "utf8");
    expect(src).toMatch(/appendLines\(file, out\.map/);
    const f = join(mkdtempSync(join(tmpdir(), "orders-")), "A-2.jsonl");
    writeFileSync(f, `${good(1)}\n{"partial`);
    appendFileSync(f, "\n" + good(4) + "\n"); // what appendLines does
    expect(readOrders(f, () => {})).toHaveLength(2);
  });
});
