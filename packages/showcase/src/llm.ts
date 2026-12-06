// Anthropic client for the showcase generator and judge.
// The key is read at runtime from the secrets file and never logged or written anywhere.
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Default: `secrets/anthropic.env` at the repo root (gitignored), whatever folder a script is started from. */
export const SECRETS_FILE = process.env.ANTHROPIC_ENV_FILE ?? join(dirname(fileURLToPath(import.meta.url)), "../../../secrets/anthropic.env");
/** Cheapest current Haiku: writes the seller's answers. */
export const GEN_MODEL = "claude-haiku-5-5";
/** Different model family member for the independent support check. */
export const JUDGE_MODEL = "claude-sonnet-5-5";

function readKey(): string {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  const text = readFileSync(SECRETS_FILE, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?ANTHROPIC_API_KEY\s*=\s*(.*)\s*$/.exec(line);
    if (m) return m[1].replace(/^["']|["']$/g, "");
  }
  throw new Error(`ANTHROPIC_API_KEY not found in ${SECRETS_FILE}`);
}

let client: Anthropic | undefined;
export function anthropic(): Anthropic {
  client ??= new Anthropic({ apiKey: readKey(), maxRetries: 4 });
  return client;
}

/** One structured-output call; returns the parsed JSON object. */
export async function jsonCall<T>(opts: {
  model: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  effort: "low" | "medium" | "high";
  maxTokens?: number;
}): Promise<T> {
  const res = await anthropic().messages.create({
    model: opts.model,
    max_tokens: opts.maxTokens ?? 8000,
    system: opts.system,
    messages: [{ role: "user", content: opts.user }],
    output_config: { effort: opts.effort, format: { type: "json_schema", schema: opts.schema } },
  });
  if (res.stop_reason === "refusal") throw new Error(`model refused (${opts.model})`);
  if (res.stop_reason === "max_tokens") throw new Error(`hit max_tokens (${opts.model})`);
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return JSON.parse(text) as T;
}

/** Run async tasks with bounded concurrency, preserving order. */
export async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}
