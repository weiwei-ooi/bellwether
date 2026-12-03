// The question pool (packages/showcase/data/question-pool.json): each question has a correct and a wrong real
// source section with a verbatim excerpt. Buyers pick a question by id; no buyer text reaches the LLM.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SHOWCASE_DIR } from "../../ops/lib/config.js";
import type { Excerpt } from "../../showcase/src/format.js";

export type PoolItem = { id: string; standard: string; question: string; correct: Excerpt & { words: number }; wrong: Excerpt & { words: number } };

export function loadPool(path = join(SHOWCASE_DIR, "data", "question-pool.json")): Map<string, PoolItem> {
  const doc = JSON.parse(readFileSync(path, "utf8")) as { schema: string; items: PoolItem[] };
  if (doc.schema !== "bellwether.question-pool.v1") throw new Error(`unexpected pool schema ${doc.schema}`);
  return new Map(doc.items.map((it) => [it.id, it]));
}

export const excerptOf = (src: Excerpt & { words?: number }): Excerpt => ({
  title: src.title,
  url: src.url,
  repo: src.repo,
  commit: src.commit,
  path: src.path,
  lines: src.lines,
  excerpt: src.excerpt,
});
