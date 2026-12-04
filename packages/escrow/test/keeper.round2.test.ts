// Audit round 2 (docs/security/escrow-review.md, "Round 2"): escrow keeper regressions, run against a scripted
// stand-in for the chain (no RPC). Each test fails on the pre-round-2 keeper (95ae3b3).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { getAddress, keccak256, toBytes, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { nextStep } from "../../keeper/src/plan.js";
import type { StoreRecord } from "../../seller/src/store.js";
import { KLEROS_CORE } from "../src/config.js";
import { EscrowKeeper, type KnownPayment } from "../src/keeper.js";

const VAULT = getAddress("0x00000000000000000000000000000000000000a1");
const OPERATOR = getAddress("0x00000000000000000000000000000000000000a2");
const DK = getAddress("0x0c38f115D001d3b5bBec5e8D44f78C7B61A27D94");
const ZERO = "0x0000000000000000000000000000000000000000" as const;
const ROOT0 = `0x${"0".repeat(64)}` as Hex;
const h = (s: string) => keccak256(toBytes(s));
const buyer = (i: number) => getAddress(`0x${(i + 1).toString(16).padStart(40, "0")}`);

const epochView = (o: Record<string, unknown> = {}) => ({
  openedAt: 1000n, closedAt: 0n, holdbackEnd: 0n, sampledAt: 0n, status: 1, responseRoot: ROOT0, revenue: 0n, vrfRequestId: 0n, word: 0n,
  audited: true, claimant: ZERO, liable: 0, decided: 0, distributeCursor: 0, paidOut: 0n, requestedAt: 0n, wordSet: false, released: false, ...o,
});
const CONSTS: Record<string, unknown> = { k: 3, epochDuration: 3600n, disclosureWindow: 600n, COMMIT_GRACE: 600n, VRF_RETRY_AFTER: 86_400n, COURT_TIMEOUT: 30n * 86_400n, VRF_TIMEOUT: 7n * 86_400n, auditBps: 10_000, sellerName: "t" };

type Chain = {
  vault: Record<string, (args: readonly unknown[]) => unknown>;
  core?: Record<string, (args: readonly unknown[]) => unknown>;
  dk?: Record<string, (args: readonly unknown[]) => unknown>;
  operator?: Record<string, (args: readonly unknown[]) => unknown>;
  events?: (q: { address: string; eventName: string; args?: Record<string, unknown> }) => unknown[];
  now?: bigint;
};

function keeper(chain: Chain, records: StoreRecord[] = [], o: { allowForeign?: boolean } = {}) {
  const k = new EscrowKeeper({
    net: { name: "fork", isFork: true, chainId: 421614, rpcUrl: "http://127.0.0.1:9" },
    d: { vault: VAULT, operator: OPERATOR, deployBlock: "100" } as never,
    keeper: { address: buyer(90) } as never,
    signer: { address: buyer(91) } as never,
    store: { records: () => records } as never,
    pool: new Map(),
    log: () => undefined,
    stubPins: true,
    maxTopUpWei: 0n,
    closeEarly: true,
    statePath: join(mkdtempSync(join(tmpdir(), "escrow-r2-")), "state.json"),
    allowForeign: o.allowForeign,
  });
  const sent: string[] = [];
  const pub = {
    readContract: async (q: { address: string; functionName: string; args?: readonly unknown[] }) => {
      const a = getAddress(q.address);
      const table = a === VAULT ? chain.vault : a === getAddress(KLEROS_CORE) ? chain.core : a === DK ? chain.dk : a === OPERATOR ? chain.operator : undefined;
      const f = table?.[q.functionName] ?? (a === VAULT && q.functionName in CONSTS ? () => CONSTS[q.functionName] : undefined);
      if (!f) throw new Error(`unscripted read ${q.functionName} on ${q.address}`);
      return f(q.args ?? []);
    },
    getBlock: async () => ({ timestamp: chain.now ?? 10_000n, number: 500n }),
    getBlockNumber: async () => 500n,
    getTransactionReceipt: async () => ({ blockNumber: 120n, logs: [] }),
    getContractEvents: async (q: { address: string; eventName: string; args?: Record<string, unknown> }) => chain.events?.(q) ?? [],
    simulateContract: async () => ({}),
  };
  (k as unknown as { pub: unknown }).pub = pub;
  (k as unknown as { send: unknown }).send = async (_a: unknown, call: { functionName: string; args?: readonly unknown[]; value?: bigint }, _s: string, label: string) => {
    sent.push(label);
    return { transactionHash: h(label), blockNumber: 501n, logs: [] };
  };
  (k as unknown as { records: StoreRecord[] }).records = records;
  return { k, sent };
}

