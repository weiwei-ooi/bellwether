// The claim guard: openClaim is sent only when every precondition holds, read live from the chain:
// epoch Closed, now < holdbackEnd (with a safety margin), no claim yet, no VRF word (and no request), the
// watchdog is a buyer of that epoch, and the bond is exactly min(k, n) x arbitrator.arbitrationCost(extraData)
// read at call time, never above the operator's cap. The model never sees keys and cannot choose the bond.
import { parseAbi, type Account, type Address, type Hex } from "viem";
import { clients, fmtEth, send, vaultAbi } from "../../ops/lib/chain.js";
import type { Network } from "../../ops/lib/config.js";

const arbitratorAbi = parseAbi(["function arbitrationCost(bytes extraData) view returns (uint256)"]);
export const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"] as const;

export type EpochView = {
  openedAt: bigint;
  closedAt: bigint;
  holdbackEnd: bigint;
  status: number;
  claimant: Address;
  wordSet: boolean;
  requestedAt: bigint;
  vrfRequestId: bigint;
};

export type ClaimPlan = {
  ok: boolean;
  reason: string;
  /** "wait": not closed yet, try later; "never": too late or already claimed; "ok": send now. */
  state: "ok" | "wait" | "never";
  epoch: bigint;
  status: string;
  sales: bigint;
  k: bigint;
  cost: bigint;
  bond: bigint;
  now: bigint;
  holdbackEnd: bigint;
};

export type ChainReader = {
  epochView(epoch: bigint): Promise<EpochView>;
  salesCount(epoch: bigint): Promise<bigint>;
  k(): Promise<bigint>;
  arbitrationCost(): Promise<bigint>;
  isBuyer(epoch: bigint, who: Address): Promise<boolean>;
  now(): Promise<bigint>;
};

export function chainReader(net: Network, vault: Address): ChainReader {
  const { pub } = clients(net);
  const r = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: vault, abi: vaultAbi, functionName, args } as never) as Promise<T>;
  return {
    epochView: (e) => r<EpochView>("epochView", [e]),
    salesCount: (e) => r<bigint>("salesCount", [e]),
    k: async () => BigInt(await r<number>("k")),
    async arbitrationCost() {
      const [arb, extra] = await Promise.all([r<Address>("arbitrator"), r<Hex>("arbitratorExtraData")]);
      return pub.readContract({ address: arb, abi: arbitratorAbi, functionName: "arbitrationCost", args: [extra] });
    },
    isBuyer: (e, who) => r<boolean>("isBuyer", [e, who]),
    now: async () => (await pub.getBlock({ blockTag: "latest" })).timestamp,
  };
}

/** Pure decision from live reads. marginSec: refuse when holdbackEnd is closer than this (tx latency). */
export async function planClaim(c: ChainReader, epoch: bigint, claimant: Address, opts: { maxBond: bigint; marginSec?: bigint }): Promise<ClaimPlan> {
  const [ep, n, k, cost, buyer, now] = await Promise.all([c.epochView(epoch), c.salesCount(epoch), c.k(), c.arbitrationCost(), c.isBuyer(epoch, claimant), c.now()]);
  const bond = (n < k ? n : k) * cost;
  const base = { epoch, status: STATUS[ep.status] ?? String(ep.status), sales: n, k, cost, bond, now, holdbackEnd: ep.holdbackEnd };
  const no = (state: "wait" | "never", reason: string): ClaimPlan => ({ ...base, ok: false, state, reason });
  const margin = opts.marginSec ?? 30n;
  if (ep.status === 1) return no("wait", "epoch still Open: a claim is only possible after it closes");
  if (ep.status !== 2) return no("never", `epoch is ${base.status}, not Closed`);
  if (ep.claimant !== "0x0000000000000000000000000000000000000000") return no("never", `already claimed by ${ep.claimant}`);
  if (ep.wordSet) return no("never", "VRF word already set: the sample is public, claims are closed");
  if (ep.requestedAt !== 0n || ep.vrfRequestId !== 0n) return no("never", "randomness already requested");
  if (now + margin >= ep.holdbackEnd) return no("never", `too late: now ${now} + margin ${margin} >= holdbackEnd ${ep.holdbackEnd}`);
  if (!buyer) return no("never", `${claimant} is not a buyer in epoch ${epoch}`);
  if (n === 0n) return no("never", "epoch has no sales");
  if (bond > opts.maxBond) return no("never", `bond ${fmtEth(bond)} exceeds the cap ${fmtEth(opts.maxBond)}`);
  return { ...base, ok: true, state: "ok", reason: `bond = min(k=${k}, n=${n}) x cost ${fmtEth(cost)} = ${fmtEth(bond)}` };
}

/** Re-plans immediately before sending, then sends openClaim{value: bond}. */
export async function openClaim(net: Network, vault: Address, epoch: bigint, who: Account, opts: { maxBond: bigint; marginSec?: bigint }) {
  const plan = await planClaim(chainReader(net, vault), epoch, who.address, opts);
  if (!plan.ok) throw new Error(`openClaim refused: ${plan.reason}`);
  const r = await send(net, who, { address: vault, abi: vaultAbi, functionName: "openClaim", args: [epoch], value: plan.bond }, "watchdog-claim", `openClaim epoch ${epoch}`);
  return { plan, tx: r.transactionHash };
}
