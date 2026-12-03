import { readFileSync } from "node:fs";
import { join } from "node:path";
import { keccak256, toHex, type Hex } from "viem";
import { buildResponse, serializeResponse } from "../../showcase/src/format.js";
import { SHOWCASE_DIR } from "../../ops/lib/config.js";
import type { ReceiptRecord } from "../../buyers/src/store.js";
import type { AgentReceipt } from "../src/agent.js";

type Ex = { title: string; url: string; excerpt: string };
export type PoolItem = { id: string; question: string; correct: Ex; wrong: Ex };
export const POOL: PoolItem[] = JSON.parse(readFileSync(join(SHOWCASE_DIR, "data", "question-pool.json"), "utf8")).items;
export const item = (id: string) => POOL.find((p) => p.id === id)!;

export function receipt(id: string, questionId: string, answer: string, cite: "correct" | "wrong", epoch = "1"): AgentReceipt {
  const it = item(questionId);
  const body = serializeResponse(buildResponse({ question: it.question, answer, citation: { title: it[cite].title, url: it[cite].url } }));
  const rec: ReceiptRecord = {
    schema: "bellwether.buyer-receipt.v1",
    network: "test",
    chainId: 421614,
    vault: "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179",
    signer: "0x822b55d937592D4F46d226f7d64851194FF53fC7",
    buyer: "0x00000000000000000000000000000000000000b1",
    nonce: keccak256(toHex(id)),
    questionId,
    responseHash: keccak256(toHex(body)),
    receiptSig: "0x" as Hex,
    body,
    sellerUrl: "http://mock",
    boughtAt: new Date(0).toISOString(),
  };
  return { id, epoch, rec };
}