const rec = (i: number, nonce: Hex): StoreRecord => ({
  v: 1, network: "escrow-fork", chainId: 421614, vault: VAULT, signer: buyer(91), from: buyer(i), nonce, epoch: "0", saleIndex: String(i),
  responseHash: h(`resp-${i}`), responseFile: "x", receiptSig: "0x", mode: "honest", questionId: "q", answerOrigin: "llm", settleTx: null, servedAt: "",
});

describe("round 2: a failed read of the vault constants is not cached (sticky consts)", () => {
  it("one 429 on the first tick does not stall later ticks", async () => {
    let fail = 1;
    const { k } = keeper({
      vault: {
        VRF_TIMEOUT: () => {
          if (fail-- > 0) throw new Error("HTTP request failed. Status: 429 (simulated, once)");
          return 7n * 86_400n;
        },
      },
    });
    const consts = () => (k as unknown as { consts: () => Promise<{ vrfTimeout: bigint }> }).consts();
    await expect(consts()).rejects.toThrow(/429/);
    await expect(consts()).resolves.toMatchObject({ vrfTimeout: 7n * 86_400n });
  });
});

describe("round 2: foreign sales (no seller-store record) hold an Open epoch (F21 ported)", () => {
  const sales = [0, 1, 2, 3].map((i) => ({ buyer: buyer(i), nonce: h(`n${i}`), amount: 20000n }));
  const records = [0, 1, 2].map((i) => rec(i, h(`n${i}`))); // sale 3: an outsider's direct operator.authorize
  const chain = (): Chain => ({ vault: { epochView: () => epochView(), currentEpoch: () => 0n, salesPage: () => sales } });
  it("the keeper does not close, and names the uncovered sale", async () => {
    const { k } = keeper(chain(), records);
    const { f } = await k.facts(0n);
    expect(f.foreignSales).toBe(1);
    const root = (await k.facts(0n)).f.storeRoot;
    const step = nextStep({ ...f, ep: { ...f.ep, responseRoot: root! } });
    expect("wait" in step && step.wait).toMatch(/1 vault sale\(s\) not in the seller store/);
    expect(k.state.epochs["0"].foreign).toEqual([3]);
  });
  it("--allow-foreign restores the close", async () => {
    const { k } = keeper(chain(), records, { allowForeign: true });
    const { f } = await k.facts(0n);
    const step = nextStep({ ...f, ep: { ...f.ep, responseRoot: f.storeRoot! } });
    expect("do" in step && step.do).toBe("close");
  });
});

