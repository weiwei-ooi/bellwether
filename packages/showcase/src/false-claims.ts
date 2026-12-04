// Class D "false claim" cheats (data/false-claims.json), written by hand from the pool excerpts, never by an LLM.
// Each one cites the CORRECT section of its question (the same verbatim excerpt an honest answer cites) but states
// something that excerpt plainly contradicts, so a juror reading only the Case file can rule 0x1:
//   - cites          = the pool item's correct { title, url };
//   - falsePart      = the false statement, a substring of the answer that does not occur in the excerpt;
//   - contradictedBy = a verbatim substring of the cited excerpt that refutes it.
// scripts/verify-data.ts checks every entry; packages/seller refuses to load a pool with a bad entry.
import { readFileSync } from "node:fs";
import type { Excerpt } from "./format.js";

export const FALSE_CLAIMS_SCHEMA = "bellwether.false-claims.v1" as const;

export type FalseClaim = {
  id: string; // pool question id
  how: string; // what was falsified (wrong number, inverted MUST, ...), for reviewers only
  cites: { title: string; url: string };
  answer: string;
  falsePart: string;
  contradictedBy: string;
};

// Same limits as the seller's acceptable() (packages/seller/src/answers.ts): plain prose of 8-120 words, in persona.
const OUT_OF_PERSONA = /reference|excerpt|provided text|the text (states|says)|(does not|doesn't) (specify|say|mention)|not specified/i;

/** Problems with one entry against the pool item's correct section (empty = fine). */
export function falseClaimProblems(fc: FalseClaim, correct: Pick<Excerpt, "title" | "url" | "excerpt">, wrong?: Pick<Excerpt, "url">): string[] {
  const out: string[] = [];
  const str = (x: unknown) => typeof x === "string" && x.trim().length > 0;
  if (!str(fc.answer) || !str(fc.falsePart) || !str(fc.contradictedBy)) return ["answer, falsePart and contradictedBy must be non-empty strings"];
  if (fc.cites?.url !== correct.url || fc.cites?.title !== correct.title) out.push("does not cite the question's correct section");
  if (wrong && fc.cites?.url === wrong.url) out.push("cites the wrong section (that is the misattribution cheat)");
  if (fc.contradictedBy.trim().length < 10) out.push("contradictedBy is too short to be meaningful");
  if (!correct.excerpt.includes(fc.contradictedBy)) out.push("contradictedBy does not occur verbatim in the cited excerpt");
  if (!fc.answer.includes(fc.falsePart)) out.push("falsePart does not occur in the answer");
  if (correct.excerpt.toLowerCase().includes(fc.falsePart.toLowerCase())) out.push("falsePart occurs in the excerpt (it would not be refuted)");
  if (fc.answer.includes(fc.contradictedBy)) out.push("the answer quotes the refuting text");
  const words = fc.answer.trim().split(/\s+/).length;
  if (words < 8 || words > 120 || /[<>]/.test(fc.answer) || OUT_OF_PERSONA.test(fc.answer)) out.push(`answer is not plain in-persona prose of 8-120 words (${words})`);
  return out;
}

/** id -> entry. Throws on a bad schema or a duplicate id (content checks: falseClaimProblems). */
export function loadFalseClaims(path: string): Map<string, FalseClaim> {
  const doc = JSON.parse(readFileSync(path, "utf8")) as { schema: string; items: FalseClaim[] };
  if (doc.schema !== FALSE_CLAIMS_SCHEMA) throw new Error(`unexpected false-claims schema ${doc.schema}`);
  const m = new Map<string, FalseClaim>();
  for (const it of doc.items) {
    if (m.has(it.id)) throw new Error(`duplicate false claim for ${it.id}`);
    m.set(it.id, it);
  }
  return m;
}
