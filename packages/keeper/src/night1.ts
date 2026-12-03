// The night-1 epochs (filed by packages/ops on 3 Dec, Kleros disputes 226-234), pinned in code (W2-R5). The keeper
// only follows these: rulings, spares, finalize, distribute, release; never commit, disclose or file. A missing or
// overwritten ops state file (or BELLWETHER_STATE_DIR pointing elsewhere) can no longer turn one into a keeper epoch.
import type { Address } from "viem";
import type { ClassName, NetworkName } from "../../ops/lib/config.js";
import type { ClassState } from "../../ops/lib/flow.js";

export type Night1Pin = { vault: Address; epoch: string; disputes: string[] };

export const NIGHT1: Partial<Record<NetworkName, Partial<Record<ClassName, Night1Pin>>>> = {
  arbitrumSepolia: {
    smoke: { vault: "0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9", epoch: "0", disputes: ["226"] },
    A: { vault: "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179", epoch: "0", disputes: ["227", "228", "229", "230", "231"] },
    B: { vault: "0x505Dd72a254C5bD2d3375c558284b77B609b4734", epoch: "0", disputes: ["232", "233", "234"] },
  },
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Is (vault, epoch) a night-1 epoch? True if the pinned constant OR the ops state file says so, never only because
 * the file is missing. `stateOk` is false when the constant names the epoch but the file does not (follow-only then
 * needs the ops file, so the keeper must refuse to act on that epoch rather than treat it as its own).
 */
export function night1Of(deployments: NetworkName, cls: ClassName, vault: Address, epoch: bigint, file: ClassState | null): { night1: boolean; stateOk: boolean } {
  const pin = NIGHT1[deployments]?.[cls];
  const byPin = !!pin && same(pin.vault, vault) && pin.epoch === epoch.toString();
  const byFile = !!file && same(file.vault, vault) && file.epoch === epoch.toString();
  return { night1: byPin || byFile, stateOk: !byPin || byFile };
}

/**
 * Refuses a real-network keeper run whose night-1 state could be wrong: BELLWETHER_STATE_DIR set (the ops state is
 * elsewhere), or a pinned night-1 epoch whose ops state file is missing or names another vault/epoch/dispute set.
 */
export function assertLiveNight1(deployments: NetworkName, env: NodeJS.ProcessEnv, readState: (cls: ClassName) => ClassState | null) {
  if (env.BELLWETHER_STATE_DIR) throw new Error("BELLWETHER_STATE_DIR is set: a real-network keeper must read the ops night-1 state in packages/ops/state");
  for (const [cls, pin] of Object.entries(NIGHT1[deployments] ?? {}) as [ClassName, Night1Pin][]) {
    const s = readState(cls);
    if (!s) throw new Error(`night-1 state for ${cls} is missing (packages/ops/state/${deployments}-${cls}.json)`);
    if (!same(s.vault, pin.vault) || s.epoch !== pin.epoch) throw new Error(`night-1 state for ${cls} names ${s.vault} epoch ${s.epoch}, pinned ${pin.vault} epoch ${pin.epoch}`);
    const ids = s.filed.map((f) => f.disputeId);
    for (const d of pin.disputes) if (!ids.includes(d)) throw new Error(`night-1 state for ${cls} lacks dispute ${d}`);
  }
}

/** F2: a real-network keeper must name the vaults it may spend on (--class), e.g. only the one being demoed. */
export function assertLiveScope(isFork: boolean, only: ClassName[] | undefined) {
  if (!isFork && (!only || only.length === 0)) throw new Error("a real-network keeper needs an explicit --class allowlist (e.g. --class A)");
}

/** F2: what one more fee-pool top-up may take: the least of the per-epoch and the global budget left. */
export function spendLeft(perEpochCap: bigint, epochSpent: bigint, globalCap: bigint, globalSpent: bigint): bigint {
  const a = perEpochCap - epochSpent;
  const b = globalCap - globalSpent;
  const m = a < b ? a : b;
  return m < 0n ? 0n : m;
}
