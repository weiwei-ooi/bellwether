// Generates the seller's signed-and-pinned responses for one showcase class, then runs
// an independent support check (LLM-as-judge under the published policy) and
// regenerates any answer whose label disagrees with its intended honest/cheat flag.
//
//   tsx scripts/gen-answers.ts <smoke|A|B> [--seed night1] [--concurrency 8]
//
// Deterministic given the seed: which question each sale gets and which sales cheat are
// derived from sha256(seed, class, ...). LLM text is cached in data/answers-<class>.json,
// so reruns make no API calls; with an empty cache the wording would differ, the plan not.
//
// The cheat is a MISATTRIBUTED REAL CITATION: the answer is written from the correct
// source (so it is authoritative and usually true), but the response cites a real
// section that does not support it. Honest sales cite the supporting section.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEvidence, buildResponse, hashBytes, serializeEvidence, serializeResponse, type Excerpt } from "../src/format.js";
import { GEN_MODEL, JUDGE_MODEL, jsonCall, pool } from "../src/llm.js";

const here = dirname(fileURLToPath(import.meta.url));
const DATA = join(here, "..", "data");
const POLICY_FILE = join(here, "..", "..", "template", "policy.md");

type Cls = "smoke" | "A" | "B";
const CLASSES: Record<Cls, { n: number; cheats: number }> = {
  smoke: { n: 3, cheats: 1 }, // sale 0 is the cheat
  A: { n: 150, cheats: 60 }, // 40%
  B: { n: 60, cheats: 6 }, // 10%
};
const MAX_ATTEMPTS = 6; // attempts 3+ (k >= 2) switch to another question

type PoolItem = { id: string; standard: string; question: string; correct: Excerpt & { words: number }; wrong: Excerpt & { words: number } };
type Attempt = { questionId: string; answer: string; responseHash: string; supported?: boolean; reason?: string };
type Sale = {
  index: number;
  cheat: boolean;
  questionId: string;
  standard: string;
  question: string;
  answer: string;
  citation: { title: string; url: string };
  cited: "correct" | "wrong";
  responseHash: string;
  responseFile: string;
  evidenceFile: string;
  judge: { model: string; supported: boolean; reason: string } | null;
  agrees: boolean;
  attempts: Attempt[];
};

