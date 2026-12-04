// Epoch lifecycle steps shared by the ops scripts (run-class.ts, watch.ts) and packages/keeper. Each helper
// reads chain state first and does nothing (or returns a "not yet" result) when its step is not due, so the
// callers stay idempotent. Every transaction goes through chain.ts `send` (simulated first, gas-logged).
import { type Account, type Address, type Hex, type TransactionReceipt } from "viem";
import { PRICE, type Network } from "./config.js";
import { DEFAULT_DEFENCE_CAP_WEI, disputeKitAbi, planAppealDefence, readAppealState } from "./appeal.js";

/** Audit round 2: cap on one appeal defence (BELLWETHER_APPEAL_DEFENCE_CAP_WEI; 0 disables the defence, alerts stay). */
const appealDefenceCapWei = () => (process.env.BELLWETHER_APPEAL_DEFENCE_CAP_WEI !== undefined ? BigInt(process.env.BELLWETHER_APPEAL_DEFENCE_CAP_WEI) : DEFAULT_DEFENCE_CAP_WEI);
import { asImpersonated, clients, coreAbi, installArbSysStub, revertReason, send, sendBatch, usdcAbi, vaultAbi, type Call } from "./chain.js";

export const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"] as const;
export const PERIODS = ["evidence", "commit", "vote", "appeal", "execution"] as const;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
export const ZERO_ROOT = `0x${"0".repeat(64)}` as Hex;

export type EpochView = {
  openedAt: bigint;
  closedAt: bigint;
  holdbackEnd: bigint;
  sampledAt: bigint;
  status: number;
  responseRoot: Hex;
  revenue: bigint;
  vrfRequestId: bigint;
  word: bigint;
  audited: boolean;
  claimant: Address;
  liable: number;
  decided: number;
  distributeCursor: number;
  paidOut: bigint;
  requestedAt: bigint;
  wordSet: boolean;
  released: boolean;
};
export type SlotView = { saleIndex: number; disclosed: boolean; filed: boolean; replacedByPlus1: number; disputeId: bigint; responseHash: Hex; responseCid: string };
export type SaleView = { buyer: Address; amount: bigint; nonce: Hex };
/** vault.disputes(id): (epoch, slot, known, ruled, ruling) */
export type VaultDispute = readonly [bigint, number, boolean, boolean, number];

/** Typed reads of one vault. */
export function vaultReader(net: Network, vault: Address) {
  const { pub } = clients(net);
  const V = { address: vault, abi: vaultAbi } as const;
  const read = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ ...V, functionName, args } as never) as Promise<T>;
  return {
    V,
    read,
    epoch: (e: bigint) => read<EpochView>("epochView", [e]),
    slots: (e: bigint) => read<readonly SlotView[]>("slotsOf", [e]),
    courts: (e: bigint) => read<readonly [number, number, number]>("courts", [e]),
    sales: (e: bigint) => read<readonly SaleView[]>("salesPage", [e, 0n, 10_000n]),
    salesCount: (e: bigint) => read<bigint>("salesCount", [e]),
    dispute: (id: bigint) => read<VaultDispute>("disputes", [id]),
    feePool: () => read<bigint>("feePool"),
    currentEpoch: () => read<bigint>("currentEpoch"),
  };
}

export const arbitrationCost = (net: Network) =>
  clients(net).pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "arbitrationCost", args: [net.arbitratorExtraData] });

// ---------------------------------------------------------------- sales (x402 exact -> settleX402)

/**
 * Settles sales the way an x402 facilitator does: each buyer signs the USDC TransferWithAuthorization that
 * @x402/evm `exact` signs (to = vault, value = PRICE), and the facilitator calls vault.settleX402. Pipelined.
 */
