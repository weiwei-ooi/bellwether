// Shared per-class context: showcase sales, buyer wallets, EIP-3009 nonces, signed receipts, the
// response Merkle tree, the one case-file evidence per filed dispute, and the showcase table.
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeEventLog, keccak256, stringToBytes, toHex, type Account, type Address, type Hex } from "viem";
import {
  CLASSES,
  readJson,
  REPO_DIR,
  SHOWCASE_DIR,
  STATE_DIR,
  statePath,
  writeJson,
  type ClassConfig,
  type ClassName,
  type Deployments,
  type Network,
} from "./config.js";
import { clients, evidenceAbi, send, vaultAbi } from "./chain.js";
import { account, buyerAccount } from "./keys.js";
import { buildCaseFileEvidence, serializeEvidence, type Excerpt } from "../../showcase/src/format.js";

export type ShowcaseSale = {
  index: number;
  cheat: boolean;
  questionId: string;
  responseHash: Hex;
  responseFile: string;
  excerptFile: string;
};

export type Filed = {
  slot: number;
  primary: boolean;
  saleIndex: number;
  showcaseIndex: number;
  cheat: boolean;
  questionId: string;
  disputeId: string;
  fileTx: Hex;
  evidenceTx?: Hex;
  evidenceName?: string;
  ruling?: number;
};

export type ClassState = {
  network: string;
  cls: ClassName;
  vault: Address;
  epoch: string;
  steps: Record<string, Hex | string | boolean | undefined>;
  pins: Record<string, { cid: string; stub: boolean }>;
  sample?: number[];
  filed: Filed[];
  refunds?: { tx: Hex; count: number }[];
  checks?: Record<string, unknown>;
};

export function loadState(net: Network, cls: ClassName, vault: Address): ClassState {
  const s = readJson<ClassState | null>(statePath(net, cls), null);
  if (s && s.vault.toLowerCase() !== vault.toLowerCase()) throw new Error(`state file is for vault ${s.vault}, deployments say ${vault}`);
  return s ?? { network: net.name, cls, vault, epoch: "", steps: {}, pins: {}, filed: [] };
}
export const saveState = (net: Network, s: ClassState) => writeJson(statePath(net, s.cls), s);

export function showcaseSales(cls: ClassName): ShowcaseSale[] {
  const j = JSON.parse(readFileSync(join(SHOWCASE_DIR, "data", `answers-${cls}.json`), "utf8"));
  const sales = j.sales as ShowcaseSale[];
  sales.forEach((s, i) => {
    if (s.index !== i) throw new Error(`answers-${cls}.json sale ${i} has index ${s.index}`);
  });
  return sales;
}

/** The exact pinned/signed bytes of a response; asserts keccak256 == the recorded responseHash. */
export function responseBytes(sale: ShowcaseSale): string {
  const s = readFileSync(join(SHOWCASE_DIR, sale.responseFile), "utf8");
  const h = keccak256(stringToBytes(s));
  if (h !== sale.responseHash) throw new Error(`${sale.responseFile}: keccak ${h} != recorded ${sale.responseHash}`);
  return s;
}
/** The pinned excerpt of the source a response cites (written by gen-answers.ts next to the response). */
export const excerptOf = (sale: ShowcaseSale) => JSON.parse(readFileSync(join(SHOWCASE_DIR, sale.excerptFile), "utf8")) as Excerpt;

/** USDC base units as the vault's getCaseData formats them ("0.020000 USDC"). */
export const usdc = (u: bigint) => `${u / 1_000_000n}.${(u % 1_000_000n).toString().padStart(6, "0")} USDC`;

/** Everything a "Case file" needs besides what the vault itself records about the sale. */
export type CaseFileSource = {
  /** The exact bytes the seller signed and pinned (caller has hash-checked them). */
  responseJson: string;
  /** IPFS CID of those bytes; a stub CID is refused on a real network. */
  cid: string;
  stub: boolean;
  /** The pinned excerpt of the source the response cites. */
  excerpt: Excerpt;
  /** The (buyer, nonce) the caller believes this vault sale is; checked against salesPage. */
  buyer: Address;
  nonce: Hex;
};

/**
 * The `_evidence` string for one filed dispute, generic over where the response came from (night-1 showcase
 * files or the seller store): the self-contained "Case file" (showcase format.ts), built from the response
 * bytes, the excerpt, and the sale as the vault records it (buyer, nonce, amount, sale number of salesCount).
 */