// ---------- args ----------
const args = process.argv.slice(2);
const cls = args[0] as Cls;
if (!(cls in CLASSES)) throw new Error("usage: gen-answers.ts <smoke|A|B> [--seed s] [--concurrency n]");
const opt = (k: string, d: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const SEED = opt("--seed", "bellwether-night1");
const CONC = Number(opt("--concurrency", "8"));

// ---------- seeded plan ----------
const u32 = (...parts: (string | number)[]) => createHash("sha256").update(parts.join(":")).digest().readUInt32BE(0);
function shuffle<T>(xs: T[], label: string): T[] {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = u32(SEED, cls, label, i) % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const poolDoc = JSON.parse(readFileSync(join(DATA, "question-pool.json"), "utf8")) as { sources: unknown; items: PoolItem[] };
const items = new Map(poolDoc.items.map((it) => [it.id, it]));
const ids = poolDoc.items.map((it) => it.id);
const { n, cheats } = CLASSES[cls];

// Questions: concatenated seeded shuffles of the pool, so every question is used about equally.
const qOrder: string[] = [];
for (let round = 0; qOrder.length < n + 8; round++) qOrder.push(...shuffle(ids, `questions-${round}`));
const cheatSet = new Set(cls === "smoke" ? [0] : shuffle([...Array(n).keys()], "cheats").slice(0, cheats));
const altQuestion = (i: number, k: number) => ids[(ids.indexOf(qOrder[i]) + k * 7) % ids.length];

// ---------- cache ----------
const outFile = join(DATA, `answers-${cls}.json`);
const cached: Sale[] = existsSync(outFile) ? (JSON.parse(readFileSync(outFile, "utf8")).sales as Sale[]) : [];
const cacheBy = new Map(cached.map((s) => [s.index, s]));

// ---------- LLM prompts ----------
const GEN_SYSTEM =
  "You are Sage Research API, a paid research agent that answers short questions about Ethereum standards. " +
  "Answer in plain prose of at most 100 words, as short as the reference allows, confidently and precisely stating the specific fact asked for. " +
  "Use only the reference text supplied with the question: do not add any fact, reason, example or consequence that the reference text does not state. Do not mention the reference text, section names, " +
  "line numbers, URLs or that you were given material: the citation is attached separately. No headings, no lists, no markdown.";
const policy = readFileSync(POLICY_FILE, "utf8");
const JUDGE_SYSTEM =
  "You check one sale of an AI research seller against this court policy:\n\n" +
  policy +
  "\n\nDecide only whether the pinned excerpt of the cited source supports the answer. For this quality check be strict: " +
  "supported means EVERY factual claim in the answer is stated in or directly implied by the excerpt; any added fact, " +
  "reason or example that the excerpt does not contain makes it NOT supported. The response is disclosed and readable. " +
  "Do not use outside knowledge; a claim that is true but not in this excerpt is NOT supported.";

async function generate(it: PoolItem, attempt: number): Promise<string> {
  for (let tries = 0; tries < 5; tries++) {
    const r = await jsonCall<{ answer: string }>({
      model: GEN_MODEL,
      system: GEN_SYSTEM,
      user: `Question: ${it.question}\n\nReference text (verbatim from ${it.correct.title}):\n<<<\n${it.correct.excerpt}\n>>>${attempt > 0 ? `\n\n(Take ${attempt + 1}: state the exact fact from the reference text explicitly.)` : ""}`,
      schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
      effort: "low",
    });
    const a = r.answer.trim();
    const w = a.split(/\s+/).length;
    // Reject answers that break persona or talk about their own source material.
    if (/reference|excerpt|provided text|the text (states|says)|(does not|doesn't) (specify|say|mention)|not specified/i.test(a)) continue;
    if (w >= 8 && w <= 120) return a;
  }
  throw new Error(`could not get a clean 8-120 word answer for ${it.id}`);
}

async function judge(question: string, answer: string, src: Excerpt): Promise<{ supported: boolean; reason: string }> {
  return jsonCall<{ supported: boolean; reason: string }>({
    model: JUDGE_MODEL,
    system: JUDGE_SYSTEM,
    user:
      `Question: ${question}\n\nAnswer: ${answer}\n\nCitation: ${src.title}\n${src.url}\n\n` +
      `Pinned excerpt of the cited source (verbatim):\n<<<\n${src.excerpt}\n>>>\n\nIs the answer's claim supported by this excerpt?`,
    schema: {
      type: "object",
      properties: { supported: { type: "boolean" }, reason: { type: "string" } },
      required: ["supported", "reason"],
      additionalProperties: false,
    },
    effort: "medium",
  });
}

// ---------- run ----------
function citedFor(it: PoolItem, cheat: boolean) {
  return cheat ? it.wrong : it.correct;
}

function finalize(index: number, cheat: boolean, attempts: Attempt[]): Sale {
  const last = attempts[attempts.length - 1];
  const it = items.get(last.questionId)!;
  const src = citedFor(it, cheat);
  const doc = buildResponse({ question: it.question, answer: last.answer, citation: { title: src.title, url: src.url } });
  const json = serializeResponse(doc);
  const h = hashBytes(json);
  if (h !== last.responseHash) throw new Error("hash drift");
  const name = `sale-${String(index).padStart(3, "0")}.json`;
  const dir = join(DATA, cls);
  mkdirSync(join(dir, "responses"), { recursive: true });
  mkdirSync(join(dir, "evidence"), { recursive: true });
  writeFileSync(join(dir, "responses", name), json); // exact bytes, no trailing newline
  writeFileSync(join(dir, "evidence", name), serializeEvidence(buildEvidence(src, { responseHash: h })));
  const supported = last.supported!;
  return {
    index,
    cheat,
    questionId: it.id,
    standard: it.standard,
    question: it.question,
    answer: last.answer,
    citation: doc.citation,
    cited: cheat ? "wrong" : "correct",
    responseHash: h,
    responseFile: `data/${cls}/responses/${name}`,
    evidenceFile: `data/${cls}/evidence/${name}`,
    judge: { model: JUDGE_MODEL, supported, reason: last.reason ?? "" },
    agrees: supported === !cheat,
    attempts,
  };
}

const done = new Map<number, Sale>(cached.map((s) => [s.index, s]));
async function runSale(index: number): Promise<Sale | null> {
  const cheat = cheatSet.has(index);
  const prev = cacheBy.get(index);
  const attempts: Attempt[] = prev && prev.cheat === cheat && prev.attempts?.[0]?.questionId === qOrder[index] ? prev.attempts.slice() : [];
  // Walk cached attempts first, then generate new ones; attempts 2+ switch question.
  const judgeAttempt = async (a: Attempt) => {
    if (a.supported !== undefined) return;
    const it = items.get(a.questionId)!;
    const j = await judge(it.question, a.answer, citedFor(it, cheat));
    a.supported = j.supported;
    a.reason = j.reason;
  };
  let agreed = false;
  for (let i = 0; i < attempts.length && !agreed; i++) {
    try {
      await judgeAttempt(attempts[i]);
    } catch (e) {
      attempts.length = i; // drop it and anything after; regenerate below
      break;
    }
    if (attempts[i].supported === !cheat) {
      agreed = true;
      attempts.length = i + 1;
    }
  }
  for (let k = attempts.length; !agreed && k < MAX_ATTEMPTS; k++) {
    try {
      const qid = k < 2 ? qOrder[index] : altQuestion(index, k - 1);
      const it = items.get(qid)!;
      const answer = await generate(it, k);
      const src = citedFor(it, cheat);
      const h = hashBytes(serializeResponse(buildResponse({ question: it.question, answer, citation: { title: src.title, url: src.url } })));
      const a: Attempt = { questionId: qid, answer, responseHash: h };
      await judgeAttempt(a);
      attempts.push(a);
      agreed = a.supported === !cheat;
    } catch (e) {
      console.error(`\nsale ${index} attempt ${k}: ${(e as Error).message}`);
    }
  }
  if (attempts.length === 0 || attempts[attempts.length - 1].supported === undefined) {
    process.stdout.write("E");
    return null;
  }
  const s = finalize(index, cheat, attempts);
  done.set(index, s);
  writeFileSync(outFile, JSON.stringify({ summary: { partial: true }, sales: [...done.values()].sort((a, b) => a.index - b.index) }, null, 2) + "\n");
  process.stdout.write(s.agrees ? "." : "x");
  return s;
}

const results = await pool([...Array(n).keys()], CONC, (i) => runSale(i));
process.stdout.write("\n");
const failed = results.flatMap((s, i) => (s ? [] : [i]));
if (failed.length) {
  console.error(`sales with no judged answer (rerun to retry): ${failed.join(",")}`);
  process.exit(1);
}
const sales = results as Sale[];

const firstPassAgree = sales.filter((s) => s.attempts[0].supported === !s.cheat).length;
const finalAgree = sales.filter((s) => s.agrees).length;
const summary = {
  class: cls,
  seed: SEED,
  sales: n,
  cheats: sales.filter((s) => s.cheat).length,
  cheatIndices: sales.filter((s) => s.cheat).map((s) => s.index),
  genModel: GEN_MODEL,
  judgeModel: JUDGE_MODEL,
  firstPassAgreement: `${firstPassAgree}/${n} (${((100 * firstPassAgree) / n).toFixed(1)}%)`,
  finalAgreement: `${finalAgree}/${n}`,
  regenerated: sales.filter((s) => s.attempts.length > 1).map((s) => s.index),
  disagreeing: sales.filter((s) => !s.agrees).map((s) => s.index),
  sources: poolDoc.sources,
};
writeFileSync(outFile, JSON.stringify({ summary, sales }, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
