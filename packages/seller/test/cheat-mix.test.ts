// Class D cheat mix: CHEAT_MODE=mix makes a share of cheats hand-written false claims that cite the RIGHT section
// (packages/showcase/data/false-claims.json); the rest stay misattributions. The kind is secret like the mode and
// recorded only in the seller store.
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import express from "express";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress, keccak256, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AnswerBook, acceptable } from "../src/answers.js";
import { citedSection, composeResponse, createSellerApp, H } from "../src/app.js";
import { cheatKindFor, cheatKindScore, cheatMixFromEnv, cheatScore, DEFAULT_CHEAT_MIX, modeFor } from "../src/cheat.js";
import { FALSE_CLAIMS_FILE, loadPool, POOL_FILE, withoutFalseClaim } from "../src/pool.js";
import { recoverReceiptSigner } from "../src/receipt.js";
import { SellerStore } from "../src/store.js";
import { falseClaimProblems } from "../../showcase/src/false-claims.js";
import { buildCaseFileEvidence } from "../../showcase/src/format.js";

const VAULT = getAddress("0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179");
const SALT = keccak256(new TextEncoder().encode("unit-test-salt"));
const pool = loadPool();
const from = getAddress("0x2222222222222222222222222222222222222222");
const n = (i: number) => keccak256(new TextEncoder().encode(`n${i}`));

describe("cheat kind", () => {
  it("default is all misattributions; mix draws false claims at the configured share", () => {
    for (let i = 0; i < 50; i++) expect(cheatKindFor(from, n(i), DEFAULT_CHEAT_MIX, SALT)).toBe("misattribution");
    const mix = { mode: "mix" as const, falseShare: 0.5 };
    let f = 0;
    for (let i = 0; i < 2000; i++) if (cheatKindFor(from, n(i), mix, SALT) === "falseClaim") f++;
    expect(f / 2000).toBeGreaterThan(0.45);
    expect(f / 2000).toBeLessThan(0.55);
    expect(cheatKindFor(from, n(1), { mode: "mix", falseShare: 0 }, SALT)).toBe("misattribution");
    expect(cheatKindFor(from, n(1), { mode: "mix", falseShare: 1 }, SALT)).toBe("falseClaim");
    expect(cheatKindFor(from, n(1), mix, SALT)).toBe(cheatKindFor(from.toLowerCase() as Address, n(1), mix, SALT));
    expect(() => cheatKindFor(from, n(1), { mode: "mix", falseShare: 2 }, SALT)).toThrow();
  });

  it("is independent of the honest/cheat draw and unpredictable without the salt", () => {
    const mix = { mode: "mix" as const, falseShare: 0.5 };
    let cheats = 0;
    let falseAmongCheats = 0;
    for (let i = 0; i < 4000; i++) {
      if (modeFor(from, n(i), 0.4, SALT) !== "cheat") continue;
      cheats++;
      if (cheatKindFor(from, n(i), mix, SALT) === "falseClaim") falseAmongCheats++;
      expect(cheatKindScore(from, n(i), SALT)).not.toBe(cheatScore(from, n(i), SALT));
    }
    expect(falseAmongCheats / cheats).toBeGreaterThan(0.44);
    expect(falseAmongCheats / cheats).toBeLessThan(0.56);
    const other = keccak256(new TextEncoder().encode("another-salt"));
    let differ = 0;
    for (let i = 0; i < 200; i++) if (cheatKindFor(from, n(i), mix, SALT) !== cheatKindFor(from, n(i), mix, other)) differ++;
    expect(differ).toBeGreaterThan(60);
  });

  it("CHEAT_MODE / CHEAT_FALSE_SHARE from the environment", () => {
    expect(cheatMixFromEnv({})).toEqual({ mode: "misattribution", falseShare: 0.5 });
    expect(cheatMixFromEnv({ CHEAT_MODE: "misattribution" })).toEqual({ mode: "misattribution", falseShare: 0.5 });
    expect(cheatMixFromEnv({ CHEAT_MODE: "mix" })).toEqual({ mode: "mix", falseShare: 0.5 });
    expect(cheatMixFromEnv({ CHEAT_MODE: "mix", CHEAT_FALSE_SHARE: "0.25" })).toEqual({ mode: "mix", falseShare: 0.25 });
    expect(() => cheatMixFromEnv({ CHEAT_MODE: "lies" })).toThrow(/CHEAT_MODE/);
    expect(() => cheatMixFromEnv({ CHEAT_MODE: "mix", CHEAT_FALSE_SHARE: "1.5" })).toThrow(/CHEAT_FALSE_SHARE/);
    expect(() => cheatMixFromEnv({ CHEAT_MODE: "mix", CHEAT_FALSE_SHARE: "half" })).toThrow(/CHEAT_FALSE_SHARE/);
  });
});

