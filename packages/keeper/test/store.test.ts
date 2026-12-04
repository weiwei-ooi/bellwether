import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { afterAll, describe, expect, it } from "vitest";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { buildCaseFileEvidence, buildResponse, hashBytes, serializeResponse } from "../../showcase/src/format.js";
import { caseFileSource, committedOf, excerptForRecord, indexCommitted, indexEpoch, LEAF_TYPES, loadPool, proofFor, SellerStore, type StoreRecord } from "../src/store.js";

const VAULT = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179" as Address;
const OTHER = "0x505Dd72a254C5bD2d3375c558284b77B609b4734" as Address;
const pool = loadPool();
const items = [...pool.values()];
const dir = mkdtempSync(join(tmpdir(), "keeper-store-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const store = new SellerStore("fork", dir);

const addr = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address;
const nonce = (i: number) => keccak256(toHex(`n${i}`));

function record(i: number, mode: "honest" | "cheat", over: Partial<StoreRecord> = {}): StoreRecord {
  const item = items[i % items.length];
  const src = mode === "cheat" && over.cheatKind !== "falseClaim" ? item.wrong : item.correct;
  const answer = over.cheatKind === "falseClaim" ? item.falseClaim!.answer : `answer ${i}`;
  const json = serializeResponse(buildResponse({ seller: "Sage Research API", question: item.question, answer, citation: { title: src.title, url: src.url } }));
  const responseHash = hashBytes(json);
  return {
    v: 1,
    network: "fork",
    chainId: 421614,
    vault: VAULT,
    signer: addr(99),
    from: addr(i),
    nonce: nonce(i),
    epoch: "1",
    saleIndex: String(i),
    responseHash,
    responseFile: store.writeResponse(new TextEncoder().encode(json), responseHash),
    receiptSig: "0x" as Hex,
    mode,
    questionId: item.id,
    answerOrigin: "test",
    settleTx: null,
    servedAt: new Date(0).toISOString(),
    ...over,
  };
}

describe("indexEpoch", () => {
  const recs = [0, 1, 2, 3].map((i) => record(i, i % 2 ? "cheat" : "honest"));
  // vault sales: 0..2 are in the store (in a different order), sale 3 is not; store record 3 is not on chain
  const sales = [
    { buyer: addr(2), amount: 20_000n, nonce: nonce(2) },
    { buyer: addr(0), amount: 20_000n, nonce: nonce(0) },
    { buyer: addr(1), amount: 20_000n, nonce: nonce(1) },
    { buyer: addr(7), amount: 20_000n, nonce: nonce(7) },
  ];
  const other = record(5, "honest", { vault: OTHER });
  const dup = { ...recs[0], responseHash: `0x${"9".repeat(64)}` as Hex };
  const idx = indexEpoch([...recs, other, dup], VAULT, 1n, sales);

  it("maps vault sale indices to store records by (from, nonce), first record wins", () => {
    expect(idx.bySale.get(0)?.from).toBe(addr(2));
    expect(idx.bySale.get(1)?.responseHash).toBe(recs[0].responseHash);
    expect(idx.bySale.get(2)?.from).toBe(addr(1));
    expect(idx.missing).toEqual([3]);
    expect(idx.orphans.map((r) => r.from)).toEqual([addr(3)]);
  });
  it("root is the OZ StandardMerkleTree over (from, nonce, responseHash) of matched sales, order-independent", () => {
    const want = StandardMerkleTree.of(
      [recs[1], recs[2], recs[0]].map((r) => [r.from, r.nonce, r.responseHash]),
      LEAF_TYPES,
    ).root;
    expect(idx.root).toBe(want);
    const r = idx.bySale.get(2)!;
    expect(StandardMerkleTree.verify(idx.root!, LEAF_TYPES, [r.from, r.nonce, r.responseHash], proofFor(idx, r))).toBe(true);
  });
  it("no records -> no root", () => {
    expect(indexEpoch([], VAULT, 1n, sales).root).toBeNull();
  });
});

describe("Case file source from the seller store", () => {
  it("honest cites the pool's correct section, cheat the wrong one", () => {
    const h = record(10, "honest");
    const c = record(11, "cheat");
    const item = pool.get(c.questionId)!;
    expect(caseFileSource(store, pool, h, { cid: "Qm" + "1".repeat(44), stub: true }).excerpt.url).toBe(pool.get(h.questionId)!.correct.url);
    const src = caseFileSource(store, pool, c, { cid: "Qm" + "1".repeat(44), stub: true });
    expect(src.excerpt.url).toBe(item.wrong.url);
    expect(src.excerpt).not.toHaveProperty("words");
    // the showcase builder accepts it and quotes the wrong excerpt verbatim
    const doc = buildCaseFileEvidence({
      saleNumber: 12,
      sales: 12,
      sellerName: "Sage Research API",
      vault: VAULT,
      buyer: c.from,
      nonce: c.nonce,
      amount: "0.020000 USDC",
      responseJson: src.responseJson,
      responseURI: `/ipfs/${src.cid}`,
      excerpt: src.excerpt,
    });
    expect(doc.name).toBe("Case file: sale 12 of 12");
    expect(doc.description).toContain(item.wrong.excerpt);
    expect(doc.description).not.toMatch(/cheat|honest/i);
  });
  it("class D: a false-claim cheat cites the correct section; its Case file shows the refuting text", () => {
    const f = record(14, "cheat", { cheatKind: "falseClaim" });
    const m = record(15, "cheat", { cheatKind: "misattribution" });
    const item = pool.get(f.questionId)!;
    const src = caseFileSource(store, pool, f, { cid: "Qm" + "1".repeat(44), stub: true });
    expect(src.excerpt.url).toBe(item.correct.url);
    expect(caseFileSource(store, pool, m, { cid: "Qm" + "1".repeat(44), stub: true }).excerpt.url).toBe(pool.get(m.questionId)!.wrong.url);
    const doc = buildCaseFileEvidence({ saleNumber: 1, sales: 15, sellerName: "Sage Research API", vault: VAULT, buyer: f.from, nonce: f.nonce, amount: "0.020000 USDC", responseJson: src.responseJson, responseURI: `/ipfs/${src.cid}`, excerpt: src.excerpt });
    expect(doc.description).toContain(item.falseClaim!.falsePart);
    expect(doc.description).toContain(item.falseClaim!.contradictedBy);
    expect(doc.description).not.toMatch(/cheat|honest|false ?claim|misattribut/i);
    // the kind must match the bytes: a false claim recorded as a misattribution (or the reverse) is refused
    const json = new TextDecoder().decode(store.responseBytes(f));
    expect(() => excerptForRecord(pool, { ...f, cheatKind: "misattribution" }, json)).toThrow(/cheat\/misattribution section/);
    expect(() => excerptForRecord(pool, { ...f, cheatKind: undefined }, json)).toThrow(/not the pool's cheat section/);
  });
  it("refuses a record whose mode does not match the citation in its bytes", () => {
    const r = record(12, "honest");
    const json = new TextDecoder().decode(store.responseBytes(r));
    expect(() => excerptForRecord(pool, { ...r, mode: "cheat" }, json)).toThrow(/not the pool's cheat section/);
    expect(() => excerptForRecord(pool, { ...r, questionId: "nope" }, json)).toThrow(/not in the pool/);
  });
  it("refuses bytes that do not hash to the record", () => {
    const r = record(13, "honest");
    expect(() => caseFileSource(store, pool, { ...r, responseHash: `0x${"8".repeat(64)}` as Hex }, { cid: "x", stub: true })).toThrow();
  });
});

describe("security review fixes (docs/security/w2-review.md)", () => {
  const recs = [0, 1, 2, 3].map((i) => record(i, i % 2 ? "cheat" : "honest"));
  const sales = recs.map((r) => ({ buyer: r.from, nonce: r.nonce, value: 20_000n })) as never;

  it("W2-R3: a record that arrives after the commit does not change what is disclosable or the proof root", () => {
    // committed while the 4th record was not in the store yet (3 of 4 leaves)
    const atCommit = indexEpoch(recs.slice(0, 3), VAULT, 1n, sales);
    const saved = JSON.parse(JSON.stringify(committedOf(atCommit))); // as persisted in the keeper state
    // later: the late record arrives; recomputing from the store gives a root that no longer matches the chain
    const now = indexEpoch(recs, VAULT, 1n, sales);
    expect(now.root).not.toBe(atCommit.root);
    // the saved tree still discloses sales 0..2 with proofs against the committed root
    const d = indexCommitted(saved, recs, VAULT, sales);
    expect(d.root).toBe(atCommit.root);
    expect([...d.bySale.keys()].sort()).toEqual([0, 1, 2]);
    expect(d.missing).toEqual([3]);
    for (const [, r] of d.bySale) {
      const ok = StandardMerkleTree.verify(atCommit.root!, LEAF_TYPES, [r.from, r.nonce, r.responseHash], proofFor(d, r));
      expect(ok).toBe(true);
    }
  });

  it("W2-R3: a store record whose responseHash is not the committed leaf is not disclosable from the saved tree", () => {
    const saved = committedOf(indexEpoch(recs, VAULT, 1n, sales))!;
    const swapped = recs.map((r, i) => (i === 2 ? { ...r, responseHash: keccak256(toHex("other")) } : r));
    const d = indexCommitted(saved, swapped, VAULT, sales);
    expect(d.bySale.has(2)).toBe(false);
    expect(d.missing).toEqual([2]);
  });

  it("F3: a served record beats an earlier unserved record of the same (from, nonce)", () => {
    const unserved = { ...recs[0], served: false as const, responseHash: keccak256(toHex("unserved")) };
    const idx = indexEpoch([unserved, ...recs], VAULT, 1n, sales);
    expect(idx.bySale.get(0)!.responseHash).toBe(recs[0].responseHash);
    // alone, an unserved record still covers its Sale (it can be disclosed instead of counting as missing)
    const only = indexEpoch([unserved], VAULT, 1n, sales);
    expect(only.bySale.get(0)!.served).toBe(false);
  });
});
