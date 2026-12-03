// Builds the six fast-forward sales from showcase class A answers: the same question, answer and citation,
// re-serialized canonically with seller "Sage Research API ffwd" (the ffwd vault's sellerName, which the
// case file checks against the response). Deterministic; rerun after changing PICK.
//   tsx scripts/build-sales.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHOWCASE_DIR } from "../../ops/lib/config.js";
import { buildResponse, hashBytes, serializeResponse, type ResponseDoc } from "../../showcase/src/format.js";
import { FFWD_DIR, FFWD_SELLER_NAME } from "../lib/net.js";
import type { FfwdSale } from "../lib/sales.js";

/** Class A showcase indices: 0, 1, 3 honest; 2, 4, 9 cheat (cited the wrong section). */
const PICK = [0, 1, 2, 3, 4, 9];

const a = JSON.parse(readFileSync(join(SHOWCASE_DIR, "data", "answers-A.json"), "utf8")) as {
  sales: { index: number; cheat: boolean; questionId: string; responseFile: string; excerptFile: string }[];
};
mkdirSync(join(FFWD_DIR, "data", "responses"), { recursive: true });
const sales: FfwdSale[] = PICK.map((src, i) => {
  const s = a.sales[src];
  const orig = JSON.parse(readFileSync(join(SHOWCASE_DIR, s.responseFile), "utf8")) as ResponseDoc;
  const bytes = serializeResponse(buildResponse({ question: orig.question, answer: orig.answer, citation: orig.citation, seller: FFWD_SELLER_NAME }));
  const responseFile = `data/responses/sale-${i}.json`;
  writeFileSync(join(FFWD_DIR, responseFile), bytes);
  return { index: i, fromShowcaseA: src, cheat: s.cheat, questionId: s.questionId, responseHash: hashBytes(bytes), responseFile, showcaseExcerptFile: s.excerptFile };
});
writeFileSync(
  join(FFWD_DIR, "data", "ffwd-sales.json"),
  JSON.stringify({ note: "FAST-FORWARD demo sales (not Kleros). `cheat` is the content plan and is NEVER part of the evidence.", seller: FFWD_SELLER_NAME, sales }, null, 2) + "\n",
);
console.log(sales.map((s) => `${s.index}: ${s.questionId} ${s.cheat ? "cheat" : "honest"} ${s.responseHash}`).join("\n"));