export async function buildCaseFile(
  net: Network,
  a: { vault: Address; sellerName: string; epoch: bigint; saleIndex: number; src: CaseFileSource },
): Promise<{ name: string; json: string }> {
  const { pub } = clients(net);
  if (a.src.stub && !net.isFork) throw new Error(`sale ${a.saleIndex} has a stub CID on a real network`);
  const [page, count] = await Promise.all([
    pub.readContract({ address: a.vault, abi: vaultAbi, functionName: "salesPage", args: [a.epoch, BigInt(a.saleIndex), 1n] }) as Promise<
      readonly { buyer: Address; amount: bigint; nonce: Hex }[]
    >,
    pub.readContract({ address: a.vault, abi: vaultAbi, functionName: "salesCount", args: [a.epoch] }) as Promise<bigint>,
  ]);
  const entry = page[0];
  if (!entry || entry.buyer.toLowerCase() !== a.src.buyer.toLowerCase() || entry.nonce.toLowerCase() !== a.src.nonce.toLowerCase())
    throw new Error(`vault sale ${a.saleIndex} of epoch ${a.epoch} is not (${a.src.buyer}, ${a.src.nonce})`);
  const doc = buildCaseFileEvidence({
    saleNumber: a.saleIndex + 1,
    sales: Number(count),
    sellerName: a.sellerName,
    vault: a.vault,
    buyer: entry.buyer,
    nonce: entry.nonce,
    amount: usdc(entry.amount),
    responseJson: a.src.responseJson,
    responseURI: `/ipfs/${a.src.cid}`,
    excerpt: a.src.excerpt,
  });
  return { name: doc.name, json: serializeEvidence(doc) };
}

/** Submits one evidence string for a dispute from the deployer and checks the Evidence event. Returns the tx. */
/** The tx of the first "Case file" evidence `party` already submitted (W2-R6), from decoded Evidence logs. */
export function pickCaseFileLog(logs: readonly { transactionHash: Hex | null; args: { _party?: Address; _evidence?: string } }[], party: Address): Hex | null {
  for (const l of logs) {
    if (!l.transactionHash || l.args._party?.toLowerCase() !== party.toLowerCase()) continue;
    try {
      const name = (JSON.parse(l.args._evidence ?? "") as { name?: unknown }).name;
      if (typeof name === "string" && name.startsWith("Case file")) return l.transactionHash;
    } catch {
      /* not JSON: not ours */
    }
  }
  return null;
}

/**
 * The deployer's "Case file" already on chain for `disputeId`, or null (W2-R6: a crash after the evidence tx was
 * mined but before the local state was saved must not send a second Case file). The deployer's own Case file
 * cannot predate the dispute (the keeper posts it after filing), so `fromBlock` is the block of the tx that filed it;
 * the range is read in chunks. Audit round 2: evidence from OTHER parties can predate the dispute (the
 * EvidenceModule does not check that the id exists, and ids are sequential), so scripts/lookalike.ts reads from
 * the vault's deployment block, not from the filing block.
 */
export async function findCaseFileTx(net: Network, disputeId: string | bigint, fromBlock: bigint): Promise<Hex | null> {
  const { pub } = clients(net);
  const party = account("DEPLOYER_PK").address;
  const latest = await pub.getBlockNumber();
  for (let b = fromBlock; b <= latest; b += 100_000n) {
    const to = b + 99_999n > latest ? latest : b + 99_999n;
    const logs = await pub.getContractEvents({ address: net.evidenceModule, abi: evidenceAbi, eventName: "Evidence", args: { _externalDisputeID: BigInt(disputeId), _party: party }, fromBlock: b, toBlock: to });
    const hit = pickCaseFileLog(logs, party);
    if (hit) return hit;
  }
  return null;
}

/** The block of the tx that filed a dispute (fileDisputes or replaceRefused): where its evidence search starts. */
export async function fileBlockOf(net: Network, fileTx: Hex): Promise<bigint> {
  return (await clients(net).pub.getTransactionReceipt({ hash: fileTx })).blockNumber;
}

/** Submits the one "Case file" of a dispute, unless the deployer already submitted one (then returns that tx). */
export async function submitCaseFile(net: Network, disputeId: string | bigint, ev: string, label: string, opts: { fileTx?: Hex } = {}): Promise<Hex> {
  JSON.parse(ev); // must be valid JSON
  if (opts.fileTx) {
    const prior = await findCaseFileTx(net, disputeId, await fileBlockOf(net, opts.fileTx));
    if (prior) {
      console.log(`  ${label}: Case file already on chain (${prior}); not sending another`);
      return prior;
    }
  }
  const deployer = account("DEPLOYER_PK");
  const r = await send(net, deployer, { address: net.evidenceModule, abi: evidenceAbi, functionName: "submitEvidence", args: [BigInt(disputeId), ev] }, "evidence", label);
  const ok = r.logs.some((l) => {
    try {
      const e = decodeEventLog({ abi: evidenceAbi, data: l.data, topics: l.topics });
      return e.eventName === "Evidence" && e.args._externalDisputeID === BigInt(disputeId) && e.args._evidence === ev;
    } catch {
      return false;
    }
  });
  if (!ok) throw new Error(`no matching Evidence event for dispute ${disputeId}`);
  return r.transactionHash;
}

