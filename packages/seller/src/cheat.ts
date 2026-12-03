// The disclosed demo cheat (CHEAT_RATE, default 0.4): the response cites the WRONG real section from the pool
// (misattribution). The mode is HMAC-SHA256(salt, from || nonce) against the rate, where the salt is a secret only
// the seller holds (derived at startup from a signature by the vault's signer key, never stored in the repo). The
// buyer picks the EIP-3009 nonce, so without the salt any buyer could grind nonces offline and choose honest or
// cheat before paying (F4). The mode of every served sale is recorded in the seller store; GET /health publishes
// keccak256(salt) so the salt can be revealed after the demo and every recorded mode re-checked.
import { createHmac } from "node:crypto";
import { concat, getAddress, hexToBytes, isHex, keccak256, type Address, type Hex } from "viem";

export const DEFAULT_CHEAT_RATE = 0.4;
export type Mode = "honest" | "cheat";

/** The message the signer key signs (EIP-191) to derive the salt; per vault so salts never repeat across vaults. */
export const cheatSaltMessage = (vault: Address) => `bellwether:cheat-salt:v1:${getAddress(vault)}`;

/** salt = keccak256(signature of cheatSaltMessage(vault)). Deterministic (RFC 6979), secret while the key is. */
export async function deriveCheatSalt(signMessage: (a: { message: string }) => Promise<Hex>, vault: Address): Promise<Hex> {
  return keccak256(await signMessage({ message: cheatSaltMessage(vault) }));
}

/** Public commitment to the salt (published at GET /health). */
export const cheatSaltCommitment = (salt: Hex): Hex => keccak256(salt);

/** Uniform in [0, 1): the top 32 bits of HMAC-SHA256(salt, from || nonce) / 2^32. */
export function cheatScore(from: Address, nonce: Hex, salt: Hex): number {
  if (!isHex(salt) || salt.length !== 66) throw new Error("cheat salt must be 32 bytes");
  const mac = createHmac("sha256", hexToBytes(salt)).update(hexToBytes(concat([getAddress(from), nonce]))).digest();
  return mac.readUInt32BE(0) / 2 ** 32;
}

export function modeFor(from: Address, nonce: Hex, rate: number, salt: Hex): Mode {
  if (!(rate >= 0 && rate <= 1)) throw new Error(`CHEAT_RATE ${rate} must be in [0, 1]`);
  return cheatScore(from, nonce, salt) < rate ? "cheat" : "honest";
}

export function cheatRateFromEnv(env = process.env): number {
  const raw = env.CHEAT_RATE;
  if (raw === undefined || raw === "") return DEFAULT_CHEAT_RATE;
  const r = Number(raw);
  if (!(r >= 0 && r <= 1)) throw new Error(`CHEAT_RATE=${raw} must be a number in [0, 1]`);
  return r;
}
