import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { pickCaseFileLog } from "../../ops/lib/flow.js";

const ME = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as Address;
const OTHER = "0x1111111111111111111111111111111111111111" as Address;
const tx = (i: number) => `0x${i.toString(16).padStart(64, "0")}` as Hex;

describe("W2-R6: an existing Case file is found before a second one is sent", () => {
  it("returns the deployer's first Case file and ignores other parties, other names and junk", () => {
    const logs = [
      { transactionHash: tx(1), args: { _party: OTHER, _evidence: JSON.stringify({ name: "Case file: sale 1 of 5" }) } },
      { transactionHash: tx(2), args: { _party: ME, _evidence: "not json" } },
      { transactionHash: tx(3), args: { _party: ME, _evidence: JSON.stringify({ name: "Buyer note" }) } },
      { transactionHash: tx(4), args: { _party: ME.toLowerCase() as Address, _evidence: JSON.stringify({ name: "Case file: sale 3 of 17" }) } },
      { transactionHash: tx(5), args: { _party: ME, _evidence: JSON.stringify({ name: "Case file: sale 3 of 17" }) } },
    ];
    expect(pickCaseFileLog(logs, ME)).toBe(tx(4));
    expect(pickCaseFileLog(logs.slice(0, 3), ME)).toBeNull();
  });
});
