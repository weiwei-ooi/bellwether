// Audit round 2 (docs/security/final-audit.md, R2-14): Kleros v2 appeal override. In DisputeKitClassic, if exactly one
// choice is fully funded when the appeal period ends, KlerosCore.currentRuling returns that choice with
// overridden = true and no new round is created; the funder then withdraws its whole contribution. No Bellwether
// component funded appeals, so any party (a buyer who wants a refund, the seller who wants capture, anyone) could
// pick the ruling of every case for the price of gas.
//
// Defence: while a Bellwether dispute is in its appeal period, if a choice other than the jurors' current ruling
// is fully funded and the current ruling is not, fund the current ruling's side (appealCost x (1 + winner
// multiplier)). Both sides funded forces a real new round instead of a free override; if the next round confirms
// the jurors, the defender gets its contribution back plus a share of the other side's. After the period, a ruling
// with overridden = true is reported as contamination (the epoch's r-hat must not be published).
import type { Address, PublicClient } from "viem";

export const coreAppealAbi = [
  { type: "function", name: "disputes", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ name: "courtID", type: "uint96" }, { name: "arbitrated", type: "address" }, { name: "period", type: "uint8" }, { name: "ruled", type: "bool" }, { name: "lastPeriodChange", type: "uint256" }] },
  { type: "function", name: "currentRuling", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ name: "ruling", type: "uint256" }, { name: "tied", type: "bool" }, { name: "overridden", type: "bool" }] },
  { type: "function", name: "appealPeriod", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ name: "start", type: "uint256" }, { name: "end", type: "uint256" }] },
  { type: "function", name: "appealCost", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getNumberOfRounds", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "disputeKits", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }] },
] as const;

export const disputeKitAbi = [
  { type: "function", name: "getFundedChoices", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256[]" }] },
  { type: "function", name: "WINNER_STAKE_MULTIPLIER", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "fundAppeal", stateMutability: "payable", inputs: [{ name: "_coreDisputeID", type: "uint256" }, { name: "_choice", type: "uint256" }], outputs: [] },
  {
    type: "function",
    name: "withdrawFeesAndRewards",
    stateMutability: "nonpayable",
    inputs: [{ name: "_coreDisputeID", type: "uint256" }, { name: "_beneficiary", type: "address" }, { name: "_coreRoundID", type: "uint256" }, { name: "_choice", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

/** The dispute kit Bellwether's extraData selects (abi.encode(court 8, 3 jurors, dispute kit 1)). */
export const DISPUTE_KIT_ID = 1n;
/** Kleros periods. */
export const PERIOD = { evidence: 0, commit: 1, vote: 2, appeal: 3, execution: 4 } as const;
/** Default cap on one defence (wei): 2 x the court-8 appeal cost seen on 4 Dec (0.00189 ETH) plus margin. */
export const DEFAULT_DEFENCE_CAP_WEI = 5_000_000_000_000_000n;

export type AppealState = {
  disputeId: bigint;
  period: number;
  coreRuled: boolean;
  ruling: bigint;
  tied: boolean;
  overridden: boolean;
  funded: readonly bigint[];
  appealCost: bigint;
  winnerMultiplier: bigint;
  appealEnd: bigint;
  rounds: bigint;
  now: bigint;
};

export type AppealPlan = { fund?: { choice: bigint; value: bigint; why: string }; alert?: string; contaminated?: boolean };

/** What to do for one dispute now (pure). */
export function planAppealDefence(s: AppealState, capWei = DEFAULT_DEFENCE_CAP_WEI): AppealPlan {
  if (s.period === PERIOD.execution && s.overridden)
    return {
      contaminated: true,
      alert: `dispute ${s.disputeId}: the ruling ${s.ruling} is an appeal OVERRIDE (only one side funded the appeal; the jurors' vote was replaced). Treat its epoch as contaminated: do not publish r-hat or sync ENS without the owner's approval`,
    };
  if (s.period !== PERIOD.appeal) return {};
  const others = s.funded.filter((c) => c !== s.ruling);
  if (!others.length || s.funded.includes(s.ruling)) return {};
  if (s.tied || s.ruling === 0n)
    return { alert: `dispute ${s.disputeId}: choice ${others.join(",")} is funded for appeal on a tied/refused ruling; not defended automatically (operator decides)` };
  if (s.now >= s.appealEnd) return { alert: `dispute ${s.disputeId}: choice ${others.join(",")} funded and the appeal period is over: the ruling will be overridden` };
  const value = s.appealCost + (s.appealCost * s.winnerMultiplier) / 10_000n;
  if (value > capWei) return { alert: `dispute ${s.disputeId}: choice ${others.join(",")} funded; defending ruling ${s.ruling} needs ${value} wei, over the cap ${capWei}` };
  return { fund: { choice: s.ruling, value, why: `choice ${others.join(",")} is fully funded and the jurors' ruling ${s.ruling} is not: without a defence the ruling would be overridden for free` } };
}

/** Reads the appeal state of one dispute. */
export async function readAppealState(pub: PublicClient, core: Address, disputeId: bigint): Promise<AppealState & { disputeKit: Address }> {
  const r = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: core, abi: coreAppealAbi, functionName, args } as never) as Promise<T>;
  const [d, cur, rounds, dk, block] = await Promise.all([
    r<readonly [bigint, Address, number, boolean, bigint]>("disputes", [disputeId]),
    r<readonly [bigint, boolean, boolean]>("currentRuling", [disputeId]),
    r<bigint>("getNumberOfRounds", [disputeId]),
    r<Address>("disputeKits", [DISPUTE_KIT_ID]),
    pub.getBlock(),
  ]);
  const period = Number(d[2]);
  let funded: readonly bigint[] = [];
  let appealCost = 0n;
  let appealEnd = 0n;
  let winnerMultiplier = 10_000n;
  if (period === PERIOD.appeal) {
    const k = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: dk, abi: disputeKitAbi, functionName, args } as never) as Promise<T>;
    const [f, cost, per, wm] = await Promise.all([k<readonly bigint[]>("getFundedChoices", [disputeId]), r<bigint>("appealCost", [disputeId]), r<readonly [bigint, bigint]>("appealPeriod", [disputeId]), k<bigint>("WINNER_STAKE_MULTIPLIER").catch(() => 10_000n)]);
    funded = f;
    appealCost = cost;
    appealEnd = per[1];
    winnerMultiplier = wm;
  }
  return { disputeId, period, coreRuled: d[3], ruling: cur[0], tied: cur[1], overridden: cur[2], funded, appealCost, winnerMultiplier, appealEnd, rounds, now: block.timestamp, disputeKit: dk };
}
