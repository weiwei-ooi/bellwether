// Shared per-class context: showcase sales, buyer wallets, EIP-3009 nonces, signed receipts, the
// response Merkle tree, the one case-file evidence per filed dispute, and the showcase table.
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeEventLog, keccak256, stringToBytes, toHex, type Account, type Address, type Hex } from "viem";
import {
  CLASSES,
  OPS_DIR,
  readJson,
  REPO_DIR,
  SHOWCASE_DIR,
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
const usdc = (u: bigint) => `${u / 1_000_000n}.${(u % 1_000_000n).toString().padStart(6, "0")} USDC`;

/**
 * The `_evidence` string for one filed dispute: the self-contained "Case file" (format.ts), built from
 * the hash-checked response bytes, the excerpt file written with them, and the sale as the vault records it.
 */
export async function caseFileEvidence(net: Network, s: ClassState, f: Filed, ctx: Ctx): Promise<{ name: string; json: string }> {
  const { pub } = clients(net);
  const i = f.showcaseIndex;
  const sale = ctx.sales[i];
  const pinned = s.pins[i];
  if (!pinned) throw new Error(`sale ${i} not pinned`);
  if (pinned.stub && !net.isFork) throw new Error(`sale ${i} has a stub CID on a real network`);
  const [entry] = (await pub.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "salesPage", args: [BigInt(s.epoch), BigInt(f.saleIndex), 1n] })) as readonly {
    buyer: Address;
    amount: bigint;
    nonce: Hex;
  }[];
  if (!entry || entry.buyer.toLowerCase() !== ctx.buyers[i].toLowerCase() || entry.nonce !== ctx.nonces[i]) throw new Error(`vault sale ${f.saleIndex} is not showcase sale ${i}`);
  const doc = buildCaseFileEvidence({
    saleNumber: f.saleIndex + 1,
    sales: ctx.sales.length,
    sellerName: ctx.cfg.sellerName,
    vault: ctx.vault,
    buyer: entry.buyer,
    nonce: entry.nonce,
    amount: usdc(entry.amount),
    responseJson: responseBytes(sale),
    responseURI: `/ipfs/${pinned.cid}`,
    excerpt: excerptOf(sale),
  });
  return { name: doc.name, json: serializeEvidence(doc) };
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

/** Submits the one "Case file" evidence item for a filed dispute (idempotent: once per dispute). */
export async function submitEvidence(net: Network, s: ClassState, f: Filed, ctx: Ctx) {
  if (f.evidenceTx) return;
  const { name, json: ev } = await caseFileEvidence(net, s, f, ctx);
  JSON.parse(ev); // must be valid JSON
  const deployer = account("DEPLOYER_PK");
  const r = await send(
    net,
    deployer,
    { address: net.evidenceModule, abi: evidenceAbi, functionName: "submitEvidence", args: [BigInt(f.disputeId), ev] },
    "evidence",
    `submitEvidence ${ctx.cfg.name} #${f.disputeId}`,
  );
  const ok = r.logs.some((l) => {
    try {
      const e = decodeEventLog({ abi: evidenceAbi, data: l.data, topics: l.topics });
      return e.eventName === "Evidence" && e.args._externalDisputeID === BigInt(f.disputeId) && e.args._evidence === ev;
    } catch {
      return false;
    }
  });
  if (!ok) throw new Error(`no matching Evidence event for dispute ${f.disputeId}`);
  f.evidenceTx = r.transactionHash;
  f.evidenceName = name;
  saveState(net, s);
}

/** Reads the vault's slots and records newly filed disputes (fileDisputes or replaceRefused). */
export async function syncFiled(net: Network, s: ClassState, ctx: Ctx, fileTx: Hex) {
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
  saveState(net, s);
}

/** Rewrites the showcase table from every class state: docs/showcase.md for the real network,
 *  packages/ops/state/showcase-<network>.md otherwise (fork ids must never land in the real doc). */
export function writeShowcase(net: Network) {
  const path = net.isFork ? join(OPS_DIR, "state", `showcase-${net.name}.md`) : join(REPO_DIR, "docs", "showcase.md");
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
    `Written by \`packages/ops\` (run-class.ts / watch.ts). The "intended" column is the content plan and is NEVER part of the evidence.\n\n` +
    `| class | dispute | slot | vault sale | showcase sale | intended | ruling | court | filing tx | evidence tx |\n` +
    `|---|---|---|---|---|---|---|---|---|---|\n` +
    rows.join("\n") +
    "\n";
  writeFileSync(path, body);
  return path;
}
