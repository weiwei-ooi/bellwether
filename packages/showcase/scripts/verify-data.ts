// Verifies the showcase dataset of every class, offline (no API calls, no chain):
//   - each response file is canonical, keccak256(file) == recorded responseHash, seller == the class vault's sellerName;
//   - each excerpt file is verbatim the pool section the response cites (and, when the source clones are in
//     BELLWETHER_SOURCES_DIR, default /tmp/bellwether-sources, verbatim the file lines at the pinned commit);
//   - the "Case file" evidence builds for every sale, carries the answer and excerpt verbatim, the responseHash
//     and the ruling line, and never the intended honest/cheat label;
//   - data/false-claims.json (class D "false claim" cheats): one entry per pool question, citing that question's
//     CORRECT section, with a falsePart in the answer that the excerpt lacks and a contradictedBy substring that
//     occurs verbatim in the cited excerpt (and in the source file at the pinned commit), and a Case file that
//     shows the refuting text to the juror.
//   tsx scripts/verify-data.ts [--print <class>:<sale> | --print false:<questionId>]   exits non-zero on any failure
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { falseClaimProblems, loadFalseClaims } from "../src/false-claims.js";
import { buildCaseFileEvidence, buildResponse, hashBytes, SELLER_PROMISE, serializeEvidence, serializeResponse, type Excerpt, type ResponseDoc } from "../src/format.js";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const DATA = join(ROOT, "data");
const SOURCES = process.env.BELLWETHER_SOURCES_DIR ?? "/tmp/bellwether-sources";
const CLASSES = { smoke: 3, A: 150, B: 60 } as const;
type Cls = keyof typeof CLASSES;

// The vault seller names, read from packages/ops/lib/config.ts (the signed bytes must name the vault's seller).
const opsConfig = readFileSync(join(ROOT, "..", "ops", "lib", "config.ts"), "utf8");
const sellerOf = (c: Cls) => {
  const m = new RegExp(`\\n  ${c}: \\{\\s*name: "${c}",\\s*sellerName: "([^"]+)"`).exec(opsConfig);
  if (!m) throw new Error(`sellerName of class ${c} not found in ops config`);
  return m[1];
};

let failures = 0;
const fail = (m: string) => {
  failures++;
  console.error("FAIL " + m);
};

if (!readFileSync(join(ROOT, "..", "template", "agreement.md"), "utf8").includes(`1. ${SELLER_PROMISE}\n`)) fail("agreement.md item 1 != SELLER_PROMISE");

type PoolItem = { id: string; question: string; correct: Excerpt; wrong: Excerpt };
const pool = new Map((JSON.parse(readFileSync(join(DATA, "question-pool.json"), "utf8")).items as PoolItem[]).map((it) => [it.id, it]));
const sourceCache = new Map<string, string[]>();
function sourceLines(ex: Excerpt): string[] | undefined {
  const dir = join(SOURCES, ex.repo.split("/")[1]);
  if (!existsSync(dir)) return undefined;
  const key = `${ex.repo}@${ex.commit}:${ex.path}`;
  if (!sourceCache.has(key)) sourceCache.set(key, execFileSync("git", ["-C", dir, "show", `${ex.commit}:${ex.path}`], { encoding: "utf8" }).split("\n"));
  return sourceCache.get(key);
}

const printArg = process.argv.includes("--print") ? process.argv[process.argv.indexOf("--print") + 1] : undefined;
const FORBIDDEN = /\b(cheat|honest|intended|misattribut|judge said|label)\w*/i;
let sourceChecked = 0;