/** The night-1 "Case file" for a filed dispute, from the showcase files (buildCaseFile over the showcase sale). */
export async function caseFileEvidence(net: Network, s: ClassState, f: Filed, ctx: Ctx): Promise<{ name: string; json: string }> {
  const i = f.showcaseIndex;
  const sale = ctx.sales[i];
  const pinned = s.pins[i];
  if (!pinned) throw new Error(`sale ${i} not pinned`);
  return buildCaseFile(net, {
    vault: ctx.vault,
    sellerName: ctx.cfg.sellerName,
    epoch: BigInt(s.epoch),
    saleIndex: f.saleIndex,
    src: { responseJson: responseBytes(sale), cid: pinned.cid, stub: pinned.stub, excerpt: excerptOf(sale), buyer: ctx.buyers[i], nonce: ctx.nonces[i] },
  });
}

/** Buyer #i of a class. Class A buyer #0 is the watchdog (it must be a buyer to open the claim). */
export function buyerOf(cfg: ClassConfig, i: number): Account & { address: Address } {
  if (cfg.route === "claim" && i === 0) return account("WATCHDOG_PK");
  return buyerAccount(cfg.buyerBase + i);
}

/** Deterministic EIP-3009 nonce per (vault, sale): reruns re-derive it and the vault dedupes (from, nonce). */
export const authNonce = (vault: Address, i: number): Hex => keccak256(toHex(`bellwether:x402:${vault.toLowerCase()}:${i}`));

export type Ctx = {
  net: Network;
  cfg: ClassConfig;
  vault: Address;
  seller: Account & { address: Address };
  sales: ShowcaseSale[];
  buyers: Address[];
  nonces: Hex[];
  tree: StandardMerkleTree<[string, string, string]>;
  byBuyer: Map<string, number>;
};

export function context(net: Network, d: Deployments, cfg: ClassConfig): Ctx {
  const v = d.vaults[cfg.name];
  if (!v) throw new Error(`${cfg.name} not deployed on ${net.name}`);
  const sales = showcaseSales(cfg.name);
  const buyers = sales.map((_, i) => buyerOf(cfg, i).address);
  const nonces = sales.map((_, i) => authNonce(v.address, i));
  const tree = StandardMerkleTree.of(
    sales.map((s, i) => [buyers[i], nonces[i], s.responseHash] as [string, string, string]),
    ["address", "bytes32", "bytes32"],
  );
  const byBuyer = new Map(buyers.map((b, i) => [b.toLowerCase(), i]));
  return { net, cfg, vault: v.address, seller: account(cfg.sellerKey), sales, buyers, nonces, tree, byBuyer };
}

export async function signReceipt(ctx: Ctx, i: number): Promise<Hex> {
  return ctx.seller.signTypedData!({
    domain: { name: "Bellwether", version: "1", chainId: ctx.net.chainId, verifyingContract: ctx.vault },
    types: {
      Receipt: [
        { name: "vault", type: "address" },
        { name: "buyer", type: "address" },
        { name: "nonce", type: "bytes32" },
        { name: "responseHash", type: "bytes32" },
      ],
    },
    primaryType: "Receipt",
    message: { vault: ctx.vault, buyer: ctx.buyers[i], nonce: ctx.nonces[i], responseHash: ctx.sales[i].responseHash },
  });
}

export const proofOf = (ctx: Ctx, i: number) =>
  ctx.tree.getProof([ctx.buyers[i], ctx.nonces[i], ctx.sales[i].responseHash]) as Hex[];

/** Preflight: every sale's case file can be built (seller name, citation == excerpt, canonical bytes). */
export function checkCaseFiles(ctx: Ctx) {
  ctx.sales.forEach((sale, i) =>
    buildCaseFileEvidence({
      saleNumber: i + 1,
      sales: ctx.sales.length,
      sellerName: ctx.cfg.sellerName,
      vault: ctx.vault,
      buyer: ctx.buyers[i],
      nonce: ctx.nonces[i],
      amount: usdc(20_000n),
      responseJson: responseBytes(sale),
      responseURI: `/ipfs/Qm${"1".repeat(44)}`,
      excerpt: excerptOf(sale),
    }),
  );
}

/** Persists a class state; ops writes state/<network>-<class>.json, the keeper passes its own (fork copies). */
export type Persist = (s: ClassState) => void;

/** Submits the one "Case file" evidence item for a filed dispute (idempotent: once per dispute). */
export async function submitEvidence(net: Network, s: ClassState, f: Filed, ctx: Ctx, persist: Persist = (x) => saveState(net, x)) {
  if (f.evidenceTx) return;
  const { name, json: ev } = await caseFileEvidence(net, s, f, ctx);
  f.evidenceTx = await submitCaseFile(net, f.disputeId, ev, `submitEvidence ${ctx.cfg.name} #${f.disputeId}`, { fileTx: f.fileTx });
  f.evidenceName = name;
  persist(s);
}

