// One watchdog pass over one epoch of one vault:
//   buy a handful of answers through the stock x402 client (it is a buyer like any other) ->
//   let the agent judge every receipt against its own pinned sources ->
//   if the agent requested a claim (and the tool accepted it): wait until the epoch is Closed, then open the
//   claim through the guard (exact live bond, before holdbackEnd, before the VRF word) ->
//   publish a short note pinned to IPFS (stub CID on a fork / with --no-pin).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, type Account, type Address, type Hex } from "viem";
import { buyAnswer, listQuestions, type SellerTarget } from "../../buyers/src/client.js";
import { appendReceipt, loadBuyerFile, type ReceiptRecord } from "../../buyers/src/store.js";
import { clients, fmtEth, vaultAbi } from "../../ops/lib/chain.js";
import type { Network } from "../../ops/lib/config.js";
import { pin } from "../../ops/lib/pin.js";
import { runAgent, WATCHDOG_MODEL, WatchdogTools, type AgentReceipt, type AgentResult, type MessagesApi } from "./agent.js";
import { chainReader, openClaim, planClaim, type ClaimPlan } from "./claim.js";
import { assertSourcesReady } from "./sources.js";

export const WATCHDOG_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const WATCHDOG_RECEIPTS = join(WATCHDOG_DIR, "data", "receipts");

type Signer = Account & { address: Address; signTypedData: NonNullable<Account["signTypedData"]> };

export type WatchdogOpts = {
  net: Network;
  target: SellerTarget;
  account: Signer;
  epoch?: bigint;
  buy: number;
  receiptsDir?: string;
  api: MessagesApi;
  maxBond: bigint;
  pinStub: boolean;
  dryRun?: boolean;
  pollMs?: number;
  waitTimeoutMs?: number;
  /** Local clones of the pinned sources (default SOURCES_DIR). */
  sourcesDir?: string;
  /** Called while waiting for the epoch to close (fork rehearsals use it to warp time and close). */
  onWaiting?: (plan: ClaimPlan) => Promise<void>;
  log?: (s: string) => void;
};

export type WatchdogResult = {
  epoch: string;
  receipts: { id: string; questionId: string; nonce: Hex; responseHash: Hex }[];
  agent: AgentResult;
  claim: { tx: Hex; bond: string; reason: string } | { refused: string } | null;
  note: { cid: string; stub: boolean; file: string } | null;
};

async function epochOf(net: Network, vault: Address, rec: ReceiptRecord): Promise<bigint | null> {
  const { pub } = clients(net);
  const [ep, plus1] = (await pub.readContract({ address: vault, abi: vaultAbi, functionName: "saleOf", args: [rec.buyer, rec.nonce] })) as readonly [bigint, bigint];
  return plus1 === 0n ? null : ep;
}

