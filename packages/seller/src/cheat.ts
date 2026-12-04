// The disclosed demo cheat (CHEAT_RATE, default 0.4): the response cites the WRONG real section from the pool
// (misattribution). The mode is HMAC-SHA256(salt, from || nonce) against the rate, where the salt is a secret only
// the seller holds (derived at startup from a signature by the vault's signer key, never stored in the repo). The
// buyer picks the EIP-3009 nonce, so without the salt any buyer could grind nonces offline and choose honest or
// cheat before paying (F4). The mode of every served sale is recorded in the seller store; GET /health publishes
// keccak256(salt) so the salt can be revealed after the demo and every recorded mode re-checked.
//
// Cheat kinds (class D, CHEAT_MODE=mix): a cheat is either the misattribution above (a true claim citing the wrong
// section) or a false claim (packages/showcase/data/false-claims.json: a hand-written answer citing the RIGHT
// section that the section's text contradicts). The kind is drawn like the mode, from a second HMAC under the same
// secret salt with its own domain tag, so a buyer cannot predict it either, and it is recorded in the seller store
// (private, like the mode). CHEAT_MODE unset or "misattribution" keeps every cheat a misattribution (the default).
import { createHmac } from "node:crypto";
import { concat, getAddress, hexToBytes, isHex, keccak256, type Address, type Hex } from "viem";

export const DEFAULT_CHEAT_RATE = 0.4;
export type Mode = "honest" | "cheat";
export type CheatKind = "misattribution" | "falseClaim";
/** How cheats are made: all misattributions (default), or a mix with a falseShare of false claims. */
export type CheatMix = { mode: "misattribution" | "mix"; falseShare: number };
export const DEFAULT_FALSE_SHARE = 0.5;
export const DEFAULT_CHEAT_MIX: CheatMix = { mode: "misattribution", falseShare: DEFAULT_FALSE_SHARE };
export const isCheatKind = (k: unknown): k is CheatKind => k === "misattribution" || k === "falseClaim";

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

const KIND_TAG = new TextEncoder().encode("bellwether:cheat-kind:v1");

/** Uniform in [0, 1), independent of cheatScore: top 32 bits of HMAC-SHA256(salt, "bellwether:cheat-kind:v1" || from || nonce). */
export function cheatKindScore(from: Address, nonce: Hex, salt: Hex): number {
  if (!isHex(salt) || salt.length !== 66) throw new Error("cheat salt must be 32 bytes");
  const mac = createHmac("sha256", hexToBytes(salt)).update(KIND_TAG).update(hexToBytes(concat([getAddress(from), nonce]))).digest();
  return mac.readUInt32BE(0) / 2 ** 32;
}

/** The kind of a cheat sale. Only meaningful when modeFor(...) is "cheat". */
export function cheatKindFor(from: Address, nonce: Hex, mix: CheatMix, salt: Hex): CheatKind {
  if (mix.mode === "misattribution") return "misattribution";
  if (!(mix.falseShare >= 0 && mix.falseShare <= 1)) throw new Error(`CHEAT_FALSE_SHARE ${mix.falseShare} must be in [0, 1]`);
  return cheatKindScore(from, nonce, salt) < mix.falseShare ? "falseClaim" : "misattribution";
}

/** CHEAT_MODE = misattribution (default) | mix; CHEAT_FALSE_SHARE (default 0.5) = share of cheats that are false claims in mix. */
export function cheatMixFromEnv(env = process.env): CheatMix {
  const m = env.CHEAT_MODE ?? "";
  if (m !== "" && m !== "misattribution" && m !== "mix") throw new Error(`CHEAT_MODE=${m} must be misattribution or mix`);
  const raw = env.CHEAT_FALSE_SHARE;
  const share = raw === undefined || raw === "" ? DEFAULT_FALSE_SHARE : Number(raw);
  if (!(share >= 0 && share <= 1)) throw new Error(`CHEAT_FALSE_SHARE=${raw} must be a number in [0, 1]`);
  return { mode: m === "mix" ? "mix" : "misattribution", falseShare: share };
}
