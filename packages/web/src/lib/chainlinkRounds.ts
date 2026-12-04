// Chainlink ETH/USD "as of" a past time, from CURRENT state only: latestRoundData plus getRoundData on older rounds.
// No historical-block eth_call (the primary Arbitrum Sepolia RPC keeps no archive state). Shared by the build
// (scripts/sync-data.ts bakes the price of every known conversion) and the browser (conversions newer than the
// build). Pure apart from the `getRound` reader it is given (tested in test/chainlink.test.ts).

export type Round = { roundId: bigint; answer: bigint; updatedAt: number };

const PHASE_SHIFT = 64n;
const AGG_MASK = (1n << PHASE_SHIFT) - 1n;

/** The round a `latestRoundData()` call would have returned at a block with timestamp `t`: the round with the
 *  latest updatedAt that is <= t. Walks back from `latest` with doubling steps, then bisects (about 2*log2(distance)
 *  getRoundData reads). Stays inside the latest round's phase (proxy round ids are phaseId << 64 | aggregator round).
 *  Null if `t` is before the phase's first round, or a round in between cannot be read.
 *  Rounds written in the same second as `t` but after the conversion's block count as "at or before" it; on Arbitrum
 *  several blocks share a timestamp, so that is the one way this can differ from a read at the block itself. */
export async function roundAtOrBefore(latest: Round, t: number, getRound: (roundId: bigint) => Promise<Round | null>): Promise<Round | null> {
  if (!(latest.updatedAt > 0)) return null;
  if (latest.updatedAt <= t) return latest;
  const phase = latest.roundId >> PHASE_SHIFT;
  const id = (agg: bigint) => (phase << PHASE_SHIFT) | agg;
  const read = async (agg: bigint) => {
    const r = await getRound(id(agg));
    return r && r.updatedAt > 0 ? r : null;
  };
  // Invariant: rounds[hi] is newer than t; rounds[lo] (once found) is at or before t.
  let hi = latest.roundId & AGG_MASK;
  let lo = 0n;
  let loRound: Round | null = null;
  for (let step = 1n; ; step *= 2n) {
    if (hi <= 1n) return null;
    const probe = hi - step < 1n ? 1n : hi - step;
    const r = await read(probe);
    if (!r) return null;
    if (r.updatedAt <= t) {
      lo = probe;
      loRound = r;
      break;
    }
    hi = probe;
    if (probe === 1n) return null;
  }
  while (hi - lo > 1n) {
    const mid = lo + (hi - lo) / 2n;
    const r = await read(mid);
    if (!r) return null;
    if (r.updatedAt <= t) {
      lo = mid;
      loRound = r;
    } else hi = mid;
  }
  return loRound;
}

/** 8-decimal Chainlink answer as a number (159681395914n -> 1596.81395914). */
export const answerToUsd = (answer: bigint) => Number(answer) / 1e8;

/** A conversion's Chainlink price, baked at build time (src/generated/site.json uniswap.prices, keyed by tx hash). */
export type BakedPrice = {
  /** ETH/USD, 8 decimals as a number (e.g. 1596.81395914). */
  chainlink: number;
  /** The conversion block's timestamp (unix s), when read. */
  time: number | null;
  /** "state": the price the relayer recorded at the conversion's block (packages/uniswap/state); "round": the
   *  Chainlink round in force at that block's time (roundAtOrBefore). */
  source: "state" | "round";
  roundId: string | null;
};