export async function settleSales(net: Network, vault: Address, facilitator: Account, sales: { buyer: Account & { address: Address }; nonce: Hex; label: string }[]) {
  if (sales.length === 0) return [];
  const { pub } = clients(net);
  const [name, version] = await Promise.all([
    pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "name" }),
    pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "version" }),
  ]);
  const block = await pub.getBlock();
  const validAfter = 0n;
  const validBefore = block.timestamp + 3600n; // x402 exact: maxTimeoutSeconds window
  const calls: Call[] = await Promise.all(
    sales.map(async ({ buyer, nonce }) => {
      const signature = await buyer.signTypedData!({
        domain: { name, version, chainId: net.chainId, verifyingContract: net.usdc },
        types: {
          TransferWithAuthorization: [
            { name: "from", type: "address" },
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "TransferWithAuthorization",
        message: { from: buyer.address, to: vault, value: PRICE, validAfter, validBefore, nonce },
      });
      return { address: vault, abi: vaultAbi, functionName: "settleX402", args: [buyer.address, PRICE, validAfter, validBefore, nonce, signature] };
    }),
  );
  return sendBatch(net, facilitator, calls, "settle", sales.map((s) => s.label));
}

// ---------------------------------------------------------------- randomness

/** When requestRandomness becomes allowed (w1 F1/F2): closedAt + COMMIT_GRACE, and holdbackEnd without a claim. */
export function randomnessNotBefore(ep: EpochView, commitGrace: bigint): bigint {
  let t = ep.closedAt + commitGrace;
  if (ep.claimant === ZERO_ADDRESS && ep.holdbackEnd > t) t = ep.holdbackEnd;
  return t;
}

export async function requestRandomness(net: Network, sender: Account, vault: Address, e: bigint, label: string) {
  await installArbSysStub(net);
  return send(net, sender, { address: vault, abi: vaultAbi, functionName: "requestRandomness", args: [e] }, "vrf-request", label);
}

/** Fork only: the impersonated VRF coordinator delivers `word` for `requestId`. */
export async function fulfilOnFork(net: Network, vault: Address, requestId: bigint, word: bigint) {
  return asImpersonated(net, net.vrfCoordinator, (acct) =>
    send(net, acct, { address: vault, abi: vaultAbi, functionName: "rawFulfillRandomWords", args: [requestId, [word]] }, "fork-only", "fork: rawFulfillRandomWords"),
  );
}

// ---------------------------------------------------------------- fee pool

/**
 * Makes the vault's ETH fee pool hold at least `need`, topping up the difference from `payer`. Refuses a
 * top-up above `cap` (wei) so a wrong cost read or a loop can never drain the deployer. Returns the top-up.
 */
export async function ensureFeePool(net: Network, payer: Account, vault: Address, need: bigint, cap: bigint, label: string): Promise<{ topUp: bigint; tx?: Hex }> {
  const pool = await vaultReader(net, vault).feePool();
  if (pool >= need) return { topUp: 0n };
  const topUp = need - pool;
  if (topUp > cap) throw new Error(`${label}: fee pool top-up ${topUp} wei exceeds the cap ${cap} wei`);
  const r = await send(net, payer, { address: vault, abi: vaultAbi, functionName: "fundFees", value: topUp }, "fees", label);
  return { topUp, tx: r.transactionHash };
}

// ---------------------------------------------------------------- court (Kleros side)

export type DisputeFollow = {
  id: bigint;
  period: number;
  coreRuled: boolean;
  currentRuling: bigint;
  vaultRuled: boolean;
  vaultRuling: number;
  /** Seconds left in the current period (0 in execution). */
  left: number;
  action?: { name: "executeRuling" | "passPeriod" | "simulated"; tx?: Hex; note?: string };
  /** Audit round 2 (appeal override): a defence funded this call, or an alert (override seen, defence impossible). */
  appeal?: { tx?: Hex; value?: bigint; note: string; contaminated?: boolean };
};

/**
 * Follows one dispute on KlerosCore: executeRuling in the execution period when unruled, passPeriod when the
 * period's time is up and the core accepts it (simulation succeeds). On a fork with `simulate`, the
 * impersonated KlerosCore calls vault.rule(id, simulate.ruling) instead.
 */
export async function followDispute(
  net: Network,
  sender: Account,
  vault: Address,
  id: bigint,
  simulate?: { ruling: bigint },
): Promise<DisputeFollow> {
  const { pub } = clients(net);
  const vr = vaultReader(net, vault);
  const [court, , period, coreRuled, lastChange] = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "disputes", args: [id] });
  const [cur] = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "currentRuling", args: [id] });
  const v = await vr.dispute(id);
  const times = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "getTimesPerPeriod", args: [court] });
  const now = (await pub.getBlock()).timestamp;
  const out: DisputeFollow = {
    id,
    period,
    coreRuled,
    currentRuling: cur,
    vaultRuled: v[3],
    vaultRuling: v[4],
    left: period < 4 ? Number(lastChange + times[period] - now) : 0,
  };
  if (out.vaultRuled) return out;
  if (simulate) {
    if (!net.isFork) throw new Error("simulated rulings are fork-only");
    const r = await asImpersonated(net, net.klerosCore, (core) =>
      send(net, core, { ...vr.V, functionName: "rule", args: [id, simulate.ruling] }, "fork-only", `fork: KlerosCore rule(${id}, ${simulate.ruling})`),
    );
    out.vaultRuled = true;
    out.vaultRuling = Number(simulate.ruling);
    out.action = { name: "simulated", tx: r.transactionHash };
    return out;
  }
  // Audit round 2: defend the jurors' ruling against a single-sided appeal (lib/appeal.ts). Never throws: a failed
  // read or send is reported in out.appeal and retried on the next call.
  try {
    const a = await readAppealState(pub, net.klerosCore, id);
    const plan = planAppealDefence(a, appealDefenceCapWei());
    if (plan.fund) {
      const r = await send(net, sender, { address: a.disputeKit, abi: disputeKitAbi, functionName: "fundAppeal", args: [id, plan.fund.choice], value: plan.fund.value }, "appeal-defence", `fundAppeal(${id}, ${plan.fund.choice}) defence`);
      out.appeal = { tx: r.transactionHash, value: plan.fund.value, note: `funded the jurors' ruling ${plan.fund.choice} (${plan.fund.value} wei): ${plan.fund.why}` };
    } else if (plan.alert) out.appeal = { note: plan.alert, contaminated: plan.contaminated };
  } catch (err) {
    out.appeal = { note: `appeal check failed (retried next tick): ${revertReason(err)}` };
  }
  const tryCall = async (functionName: "executeRuling" | "passPeriod") => {
    try {
      await pub.simulateContract({ address: net.klerosCore, abi: coreAbi, functionName, args: [id], account: sender });
    } catch (err) {
      out.action = { name: functionName, note: `not possible yet: ${revertReason(err)}` };
      return;
    }
    const r = await send(net, sender, { address: net.klerosCore, abi: coreAbi, functionName, args: [id] }, "watch", `${functionName}(${id})`);
    out.action = { name: functionName, tx: r.transactionHash };
  };
  if (period === 4 && !coreRuled) await tryCall("executeRuling");
  else if (period < 4 && out.left <= 0) await tryCall("passPeriod");
  return out;
}