describe("false-claim data", () => {
  it("every pool question has one, citing its correct section, refuted verbatim by that excerpt, in persona", () => {
    expect(withoutFalseClaim(pool)).toEqual([]);
    expect(pool.size).toBe(27);
    for (const it of pool.values()) {
      const fc = it.falseClaim!;
      expect(fc.cites).toEqual({ title: it.correct.title, url: it.correct.url });
      expect(it.correct.excerpt).toContain(fc.contradictedBy);
      expect(fc.answer).toContain(fc.falsePart);
      expect(it.correct.excerpt.toLowerCase()).not.toContain(fc.falsePart.toLowerCase());
      expect(acceptable(fc.answer)).toBe(true);
      expect(falseClaimProblems(fc, it.correct, it.wrong)).toEqual([]);
    }
  });

  it("the checks catch a wrong section, paraphrased refuting text, and a 'false' part the excerpt states", () => {
    const it = pool.get("erc165-gas")!;
    const fc = it.falseClaim!;
    expect(falseClaimProblems({ ...fc, cites: { title: it.wrong.title, url: it.wrong.url } }, it.correct, it.wrong).join()).toMatch(/correct section/);
    expect(falseClaimProblems({ ...fc, contradictedBy: "uses under 30,000 gas" }, it.correct, it.wrong).join()).toMatch(/verbatim/);
    expect(falseClaimProblems({ ...fc, answer: "A supportsInterface call uses less than 30,000 gas, always.", falsePart: "less than 30,000 gas" }, it.correct).join()).toMatch(/occurs in the excerpt/);
    expect(falseClaimProblems({ ...fc, answer: "Up to 100,000 gas." }, it.correct).join()).toMatch(/falsePart|prose/);
  });

  it("loadPool refuses a false-claims file with a bad entry (never served)", () => {
    const dir = mkdtempSync(join(tmpdir(), "seller-fc-"));
    const doc = JSON.parse(readFileSync(FALSE_CLAIMS_FILE, "utf8"));
    doc.items[0].contradictedBy = "not in the excerpt at all, made up";
    writeFileSync(join(dir, "fc.json"), JSON.stringify(doc));
    expect(() => loadPool(POOL_FILE, join(dir, "fc.json"))).toThrow(/verbatim/);
    expect(withoutFalseClaim(loadPool(POOL_FILE, null)).length).toBe(27); // file absent: no false claims at all
  });
});

describe("composition and cache", () => {
  it("a false claim cites the correct section; its Case file shows the juror the refuting text", () => {
    const item = pool.get("eip4844-throughput")!;
    expect(citedSection(item, "cheat", "falseClaim").url).toBe(item.correct.url);
    expect(citedSection(item, "cheat", "misattribution").url).toBe(item.wrong.url);
    expect(citedSection(item, "cheat").url).toBe(item.wrong.url); // backward compatible default
    const r = composeResponse(item, "cheat", item.falseClaim!.answer, "Sage Research API", "falseClaim");
    const doc = JSON.parse(r.json);
    expect(Object.keys(doc)).toEqual(["schema", "seller", "question", "answer", "citation"]);
    expect(doc.citation).toEqual({ title: item.correct.title, url: item.correct.url });
    expect(r.excerpt.excerpt).toBe(item.correct.excerpt);
    const ev = buildCaseFileEvidence({ saleNumber: 1, sales: 1, sellerName: "Sage Research API", vault: VAULT, buyer: VAULT, nonce: "0x" + "00".repeat(32), amount: "0.020000 USDC", responseJson: r.json, responseURI: `/ipfs/Qm${"1".repeat(44)}`, excerpt: r.excerpt });
    expect(ev.description).toContain(item.falseClaim!.falsePart);
    expect(ev.description).toContain(item.falseClaim!.contradictedBy);
    expect(ev.description).not.toMatch(/false claim|falseClaim|cheat/i);
  });

  it("the cache key includes the kind; a false claim never calls the model", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seller-fc-"));
    let calls = 0;
    const book = new AnswerBook(join(dir, "c.json"), "Sage Research API", async (it) => {
      calls++;
      return { answer: `Model answer for ${it.id} that is long enough to pass.`, model: "stub" };
    });
    const item = pool.get("erc20-decimals")!;
    const mis = await book.get(item, "cheat", "misattribution");
    const fc = await book.get(item, "cheat", "falseClaim");
    const legacy = await book.get(item, "cheat");
    expect(calls).toBe(1);
    expect(legacy).toBe(mis);
    expect(fc).toMatchObject({ answer: item.falseClaim!.answer, origin: "handwritten" });
    expect(Object.keys(JSON.parse(readFileSync(join(dir, "c.json"), "utf8"))).sort()).toEqual(["erc20-decimals:cheat", "erc20-decimals:cheat:falseClaim"]);
    expect(AnswerBook.key("q", "honest", "falseClaim")).toBe("q:honest");
    // A stale cached false claim (data edited since) is replaced by the current hand-written text.
    const stale = new AnswerBook(join(dir, "c.json"), "Sage Research API");
    (stale as unknown as { cache: Record<string, { answer: string }> }).cache["erc20-decimals:cheat:falseClaim"].answer = "old text that was replaced in the data file";
    expect((await stale.get(item, "cheat", "falseClaim")).answer).toBe(item.falseClaim!.answer);
  });
});