for (const cls of Object.keys(CLASSES) as Cls[]) {
  const before = failures;
  const seller = sellerOf(cls);
  const sales = JSON.parse(readFileSync(join(DATA, `answers-${cls}.json`), "utf8")).sales as {
    index: number;
    cheat: boolean;
    questionId: string;
    question: string;
    answer: string;
    citation: { title: string; url: string };
    responseHash: string;
    responseFile: string;
    excerptFile: string;
    agrees: boolean;
  }[];
  if (sales.length !== CLASSES[cls]) fail(`${cls}: ${sales.length} sales, expected ${CLASSES[cls]}`);
  if (existsSync(join(DATA, cls, "evidence"))) fail(`${cls}: stale data/${cls}/evidence directory (superseded by the case file)`);
  let maxWords = 0;
  let maxBytes = 0;
  for (const [i, s] of sales.entries()) {
    const tag = `${cls} sale ${i}`;
    if (s.index !== i) fail(`${tag}: index ${s.index}`);
    if (!s.agrees) fail(`${tag}: judge label disagrees with the plan`);
    const bytes = readFileSync(join(ROOT, s.responseFile), "utf8");
    if (hashBytes(bytes) !== s.responseHash) fail(`${tag}: keccak256(file) != responseHash`);
    const doc = JSON.parse(bytes) as ResponseDoc;
    if (serializeResponse(doc) !== bytes) fail(`${tag}: response file not canonical`);
    if (doc.seller !== seller) fail(`${tag}: seller "${doc.seller}" != vault seller "${seller}"`);
    if (doc.question !== s.question || doc.answer !== s.answer || JSON.stringify(doc.citation) !== JSON.stringify(s.citation)) fail(`${tag}: response file != answers json`);
    const ex = JSON.parse(readFileSync(join(ROOT, s.excerptFile), "utf8")) as Excerpt;
    const it = pool.get(s.questionId);
    const want = it && (s.cheat ? it.wrong : it.correct);
    if (!want || it!.question !== s.question) fail(`${tag}: question ${s.questionId} not in pool`);
    else for (const k of ["title", "url", "repo", "commit", "path", "excerpt"] as const) if (ex[k] !== want[k]) fail(`${tag}: excerpt ${k} differs from the pool`);
    if (want && JSON.stringify(ex.lines) !== JSON.stringify(want.lines)) fail(`${tag}: excerpt lines differ from the pool`);
    if (ex.url !== doc.citation.url || ex.title !== doc.citation.title) fail(`${tag}: excerpt is not the cited source`);
    if (!ex.url.includes(`/blob/${ex.commit}/${ex.path}#L${ex.lines[0]}-L${ex.lines[1]}`)) fail(`${tag}: permalink does not match commit/path/lines`);
    const src = sourceLines(ex);
    if (src) {
      sourceChecked++;
      if (src.slice(ex.lines[0] - 1, ex.lines[1]).join("\n").trim() !== ex.excerpt.trim()) fail(`${tag}: excerpt is not verbatim ${ex.path} L${ex.lines[0]}-${ex.lines[1]} @ ${ex.commit}`);
    }
    // The case file, with placeholder chain values (ops fills the real ones at filing time).
    let ev;
    try {
      ev = buildCaseFileEvidence({
        saleNumber: i + 1,
        sales: sales.length,
        sellerName: seller,
        vault: "0x" + "a".repeat(40),
        buyer: "0x" + "b".repeat(40),
        nonce: "0x" + "c".repeat(64),
        amount: "0.020000 USDC",
        responseJson: bytes,
        responseURI: `/ipfs/Qm${"Z".repeat(44)}`,
        excerpt: ex,
      });
    } catch (e) {
      fail(`${tag}: case file: ${(e as Error).message}`);
      continue;
    }
    const d = ev.description;
    if (ev.name !== `Case file: sale ${i + 1} of ${sales.length}`) fail(`${tag}: name ${ev.name}`);
    for (const [what, needle] of [
      ["answer", doc.answer],
      ["question", doc.question],
      ["excerpt", ex.excerpt],
      ["permalink", ex.url],
      ["responseHash", s.responseHash],
      ["seller", seller],
      ["promise", SELLER_PROMISE],
      ["commit label", `Pinned excerpt of the cited source, copied verbatim at commit ${ex.commit}`],
      ["rule line", "Rule 0x1 (refund) if the answer's claim is not supported by this excerpt, 0x2 if it is; do not refuse."],
    ] as const)
      if (!d.includes(needle)) fail(`${tag}: case file lacks the ${what}`);
    const scaffold = d.replace(doc.answer, "").replace(ex.excerpt, "").replace(doc.question, "");
    const leak = FORBIDDEN.exec(scaffold);
    if (leak) fail(`${tag}: case file text mentions "${leak[0]}"`);
    JSON.parse(serializeEvidence(ev));
    maxWords = Math.max(maxWords, d.split(/\s+/).length);
    maxBytes = Math.max(maxBytes, Buffer.byteLength(serializeEvidence(ev)));
    if (printArg === `${cls}:${i}`) console.log(`----- ${cls} sale ${i} case file (placeholder vault/buyer/nonce/CID) -----\nname: ${ev.name}\n\n${d}\n-----`);
  }
  if (failures === before) console.log(`ok   ${cls}: ${sales.length} sales, seller "${seller}", hashes, excerpts and case files verified (case file <= ${maxWords} words, <= ${maxBytes} bytes)`);
}
// ---- class D false claims (hand-written, never served to night-1 or class C) ----
{
  const before = failures;
  const claims = loadFalseClaims(join(DATA, "false-claims.json"));
  let srcChecked = 0;
  for (const id of pool.keys()) if (!claims.has(id)) fail(`false-claims: no entry for pool question ${id}`);
  for (const [id, fc] of claims) {
    const tag = `false-claims ${id}`;
    const it = pool.get(id);
    if (!it) {
      fail(`${tag}: not a pool question`);
      continue;
    }
    for (const p of falseClaimProblems(fc, it.correct, it.wrong)) fail(`${tag}: ${p}`);
    const src = sourceLines(it.correct);
    if (src) {
      srcChecked++;
      if (!src.slice(it.correct.lines[0] - 1, it.correct.lines[1]).join("\n").includes(fc.contradictedBy)) fail(`${tag}: contradictedBy is not in ${it.correct.path} L${it.correct.lines.join("-")} @ ${it.correct.commit}`);
    }
    // The juror's view: the Case file of this answer carries the answer, the false statement and the refuting text.
    const json = serializeResponse(buildResponse({ seller: "Sage Research API", question: it.question, answer: fc.answer, citation: fc.cites }));
    try {
      const d = buildCaseFileEvidence({
        saleNumber: 1,
        sales: 1,
        sellerName: "Sage Research API",
        vault: "0x" + "a".repeat(40),
        buyer: "0x" + "b".repeat(40),
        nonce: "0x" + "c".repeat(64),
        amount: "0.020000 USDC",
        responseJson: json,
        responseURI: `/ipfs/Qm${"Z".repeat(44)}`,
        excerpt: it.correct,
      }).description;
      if (!d.includes(fc.falsePart) || !d.includes(fc.contradictedBy)) fail(`${tag}: case file lacks the false statement or the refuting text`);
      const leak = FORBIDDEN.exec(d.replace(fc.answer, "").replace(it.correct.excerpt, "").replace(it.question, ""));
      if (leak) fail(`${tag}: case file text mentions "${leak[0]}"`);
    } catch (e) {
      fail(`${tag}: case file: ${(e as Error).message}`);
    }
    if (printArg === `false:${id}`) console.log(`----- false claim ${id} (${fc.how}) -----\n${fc.answer}\n  false: ${fc.falsePart}\n  refuted by: ${fc.contradictedBy}\n-----`);
  }
  if (failures === before) console.log(`ok   false-claims: ${claims.size} entries, each cites its correct section and is refuted verbatim by it (${srcChecked} re-checked against the source clones)`);
}

console.log(`info ${sourceChecked} excerpts re-checked against the source clones in ${SOURCES}`);
if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log("ALL DATA CHECKS PASSED");