// ---------------------------------------------------------------- vault side after filing

export type CourtProgress =
  | { kind: "waiting"; unruledPrimaries: number[] }
  | { kind: "replaced"; slot: number; spare: number; receipt: TransactionReceipt; topUp: bigint; topUpTx?: Hex }
  | { kind: "ready" };

/**
 * One step of the InCourt epoch: walks each primary slot to its active (replacement) slot; the first one
 * ruled 0 with a spare left gets replaceRefused (fee pool topped up by the missing cost, capped); when every
 * active slot is ruled and no replacement is possible, returns "ready" (finalize may be called).
 */
export async function progressCourt(net: Network, sender: Account, vault: Address, e: bigint, topUpCap: bigint, label: string): Promise<CourtProgress> {
  const vr = vaultReader(net, vault);
  const [primary, m, nextSpare] = await vr.courts(e);
  const slots = await vr.slots(e);
  const unruled: number[] = [];
  for (let p = 0; p < primary; p++) {
    let a = p;
    while (slots[a].replacedByPlus1 !== 0) a = slots[a].replacedByPlus1 - 1;
    const dv = await vr.dispute(slots[a].disputeId);
    if (!dv[3]) {
      unruled.push(p);
      continue;
    }
    if (dv[4] === 0 && nextSpare < m) {
      const cost = await arbitrationCost(net);
      const fee = await ensureFeePool(net, sender, vault, cost, topUpCap, `fundFees ${label} (spare)`);
      const receipt = await send(net, sender, { ...vr.V, functionName: "replaceRefused", args: [e, BigInt(p)] }, "replace", `replaceRefused ${label} slot ${p}`);
      return { kind: "replaced", slot: p, spare: nextSpare, receipt, topUp: fee.topUp, topUpTx: fee.tx };
    }
  }
  return unruled.length ? { kind: "waiting", unruledPrimaries: unruled } : { kind: "ready" };
}

export async function finalizeEpoch(net: Network, sender: Account, vault: Address, e: bigint, label: string) {
  return send(net, sender, { address: vault, abi: vaultAbi, functionName: "finalize", args: [e] }, "payout", `finalize ${label}`);
}

/** distribute(e, batch) until the epoch is Settled. Returns the receipts (one per batch). */
export async function distributeAll(net: Network, sender: Account, vault: Address, e: bigint, label: string, batch = 50n) {
  const vr = vaultReader(net, vault);
  const out: TransactionReceipt[] = [];
  while ((await vr.epoch(e)).status === 4) out.push(await send(net, sender, { ...vr.V, functionName: "distribute", args: [e, batch] }, "payout", `distribute ${label}`));
  return out;
}

export async function releaseEpoch(net: Network, sender: Account, vault: Address, e: bigint, label: string) {
  return send(net, sender, { address: vault, abi: vaultAbi, functionName: "release", args: [e] }, "payout", `release ${label}`);
}
