// The question pool (packages/showcase/data/question-pool.json): each question has a correct and a wrong real
// source section with a verbatim excerpt. Buyers pick a question by id; no buyer text reaches the LLM.
// Class D adds one hand-written false claim per question (packages/showcase/data/false-claims.json, a separate
// file so the night-1 pool stays byte-identical): it cites the correct section and is contradicted by it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SHOWCASE_DIR } from "../../ops/lib/config.js";
import { falseClaimProblems, loadFalseClaims, type FalseClaim } from "../../showcase/src/false-claims.js";
import type { Excerpt } from "../../showcase/src/format.js";

export type PoolItem = {
  id: string;
  standard: string;
  question: string;
  correct: Excerpt & { words: number };
  wrong: Excerpt & { words: number };
  /** The class D false claim for this question (absent if false-claims.json is missing). */
  falseClaim?: FalseClaim;
};

export const POOL_FILE = join(SHOWCASE_DIR, "data", "question-pool.json");
export const FALSE_CLAIMS_FILE = join(SHOWCASE_DIR, "data", "false-claims.json");

/** The pool, with each item's false claim attached when the false-claims file exists. A false claim that fails its
 *  checks (wrong section, refuting text not verbatim in the excerpt, ...) is an error: never served. */
export function loadPool(path = POOL_FILE, falseClaimsPath: string | null = FALSE_CLAIMS_FILE): Map<string, PoolItem> {
  const doc = JSON.parse(readFileSync(path, "utf8")) as { schema: string; items: PoolItem[] };
  if (doc.schema !== "bellwether.question-pool.v1") throw new Error(`unexpected pool schema ${doc.schema}`);
  const pool = new Map(doc.items.map((it) => [it.id, it]));
  if (falseClaimsPath && existsSync(falseClaimsPath)) {
    for (const [id, fc] of loadFalseClaims(falseClaimsPath)) {
      const it = pool.get(id);
      if (!it) throw new Error(`false claim for ${id}: not a pool question`);
      const bad = falseClaimProblems(fc, it.correct, it.wrong);
      if (bad.length) throw new Error(`false claim for ${id}: ${bad.join("; ")}`);
      it.falseClaim = fc;
    }
  }
  return pool;
}

/** Pool questions with no false claim (CHEAT_MODE=mix refuses to start unless this is empty). */
export const withoutFalseClaim = (pool: Map<string, PoolItem>) => [...pool.values()].filter((it) => !it.falseClaim).map((it) => it.id);

export const excerptOf = (src: Excerpt & { words?: number }): Excerpt => ({
  title: src.title,
  url: src.url,
  repo: src.repo,
  commit: src.commit,
  path: src.path,
  lines: src.lines,
  excerpt: src.excerpt,
});
