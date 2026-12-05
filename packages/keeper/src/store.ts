// The seller store as the keeper sees it: the seller's own SellerStore (packages/seller/src/store.ts) matched
// against the vault's sale records, the response Merkle tree the seller commits, and the Case file source of a
// stored response (excerpt chosen from the question pool by questionId, mode and cheat kind).
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { type Address, type Hex } from "viem";
import { SellerStore, type StoreRecord } from "../../seller/src/store.js";
import { excerptOf, loadPool, type PoolItem } from "../../seller/src/pool.js";
import type { SaleView } from "../../ops/lib/lifecycle.js";
import type { CaseFileSource } from "../../ops/lib/flow.js";
import { hashBytes, type Excerpt, type ResponseDoc } from "../../showcase/src/format.js";

export { SellerStore, loadPool, type StoreRecord, type PoolItem };

export type Leaf = [string, string, string];
export const LEAF_TYPES = ["address", "bytes32", "bytes32"];

export type EpochIndex = {
  /** vault sale index -> the store record that served it */
  bySale: Map<number, StoreRecord>;
  /** vault sale indices the store has no record for (cannot be disclosed: they count as liable if sampled) */
  missing: number[];
  /** store records of this vault epoch that match no vault sale (served but not recorded on chain) */
  orphans: StoreRecord[];
  tree: StandardMerkleTree<Leaf> | null;
  root: Hex | null;
};

const key = (from: string, nonce: string) => `${from.toLowerCase()}:${nonce.toLowerCase()}`;

/**
 * Matches the store's records to the vault's sales of one epoch by (from, nonce) (the store's own epoch field is
 * advisory; the vault's sale record is the truth) and builds the StandardMerkleTree over the matched leaves
 * (from, nonce, responseHash). Order-independent: the tree sorts its leaves.
 */
export function indexEpoch(records: StoreRecord[], vault: Address, epoch: bigint, sales: readonly SaleView[]): EpochIndex {
  const mine = new Map<string, StoreRecord>();
  for (const r of records) {
    if (r.vault.toLowerCase() !== vault.toLowerCase()) continue;
    const k = key(r.from, r.nonce);
    const had = mine.get(k);
    // first served record wins (as SellerStore.epochRecords); an unserved one (F3) only when nothing was served
    if (!had || (had.served === false && r.served !== false)) mine.set(k, r);
  }
  const bySale = new Map<number, StoreRecord>();
  const missing: number[] = [];
  const used = new Set<string>();
  sales.forEach((s, i) => {
    const k = key(s.buyer, s.nonce);
    const r = mine.get(k);
    if (r) {
      bySale.set(i, r);
      used.add(k);
    } else missing.push(i);
  });
  const orphans = [...mine.values()].filter((r) => r.epoch === epoch.toString() && !used.has(key(r.from, r.nonce)));
  const leaves = [...bySale.values()].map((r) => [r.from, r.nonce, r.responseHash] as Leaf);
  const tree = leaves.length ? StandardMerkleTree.of(leaves, LEAF_TYPES) : null;
  return { bySale, missing, orphans, tree, root: tree ? (tree.root as Hex) : null };
}

/** verify-epoch's receipt check. A sale counts when a buyer-held receipt (same buyer and nonce) carries the matched store
 *  record's responseHash. A sale charged but not served (class D runbook section 4, "If the sales stop short": the settle
 *  landed but the buyer got an error) has no receipt and only the seller's unserved record; it is listed apart instead
 *  of failing. A served record with no receipt, or a receipt with another hash, is neither, so the check still fails. */
export function receiptCoverage(
  sales: readonly Pick<SaleView, "buyer" | "nonce">[],
  bySale: Map<number, StoreRecord>,
  receipts: readonly { buyer: string; nonce: string; responseHash: string }[],
): { withReceipt: number; unservedNoReceipt: number[] } {
  let withReceipt = 0;
  const unservedNoReceipt: number[] = [];
  sales.forEach((s, i) => {
    const rec = bySale.get(i);
    const rc = receipts.find((r) => r.buyer.toLowerCase() === s.buyer.toLowerCase() && r.nonce.toLowerCase() === s.nonce.toLowerCase());
    if (rc && rec && rc.responseHash.toLowerCase() === rec.responseHash.toLowerCase()) withReceipt++;
    else if (!rc && rec?.served === false) unservedNoReceipt.push(i);
  });
  return { withReceipt, unservedNoReceipt };
}

/** Planted-mode counts of a set of store records ("honest", "cheat/misattribution", "cheat/falseClaim"); records written
 *  before class D have no cheatKind and count as misattributions. verify-epoch prints it for an epoch's matched sales. */
export function storeModes(records: Iterable<StoreRecord>): Record<string, number> {
  const m: Record<string, number> = {};
  for (const r of records) {
    const k = r.mode === "cheat" ? `cheat/${r.cheatKind ?? "misattribution"}` : r.mode;
    m[k] = (m[k] ?? 0) + 1;
  }
  return m;
}

/** verify-epoch's push check. distribute() emits Refund(..., 0, false) for every sale when nothing is owed (all cases
 *  ruled as promised): a 0 refund is never pushed and never owed. A real refund (amount > 0) whose push failed was
 *  credited to `owed` instead, and still fails the check. */
export const refundsAllPushed = (refunds: readonly { amount: bigint; pushed: boolean }[]) => refunds.every((r) => r.pushed || r.amount === 0n);