export async function runWatchdog(o: WatchdogOpts): Promise<WatchdogResult> {
  // W2-R1: fail closed. Without our own pinned sources no answer can be judged, so nothing is bought, judged,
  // claimed or published.
  assertSourcesReady(o.sourcesDir);
  const say = o.log ?? ((s: string) => console.log(s));
  const { pub } = clients(o.net);
  const vault = o.target.vault;
  const dir = o.receiptsDir ?? WATCHDOG_RECEIPTS;
  const epoch = o.epoch ?? ((await pub.readContract({ address: vault, abi: vaultAbi, functionName: "currentEpoch" })) as bigint);
  say(`watchdog ${o.account.address} on vault ${vault} epoch ${epoch} (${o.net.name})`);

  // 1. Buy a handful of answers (only while the epoch is Open; the vault records the sale into the open epoch).
  const mine = async () => {
    const out: AgentReceipt[] = [];
    for (const rec of loadBuyerFile(dir, o.account.address).receipts.filter((r) => getAddress(r.vault) === vault)) {
      const e = await epochOf(o.net, vault, rec);
      if (e === epoch) out.push({ id: `r${out.length + 1}`, epoch: epoch.toString(), rec });
    }
    return out;
  };
  let receipts = await mine();
  const ep = await chainReader(o.net, vault).epochView(epoch);
  if (receipts.length < o.buy && ep.status === 1) {
    const qs = await listQuestions(o.target.sellerUrl);
    const have = new Set(receipts.map((r) => r.rec.questionId));
    const todo = qs.filter((q) => !have.has(q.id)).slice(0, o.buy - receipts.length);
    for (const q of todo) {
      try {
        const rec = await buyAnswer(o.account, o.target, q.id);
        appendReceipt(dir, rec);
        say(`  bought ${q.id}: ${rec.responseHash.slice(0, 10)} settle ${rec.settlementTx ?? "?"}`);
      } catch (e) {
        say(`  buy ${q.id} failed: ${(e as Error).message}`);
      }
    }
    receipts = await mine();
  }
  say(`  ${receipts.length} verified receipt(s) recorded in epoch ${epoch}`);
  if (receipts.length === 0) throw new Error("no receipts in this epoch: nothing to audit (and no standing to claim)");

  // 2. Judge.
  const tools = new WatchdogTools(epoch.toString(), receipts, o.sourcesDir);
  const agent = await runAgent(o.api, tools, { log: (s) => say(`  [agent] ${s}`) });
  for (const j of agent.judgments) say(`  judgment ${j.receiptId}: ${j.verdict} (${j.reason.slice(0, 120)})`);

  // 3. Claim (code-gated: agent.claimRequested is derived by code from the final judgments).
  let claim: WatchdogResult["claim"] = null;
  if (agent.claimRequested) {
    const reader = chainReader(o.net, vault);
    const deadline = Date.now() + (o.waitTimeoutMs ?? 6 * 3600_000);
    // Final audit: a transient RPC error while waiting for the close must not end the run without a claim (a plain
    // re-run after the close would audit the NEXT epoch). Retry until the deadline, naming the epoch.
    const plan1 = () => planClaimRetrying(() => planClaim(reader, epoch, o.account.address, { maxBond: o.maxBond }), deadline, o.pollMs ?? 30_000, (m) => say(`  claim (epoch ${epoch}): ${m}`));
    let plan = await plan1();
    while (plan.state === "wait" && Date.now() < deadline) {
      say(`  claim: ${plan.reason}; waiting (epoch ${epoch})`);
      if (o.onWaiting) await o.onWaiting(plan);
      else await new Promise((r) => setTimeout(r, o.pollMs ?? 30_000));
      plan = await plan1();
    }
    if (!plan.ok) claim = { refused: plan.reason };
    else if (o.dryRun) claim = { refused: `dry run: would send openClaim with ${fmtEth(plan.bond)} (${plan.reason})` };
    else {
      const r = await openClaim(o.net, vault, epoch, o.account, { maxBond: o.maxBond });
      claim = { tx: r.tx, bond: r.plan.bond.toString(), reason: r.plan.reason };
    }
    say(`  claim: ${JSON.stringify(claim)}`);
  }

  // 4. Public note: code-built facts + the agent's own short text (truncated), pinned.
  const doc = {
    schema: "bellwether.watchdog-note.v1",
    network: o.net.name,
    chainId: o.net.chainId,
    vault,
    epoch: epoch.toString(),
    watchdog: o.account.address,
    model: WATCHDOG_MODEL,
    checked: receipts.map((r) => {
      const j = agent.judgments.find((x) => x.receiptId === r.id);
      const d = JSON.parse(r.rec.body) as { citation: { url: string } };
      return { question: r.rec.questionId, nonce: r.rec.nonce, responseHash: r.rec.responseHash, citation: d.citation.url, verdict: j?.verdict ?? "not judged" };
    }),
    claim: claim && "tx" in claim ? { tx: claim.tx, bondWei: claim.bond } : null,
    note: agent.note ?? "",
  };
  const bytes = JSON.stringify(doc, null, 2) + "\n";
  const file = join(WATCHDOG_DIR, "data", "notes", `${o.net.name}-${vault}-${epoch}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  const p = await pin(bytes, `watchdog-note-${epoch}.json`, { stub: o.pinStub });
  say(`  note pinned: /ipfs/${p.cid}${p.stub ? " (stub CID, not on IPFS)" : ""}`);

  return {
    epoch: epoch.toString(),
    receipts: receipts.map((r) => ({ id: r.id, questionId: r.rec.questionId, nonce: r.rec.nonce, responseHash: r.rec.responseHash })),
    agent,
    claim,
    note: { cid: p.cid, stub: p.stub, file },
  };
}

/** Final audit: calls `f` until it resolves, logging and sleeping `pollMs` after each failure, until `deadline`
 *  (then the last error is thrown). */
export async function planClaimRetrying<T>(f: () => Promise<T>, deadline: number, pollMs: number, log: (m: string) => void, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (Date.now() >= deadline) throw e;
      log(`read failed (attempt ${i}): ${(e as Error).message.slice(0, 200)}; retrying in ${Math.round(pollMs / 1000)}s`);
      await sleep(pollMs);
    }
  }
}