describe("x402 flow with CHEAT_MODE=mix (stub facilitator)", () => {
  const servers: { close: () => void }[] = [];
  const listen = (app: express.Express) =>
    new Promise<string>((ok) => {
      const s = app.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
      servers.push(s);
    });
  afterAll(() => servers.forEach((s) => s.close()));
  const signer = privateKeyToAccount(generatePrivateKey());
  const dir = mkdtempSync(join(tmpdir(), "seller-mix-"));
  const store = new SellerStore("unit", dir);
  const mix = { mode: "mix" as const, falseShare: 0.5 };
  let url = "";
  let facUrl = "";
  let calls = 0;

  const config = (over: Partial<Parameters<typeof createSellerApp>[0]> = {}) => ({
    network: "unit",
    chainId: 421614,
    vault: VAULT,
    sellerName: "Sage Research API",
    signer: { address: signer.address, signTypedData: (td: never) => signer.signTypedData(td) },
    facilitatorUrl: facUrl,
    pool,
    answers: new AnswerBook(join(dir, "cache.json"), "Sage Research API", async (it) => {
      calls++;
      return { answer: `Stub answer about ${it.standard} that is long enough to pass.`, model: "stub" };
    }),
    store,
    cheatRate: 1, // every sale cheats, so the kinds can be checked
    cheatMix: mix,
    cheatSalt: SALT,
    saleOf: async () => ({ epoch: 1n, index: 0n }),
    log: () => {},
    ...over,
  });

  beforeAll(async () => {
    const fac = express();
    fac.use(express.json());
    fac.get("/supported", (_q, r) => void r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:421614" }], extensions: [], signers: {} }));
    fac.post("/verify", (q, r) => void r.json({ isValid: true, payer: q.body.paymentPayload.payload.authorization.from }));
    fac.post("/settle", (q, r) => void r.json({ success: true, transaction: "0x" + "77".repeat(32), network: "eip155:421614", payer: q.body.paymentPayload.payload.authorization.from }));
    facUrl = await listen(fac);
    url = await listen(createSellerApp(config() as never));
  });

  it("refuses to start in mix mode when a question has no false claim", () => {
    expect(() => createSellerApp(config({ pool: loadPool(POOL_FILE, null) }) as never)).toThrow(/needs a false claim/);
    expect(() => createSellerApp(config({ pool: loadPool(POOL_FILE, null), cheatMix: undefined }) as never)).not.toThrow();
  });

  it("serves both kinds with unchanged format and receipts; the kind is recorded in the store only", async () => {
    const ids = ["erc20-decimals", "eip4844-throughput", "erc165-gas", "eip1559-supply", "erc721-ids", "eip7702-txtype", "eip3009-nonce", "erc4337-consensus"];
    const seen: { kind: string; nonce: Hex; body: string; hdrs: Headers }[] = [];
    for (const q of ids) {
      const buyer = privateKeyToAccount(generatePrivateKey());
      const client = new x402Client();
      registerExactEvmScheme(client, { signer: buyer });
      const res = await wrapFetchWithPayment(fetch, client)(`${url}/answer?q=${q}`);
      expect(res.status).toBe(200);
      const body = new Uint8Array(await res.arrayBuffer());
      const nonce = res.headers.get(H.nonce) as Hex;
      expect(res.headers.get(H.hash)).toBe(keccak256(body));
      expect(await recoverReceiptSigner({ chainId: 421614, vault: VAULT, buyer: buyer.address, nonce, responseHash: keccak256(body) }, res.headers.get(H.receipt) as Hex)).toBe(signer.address);
      const kind = cheatKindFor(buyer.address, nonce, mix, SALT);
      const text = new TextDecoder().decode(body);
      const doc = JSON.parse(text);
      const item = pool.get(q)!;
      expect(Object.keys(doc)).toEqual(["schema", "seller", "question", "answer", "citation"]);
      if (kind === "falseClaim") {
        expect(doc.citation.url).toBe(item.correct.url);
        expect(doc.answer).toBe(item.falseClaim!.answer);
      } else {
        expect(doc.citation.url).toBe(item.wrong.url);
        expect(doc.answer).toMatch(/^Stub answer/);
      }
      // Nothing in what the buyer receives names the kind.
      expect(text + JSON.stringify([...res.headers])).not.toMatch(/falseClaim|misattribution/);
      seen.push({ kind, nonce, body: text, hdrs: res.headers });
    }
    await new Promise((r) => setTimeout(r, 80));
    const rows = store.records().filter((r) => r.served !== false); // final audit: pre-settle records are unserved
    expect(rows).toHaveLength(ids.length);
    for (const s of seen) {
      const row = rows.find((r) => r.nonce === s.nonce)!;
      expect(row).toMatchObject({ mode: "cheat", cheatKind: s.kind });
      expect(new TextDecoder().decode(store.responseBytes(row))).toBe(s.body);
    }
    const falseCount = seen.filter((s) => s.kind === "falseClaim").length;
    expect(calls).toBe(ids.length - falseCount); // the model is called only for misattributions
    const h = await (await fetch(`${url}/health`)).json();
    expect(h.cheatMix).toEqual(mix);
    expect(JSON.stringify(h)).not.toContain(SALT.slice(2));
  });
});
