// The six fast-forward sales and the per-epoch context the packages/ops/lib/flow.ts helpers expect
// (buyers, EIP-3009 nonces, response Merkle tree, receipts, proofs).
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { SHOWCASE_DIR, type Network } from "../../ops/lib/config.js";
import type { Ctx, ShowcaseSale } from "../../ops/lib/flow.js";
import { account, buyerAccount } from "../../ops/lib/keys.js";
import { FFWD_CFG, FFWD_DIR } from "./net.js";

export type FfwdSale = {
  index: number;
  fromShowcaseA: number;
  cheat: boolean;
  questionId: string;
  responseHash: Hex;
  /** relative to packages/ffwd */
  responseFile: string;
  /** relative to packages/showcase */
  showcaseExcerptFile: string;
};

export function ffwdSales(): FfwdSale[] {
  return (JSON.parse(readFileSync(join(FFWD_DIR, "data", "ffwd-sales.json"), "utf8")) as { sales: FfwdSale[] }).sales;
}

/** As ops ShowcaseSale (file paths relative to packages/showcase), so responseBytes/excerptOf/caseFileEvidence work. */
export function asShowcaseSales(sales: FfwdSale[]): ShowcaseSale[] {
  return sales.map((s) => ({
    index: s.index,
    cheat: s.cheat,
    questionId: s.questionId,
    responseHash: s.responseHash,
    responseFile: relative(SHOWCASE_DIR, join(FFWD_DIR, s.responseFile)),
    excerptFile: s.showcaseExcerptFile,
  }));
}

/** EIP-3009 nonce per (vault, epoch, sale): every demo epoch reuses the six buyers, so the epoch is in the nonce. */
export const ffwdNonce = (vault: Address, epoch: bigint, i: number): Hex => keccak256(toHex(`bellwether:ffwd:${vault.toLowerCase()}:${epoch}:${i}`));

export const ffwdBuyer = (i: number) => buyerAccount(FFWD_CFG.buyerBase + i);

export function ffwdContext(net: Network, vault: Address, epoch: bigint): Ctx {
  const sales = asShowcaseSales(ffwdSales());
  const buyers = sales.map((_, i) => ffwdBuyer(i).address);
  const nonces = sales.map((_, i) => ffwdNonce(vault, epoch, i));
  const tree = StandardMerkleTree.of(
    sales.map((s, i) => [buyers[i], nonces[i], s.responseHash] as [string, string, string]),
    ["address", "bytes32", "bytes32"],
  );
  const byBuyer = new Map(buyers.map((b, i) => [b.toLowerCase(), i]));
  return { net, cfg: FFWD_CFG, vault, seller: account(FFWD_CFG.sellerKey), sales, buyers, nonces, tree, byBuyer };
}