/** The exact tree the keeper committed on chain (W2-R3), saved in its state before commitResponses is sent. */
export type CommittedTree = { root: Hex; tree: ReturnType<StandardMerkleTree<Leaf>["dump"]> };

export const committedOf = (idx: EpochIndex): CommittedTree | null => (idx.tree && idx.root ? { root: idx.root, tree: idx.tree.dump() } : null);

/** Where the keeper keeps the trees it sent (final audit: a re-commit that never lands must not lose the tree that
 *  is on chain). `committed` is the last one sent; `committedTrees` holds every tree sent, one per root. */
export type CommitLog = { committed?: CommittedTree; committedTrees?: CommittedTree[] };

/** Records a tree before its commitResponses is sent. Earlier trees are kept (one per root), so whichever root ends
 *  up on chain (the new one, or the old one when the re-commit reverts, times out or is never sent) has its tree. */
export function recordCommit(rec: CommitLog, t: CommittedTree) {
  const all = rec.committedTrees ?? (rec.committed ? [rec.committed] : []);
  rec.committedTrees = [...all.filter((x) => x.root.toLowerCase() !== t.root.toLowerCase()), t];
  rec.committed = t;
}

/** The saved tree whose root is the one on chain, or undefined. */
export function committedFor(rec: CommitLog, onChainRoot: Hex): CommittedTree | undefined {
  const all = [...(rec.committedTrees ?? []), ...(rec.committed ? [rec.committed] : [])];
  return all.find((x) => x.root.toLowerCase() === onChainRoot.toLowerCase());
}

/**
 * The disclosure index from the SAVED committed tree rather than from the store as it is now (W2-R3): a record
 * that reached the store after the commit (or after COMMIT_GRACE) must not change the root the proofs are built
 * against. A sale is disclosable iff a store record matches one of the committed leaves (from, nonce, responseHash).
 */
export function indexCommitted(c: CommittedTree, records: StoreRecord[], vault: Address, sales: readonly SaleView[]): EpochIndex {
  const tree = StandardMerkleTree.load(c.tree);
  if ((tree.root as Hex).toLowerCase() !== c.root.toLowerCase()) throw new Error(`saved tree root ${tree.root} != ${c.root}`);
  const leafKey = (from: string, nonce: string, hash: string) => `${key(from, nonce)}:${hash.toLowerCase()}`;
  const leaves = new Set<string>();
  for (const [, v] of tree.entries()) leaves.add(leafKey(v[0], v[1], v[2]));
  const byLeaf = new Map<string, StoreRecord>();
  for (const r of records) {
    if (r.vault.toLowerCase() !== vault.toLowerCase()) continue;
    const k = leafKey(r.from, r.nonce, r.responseHash);
    if (leaves.has(k) && !byLeaf.has(k)) byLeaf.set(k, r);
  }
  const bySale = new Map<number, StoreRecord>();
  const missing: number[] = [];
  sales.forEach((s, i) => {
    const r = [...leaves].filter((l) => l.startsWith(key(s.buyer, s.nonce) + ":")).map((l) => byLeaf.get(l)).find(Boolean);
    if (r) bySale.set(i, r);
    else missing.push(i);
  });
  return { bySale, missing, orphans: [], tree, root: c.root };
}

export const proofFor = (idx: EpochIndex, r: StoreRecord): Hex[] => {
  if (!idx.tree) throw new Error("no tree");
  return idx.tree.getProof([r.from, r.nonce, r.responseHash]) as Hex[];
};

/**
 * The pinned excerpt a stored response cites: the pool item by questionId, its correct section for an honest
 * response or a false-claim cheat (class D: the right section, cited for a claim it contradicts), and its wrong
 * section for a misattribution cheat (cheatKind "misattribution", or absent on records from before class D),
 * checked against the citation inside the response bytes themselves (the bytes are the truth; a mismatch is an
 * error, never silently "fixed").
 */
export function excerptForRecord(pool: Map<string, PoolItem>, r: StoreRecord, responseJson: string): Excerpt {
  const item = pool.get(r.questionId);
  if (!item) throw new Error(`question ${r.questionId} is not in the pool`);
  const misattributed = r.mode === "cheat" && (r.cheatKind ?? "misattribution") === "misattribution";
  const src = misattributed ? item.wrong : item.correct;
  const doc = JSON.parse(responseJson) as ResponseDoc;
  if (doc.citation?.url !== src.url || doc.citation?.title !== src.title)
    throw new Error(`response ${r.responseHash} cites "${doc.citation?.title}", not the pool's ${r.mode}${r.cheatKind ? `/${r.cheatKind}` : ""} section for ${r.questionId}`);
  return excerptOf(src);
}

/** The Case file source of a stored response (bytes hash-checked against the record). */
export function caseFileSource(store: SellerStore, pool: Map<string, PoolItem>, r: StoreRecord, pinned: { cid: string; stub: boolean }): CaseFileSource {
  const bytes = store.responseBytes(r);
  const responseJson = new TextDecoder().decode(bytes);
  if (hashBytes(responseJson) !== r.responseHash) throw new Error(`response ${r.responseHash} is not UTF-8 canonical`);
  return { responseJson, cid: pinned.cid, stub: pinned.stub, excerpt: excerptForRecord(pool, r, responseJson), buyer: r.from, nonce: r.nonce };
}