describe("round 2: a re-commit that does not land keeps the on-chain root's tree (F4 ported)", () => {
  it("disclosure uses the tree whose root is on chain, not the last one sent", async () => {
    const sales = [0, 1].map((i) => ({ buyer: buyer(i), nonce: h(`n${i}`), amount: 20000n }));
    const r1 = [rec(0, h("n0"))];
    const t1 = StandardMerkleTree.of([[r1[0].from, r1[0].nonce, r1[0].responseHash]], ["address", "bytes32", "bytes32"]);
    const all = [...r1, rec(1, h("n1"))];
    const t2 = StandardMerkleTree.of(all.map((r) => [r.from, r.nonce, r.responseHash]), ["address", "bytes32", "bytes32"]);
    const { k } = keeper({ vault: { epochView: () => epochView({ status: 2, responseRoot: t1.root }), currentEpoch: () => 1n, salesPage: () => sales } }, all);
    // the keeper sent R1 (landed), then R2 (reverted after the grace): state written by the round-2 keeper
    const e = (k.state.epochs["0"] ??= { pins: {}, disputes: [], txs: [] });
    const { recordCommit } = await import("../../keeper/src/store.js");
    recordCommit(e, { root: t1.root as Hex, tree: t1.dump() as never });
    recordCommit(e, { root: t2.root as Hex, tree: t2.dump() as never });
    const { ix } = await k.facts(0n);
    expect(ix.didx.root).toBe(t1.root);
    expect(ix.didx.bySale.has(0)).toBe(true);
  });
});

describe("round 2: settlement by someone else (or a lost receipt) is recovered from EscrowSettled", () => {
  it("fills settleTx, captured and voided of a payment that is Done on the operator", async () => {
    const H = h("payment");
    const tx = h("outsider-settleBatch");
    const { k } = keeper({
      vault: {},
      operator: { pays: () => [1n, 3] },
      events: (q) => (q.eventName === "EscrowSettled" ? [{ args: { paymentHash: H, captured: 13_334n, voided: 6_666n, voidOk: true }, transactionHash: tx }] : []),
    });
    k.state.payments[H] = { hash: H, epoch: "0", index: "0", payer: buyer(0), info: {} as never, authorizeTx: h("auth"), state: "Held" } as KnownPayment;
    await k.settleReady();
    expect(k.state.payments[H]).toMatchObject({ state: "Done", settleTx: tx, captured: "13334", voided: "6666", voidOk: true });
  });
});

describe("round 2: appeal override defence", () => {
  const disputes = (period: number, funded: bigint[], overridden = false) => ({
    core: {
      disputes: () => [8n, VAULT, period, false, 0n],
      currentRuling: () => [2n, false, overridden],
      getNumberOfRounds: () => 1n,
      disputeKits: () => DK,
      appealCost: () => 1_890_000_000_000_000n,
      appealPeriod: () => [9_000n, 11_700n],
      getTimesPerPeriod: () => [0n, 0n, 0n, 99_999n],
    },
    dk: { getFundedChoices: () => funded, WINNER_STAKE_MULTIPLIER: () => 10_000n },
  });
  const follow = (k: EscrowKeeper, rec: unknown) => (k as unknown as { followKleros: (id: bigint, r: unknown) => Promise<boolean> }).followKleros(240n, rec);
  it("funds the jurors' ruling when only the other choice is funded", async () => {
    const { k, sent } = keeper({ vault: {}, ...disputes(3, [1n]), now: 10_000n });
    const r = { pins: {}, disputes: [{ disputeId: "240" }], txs: [] } as never;
    expect(await follow(k, r)).toBe(true);
    expect(sent).toEqual(["fundAppeal(240, 2) defence"]);
  });
  it("does nothing when nobody funded, or both sides did", async () => {
    for (const f of [[], [1n, 2n], [2n]]) {
      const { k, sent } = keeper({ vault: {}, ...disputes(3, f), now: 10_000n });
      await follow(k, { pins: {}, disputes: [], txs: [] });
      expect(sent).toEqual([]);
    }
  });
  it("records an executed override as contamination", async () => {
    const { k } = keeper({ vault: {}, ...disputes(4, [1n], true), now: 20_000n });
    const r = { pins: {}, disputes: [{ disputeId: "240" }], txs: [] } as unknown as { disputes: { overridden?: boolean }[]; appealAlerts?: string[] };
    await follow(k, r);
    expect(r.disputes[0].overridden).toBe(true);
    expect(r.appealAlerts?.[0]).toMatch(/OVERRIDE/);
  });
});
