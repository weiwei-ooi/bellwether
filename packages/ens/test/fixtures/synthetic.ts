// Synthetic ruled-epoch fixtures, built on top of the real live-A read (same vault, same dispute ids
// 227-231) so the shapes match what readVault returns. The live vaults are still InCourt, so every
// "ruled" number below is made up; the expected values are worked out by hand in record.test.ts.
import type { Address, Hex } from "viem";
import liveA from "./live-A.json" with { type: "json" };
import type { VaultSnapshot } from "../../src/record.js";

const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const PRICE = 20_000n;

/** Vault A, epoch 0 ruled 2 liable of 5 decided: rulings 227:1, 228:2, 229:0 (refused, replaced by spare
 *  dispute 235:1), 230:2, 231:2. Fully distributed: 150 × 0.02 × 2/5 = 1.20 USDC. Epoch 1 settled without
 *  court (40 sales). Epoch 2 is in court with case 240 filed (latest case, not counted). */
export function syntheticA(): VaultSnapshot {
  const base = liveA as unknown as VaultSnapshot;
  const b = 334_800_000;
  const rulings: Record<string, number> = { "227": 1, "228": 2, "229": 0, "230": 2, "231": 2 };
  const disputes: VaultSnapshot["disputes"] = base.disputes.map((d) => ({ ...d, ruled: true, ruling: rulings[d.disputeId] }));
  disputes.push({ disputeId: "235", epoch: 0, slot: 5, ruled: true, ruling: 1, tx: tx(1), block: String(b + 10), logIndex: 0 });
  disputes.push({ disputeId: "240", epoch: 2, slot: 0, ruled: false, ruling: 0, tx: tx(2), block: String(b + 500), logIndex: 3 });
  const refund = (PRICE * 2n) / 5n;
  const refunds: VaultSnapshot["refunds"] = Array.from({ length: 150 }, (_, i) => ({
    epoch: 0,
    index: i,
    buyer: `0x${(i + 1).toString(16).padStart(40, "0")}` as Address,
    amount: refund.toString(),
    pushed: i !== 7, // one blacklisted buyer credited to owed: still a refund
    tx: i < 100 ? tx(10) : tx(11),
    block: String(i < 100 ? b + 100 : b + 101),
    logIndex: i,
  }));
  return {
    ...base,
    readAtBlock: String(b + 600),
    epochs: [
      { id: 0, status: 5, liable: 2, decided: 5, sales: 150, revenue: "3000000", paidOut: (refund * 150n).toString() },
      { id: 1, status: 5, liable: 0, decided: 0, sales: 40, revenue: "800000", paidOut: "0" },
      { id: 2, status: 3, liable: 0, decided: 0, sales: 60, revenue: "1200000", paidOut: "0" },
      { id: 3, status: 1, liable: 0, decided: 0, sales: 0, revenue: "0", paidOut: "0" },
    ],
    disputes,
    refunds,
    outcomes: [
      { event: "Finalized", epoch: 0, tx: tx(9), block: String(b + 50), logIndex: 1 },
      { event: "Distributed", epoch: 0, tx: tx(11), block: String(b + 101), logIndex: 150 },
    ],
  };
}

/** A redeployed vault for the same seller: epoch 0 ruled 0 of 3 (distributed, zero refunds), epoch 1 expired
 *  (fail-safe liable = decided = 1, Ruled, not yet distributed: its Expired/Finalized tx is the latest). */
export function syntheticA2(): VaultSnapshot {
  const b = 334_900_000;
  const vault = "0x00000000000000000000000000000000000000a2" as Address;
  return {
    chainId: 421614,
    vault,
    readAtBlock: String(b + 900),
    deployTx: tx(100),
    epochs: [
      { id: 0, status: 5, liable: 0, decided: 3, sales: 30, revenue: "600000", paidOut: "0" },
      { id: 1, status: 4, liable: 1, decided: 1, sales: 12, revenue: "240000", paidOut: "0" },
      { id: 2, status: 1, liable: 0, decided: 0, sales: 2, revenue: "40000", paidOut: "0" },
    ],
    disputes: [
      { disputeId: "300", epoch: 0, slot: 0, ruled: true, ruling: 2, tx: tx(101), block: String(b + 1), logIndex: 0 },
      { disputeId: "301", epoch: 0, slot: 1, ruled: true, ruling: 2, tx: tx(101), block: String(b + 1), logIndex: 1 },
      { disputeId: "302", epoch: 0, slot: 2, ruled: true, ruling: 2, tx: tx(101), block: String(b + 1), logIndex: 2 },
      // Filed for epoch 1 and never ruled before the court timeout: epoch expired.
      { disputeId: "310", epoch: 1, slot: 0, ruled: false, ruling: 0, tx: tx(102), block: String(b + 200), logIndex: 0 },
    ],
    refunds: Array.from({ length: 30 }, (_, i) => ({
      epoch: 0,
      index: i,
      buyer: `0x${(i + 1).toString(16).padStart(40, "0")}` as Address,
      amount: "0",
      pushed: false,
      tx: tx(104),
      block: String(b + 60),
      logIndex: i,
    })),
    outcomes: [
      { event: "Finalized", epoch: 0, tx: tx(103), block: String(b + 50), logIndex: 0 },
      { event: "Distributed", epoch: 0, tx: tx(104), block: String(b + 60), logIndex: 30 },
      { event: "Expired", epoch: 1, tx: tx(105), block: String(b + 800), logIndex: 0 },
      { event: "Finalized", epoch: 1, tx: tx(105), block: String(b + 800), logIndex: 1 },
    ],
  };
}
