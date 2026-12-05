// Review round 7: the fast-forward juror reads only the disputes the ffwd vault filed (its DisputeFiled logs),
// never MockArbitrator's whole list, which anyone can pad with 1 gwei disputes to stall the live demo.
import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { vaultDisputeIds, type DisputeLogReader } from "../lib/juror.js";

const VAULT = "0xe7E47d5B726e790918D22D41C877D7E31cAc810d" as Address;

function fakeReader(latest: bigint, logsAt: Record<string, bigint[]>) {
  const calls: { fromBlock: bigint; toBlock: bigint; address: Address }[] = [];
  const reader: DisputeLogReader = {
    getBlockNumber: async () => latest,
    getLogs: async ({ address, fromBlock, toBlock }) => {
      calls.push({ fromBlock, toBlock, address });
      const out: { args: { disputeId?: bigint } }[] = [];
      for (const [blk, ids] of Object.entries(logsAt)) {
        const b = BigInt(blk);
        if (b >= fromBlock && b <= toBlock) for (const id of ids) out.push({ args: { disputeId: id } });
      }
      return out;
    },
  };
  return { reader, calls };
}

describe("vaultDisputeIds (ffwd juror)", () => {
  it("returns only the vault's own filed ids, sorted and without repeats", async () => {
    const { reader, calls } = fakeReader(1_200_000n, { "10": [2n, 0n], "700000": [5n], "1100000": [5n, 1n] });
    expect(await vaultDisputeIds(reader, VAULT, 0n)).toEqual([0n, 1n, 2n, 5n]);
    expect(calls.every((c) => c.address === VAULT)).toBe(true);
  });

  it("walks the blocks in 500k chunks from the deploy block to the latest, with no gap or overlap", async () => {
    const { reader, calls } = fakeReader(1_100_000n, {});
    await vaultDisputeIds(reader, VAULT, 100n);
    expect(calls.map((c) => [c.fromBlock, c.toBlock])).toEqual([
      [100n, 500_099n],
      [500_100n, 1_000_099n],
      [1_000_100n, 1_100_000n],
    ]);
  });

  it("makes a number of reads set by the block range, not by how many disputes MockArbitrator holds", async () => {
    // 10,000 junk disputes on the arbitrator are invisible here: only the vault's logs are read.
    const { reader, calls } = fakeReader(400_000n, { "5": [3n] });
    expect(await vaultDisputeIds(reader, VAULT, 0n)).toEqual([3n]);
    expect(calls.length).toBe(1);
  });
});
