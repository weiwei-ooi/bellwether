// Buyer swarm: each HD wallet in --index-range asks one question through the stock x402 client, verifies the
// seller's receipt (signature + response hash) and stores it in data/receipts/<address>.json.
// Idempotent: a buyer with a stored receipt for this vault is skipped.
//   tsx scripts/swarm.ts --network fork|arbitrumSepolia --index-range 3000-3059 --seller http://127.0.0.1:4021
//                        [--deployments arbitrumSepolia] [--vault A] [--concurrency 6] [--retries 3] [--receipts-dir DIR]
import { arg, flag, networkFromArgs, assertRpcMatches } from "../../ops/lib/config.js";
import { buyerAccount } from "../../ops/lib/keys.js";
import { pool } from "../../ops/lib/pin.js";
import { BuyError, buyAnswer, listQuestions } from "../src/client.js";
import { appendReceipt, DEFAULT_RECEIPTS_DIR, loadBuyerFile } from "../src/store.js";
import { assertFreshRange, CLASS_C_RANGE, parseRange, targetFromArgs } from "../src/target.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
const t = targetFromArgs(net);
const dir = arg("receipts-dir") ?? DEFAULT_RECEIPTS_DIR;
const indices = parseRange(arg("index-range") ?? CLASS_C_RANGE);
assertFreshRange(indices, flag("allow-reuse"));
const concurrency = Number(arg("concurrency") ?? 6);
const retries = Number(arg("retries") ?? 3);

const questions = await listQuestions(t.sellerUrl);
if (questions.length === 0) throw new Error("seller lists no questions");
console.log(`swarm (${net.name}): ${indices.length} buyers -> ${t.sellerUrl}, vault ${t.vault}, ${questions.length} questions, receipts in ${dir}`);

type Row = { index: number; buyer: string; status: "ok" | "skipped" | "failed"; questionId?: string; detail?: string };
const rows = await pool(indices, concurrency, async (index, k): Promise<Row> => {
  const acct = buyerAccount(index);
  const buyer = acct.address;
  if (loadBuyerFile(dir, buyer).receipts.some((r) => r.vault === t.vault)) return { index, buyer, status: "skipped" };
  const q = questions[k % questions.length];
  for (let attempt = 1; ; attempt++) {
    try {
      const rec = await buyAnswer(acct as never, t, q.id);
      appendReceipt(dir, rec);
      console.log(`  #${index} ${buyer} ${q.id} ok ${rec.responseHash.slice(0, 10)} ${rec.settlementTx ?? ""}`);
      return { index, buyer, status: "ok", questionId: q.id };
    } catch (e) {
      // Only transport-level failures are retried; a bad receipt or a refused payment is final (no double pay).
      const retry = e instanceof BuyError && e.retryable;
      if (!retry || attempt >= retries) {
        console.log(`  #${index} ${buyer} ${q.id} FAILED: ${(e as Error).message}`);
        return { index, buyer, status: "failed", questionId: q.id, detail: (e as Error).message };
      }
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
});
const count = (s: Row["status"]) => rows.filter((r) => r.status === s).length;
console.log(`summary: ${count("ok")} bought+verified, ${count("skipped")} already had a receipt, ${count("failed")} failed`);
if (count("failed")) process.exitCode = 1;