/** Reads the vault's slots and records newly filed disputes (fileDisputes or replaceRefused). */
export async function syncFiled(net: Network, s: ClassState, ctx: Ctx, fileTx: Hex, persist: Persist = (x) => saveState(net, x)) {
  const { pub } = clients(net);
  const slots = (await pub.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "slotsOf", args: [BigInt(s.epoch)] })) as readonly {
    saleIndex: number;
    filed: boolean;
    disputeId: bigint;
  }[];
  const court = (await pub.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "courts", args: [BigInt(s.epoch)] })) as readonly [number, number, number];
  const sales = (await pub.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "salesPage", args: [BigInt(s.epoch), 0n, 10_000n] })) as readonly {
    buyer: Address;
    nonce: Hex;
  }[];
  slots.forEach((sl, slot) => {
    if (!sl.filed || s.filed.some((f) => f.slot === slot)) return;
    const sale = sales[sl.saleIndex];
    const i = ctx.byBuyer.get(sale.buyer.toLowerCase());
    if (i === undefined || ctx.nonces[i] !== sale.nonce) throw new Error(`slot ${slot}: sale ${sl.saleIndex} is not one of ours`);
    s.filed.push({
      slot,
      primary: slot < court[0],
      saleIndex: sl.saleIndex,
      showcaseIndex: i,
      cheat: ctx.sales[i].cheat,
      questionId: ctx.sales[i].questionId,
      disputeId: sl.disputeId.toString(),
      fileTx,
    });
  });
  persist(s);
}

/** Rewrites the showcase table from every class state: docs/showcase.md for the real network,
 *  packages/ops/state/showcase-<network>.md otherwise (fork ids must never land in the real doc). */
export function writeShowcase(net: Network) {
  const path = net.isFork ? join(STATE_DIR, `showcase-${net.name}.md`) : join(REPO_DIR, "docs", "showcase.md");
  const rows: string[] = [];
  for (const c of CLASSES) {
    const s = readJson<ClassState | null>(statePath(net, c), null);
    if (!s) continue;
    for (const f of s.filed)
      rows.push(
        `| ${c} | ${f.disputeId} | ${f.primary ? "primary" : "spare"} ${f.slot} | ${f.saleIndex} | ${f.showcaseIndex} (${f.questionId}) | ${f.cheat ? "cheat" : "honest"} | ${f.ruling ?? ""} | [case](${net.courtUi(f.disputeId)}) | [file](${net.explorerTx(f.fileTx)}) | ${f.evidenceTx ? `[evidence](${net.explorerTx(f.evidenceTx)})` : ""} |`,
      );
  }
  const body =
    `# Bellwether showcase cases (${net.name})\n\n` +
    `Every Kleros case filed during the event. The "intended" column is the planted label: the honest/cheat setting we gave the seller for that sale. It was never part of the evidence.\n\n` +
    `How to read the tables: "class" is our name for each run (smoke = the smoke test vault; A = vault A, epoch 0; B = vault B, epoch 0; C = vault A, epoch 1; D = vault A, epoch 3); these letters are not vault letters, and the dashboard shows only vault and epoch. "vault sale" and "slot" count from 0, the way the vault contract stores them. The dashboard and the Kleros Case files count from 1. Example: case 235 is vault sale 60, slot primary 0, which the dashboard shows as "sale 61" and "sample slot 1 of 5". A primary slot is one of the sales the random draw sent to court; a spare replaces a primary the court refused. "showcase sale" is the planned answer that sale delivered, with its question id in brackets. Ruling: 1 = not as promised (counts toward the refund), 2 = as promised, 0 = the court refused to rule.\n\n` +
    // A setext heading, not "## ": mergeShowcase keeps the file from the first "## " on, so this must stay in the generated head.
    `Night 1: smoke, class A and class B (3 Dec, run by ops scripts)\n---\n\n` +
    `| class | dispute | slot | vault sale | showcase sale | intended | ruling | court | filing tx | evidence tx |\n` +
    `|---|---|---|---|---|---|---|---|---|---|\n` +
    rows.join("\n") +
    "\n";
  writeFileSync(path, mergeShowcase(body, existsSync(path) ? readFileSync(path, "utf8") : ""));
  return path;
}

/** Final audit: the generated table replaces only the generated head of the file. Every hand-written section
 *  (from the first "## " heading on, e.g. "## Class C: vault A epoch 1") is kept as it is. */
export function mergeShowcase(generated: string, existing: string): string {
  const at = existing.search(/^## /m);
  return at < 0 ? generated : `${generated}\n\n${existing.slice(at)}`;
}
