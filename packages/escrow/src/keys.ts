// Keys of the escrow rail: HD indices 9100-9219 of BUYER_MNEMONIC (reserved, spec §5.6), loaded by
// packages/ops/lib/keys.ts from the secrets directory, never printed. A fork rehearsal uses the public anvil test
// mnemonic at the same indices by default, so a fork run needs no secrets at all (ESCROW_FORK_REAL_KEYS=1 opts into
// the real keys on a fork, e.g. to rehearse with the live addresses).
import { mnemonicToAccount } from "viem/accounts";
import type { Account, Address } from "viem";
import { KEY_INDEX, type EscrowNet } from "./config.js";

/** The well-known anvil/hardhat development mnemonic (public; fork only). */
export const TEST_MNEMONIC = "test test test test test test test test test test test junk";

export type EscrowAccount = Account & { address: Address };

export async function escrowAccount(net: EscrowNet, index: number): Promise<EscrowAccount> {
  if (index < KEY_INDEX.keeper || index > KEY_INDEX.buyerMax) throw new Error(`HD index ${index} is outside the escrow range ${KEY_INDEX.keeper}..${KEY_INDEX.buyerMax}`);
  if (net.isFork && process.env.ESCROW_FORK_REAL_KEYS !== "1") return mnemonicToAccount(TEST_MNEMONIC, { addressIndex: index });
  const { buyerAccount } = await import("../../ops/lib/keys.js");
  return buyerAccount(index);
}

export type EscrowKeys = { keeper: EscrowAccount; seller: EscrowAccount; signer: EscrowAccount; relayer: EscrowAccount; buyers: EscrowAccount[] };

export async function escrowKeys(net: EscrowNet, buyers = 0): Promise<EscrowKeys> {
  if (buyers > KEY_INDEX.buyerMax - KEY_INDEX.buyer0 + 1) throw new Error(`at most ${KEY_INDEX.buyerMax - KEY_INDEX.buyer0 + 1} escrow buyers`);
  const [keeper, seller, signer, relayer] = await Promise.all([KEY_INDEX.keeper, KEY_INDEX.seller, KEY_INDEX.signer, KEY_INDEX.relayer].map((i) => escrowAccount(net, i)));
  const bs = await Promise.all(Array.from({ length: buyers }, (_, i) => escrowAccount(net, KEY_INDEX.buyer0 + i)));
  return { keeper, seller, signer, relayer, buyers: bs };
}
