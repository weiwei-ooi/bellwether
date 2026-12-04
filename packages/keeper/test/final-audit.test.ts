// Final audit (docs/security/final-audit.md): keeper and ops fixes. Each test fails on the pre-audit source.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { assertRpcMatches, checkRpcUrl, isLoopbackRpc } from "../../ops/lib/config.js";
import { mergeShowcase } from "../../ops/lib/flow.js";
import type { EpochView } from "../../ops/lib/lifecycle.js";
import { nextStep, type Facts } from "../src/plan.js";
import { committedFor, recordCommit, type CommitLog, type CommittedTree } from "../src/store.js";
import { KEEPER_DIR } from "../src/keeper.js";
import { planHardening, type HardenState } from "../../ops/lib/harden.js";
import { caseFileOk, lookalikeCaseFiles, lookalikeNotice, NOTICE_NAME } from "../../ops/lib/lookalike.js";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const ROOT = `0x${"0".repeat(64)}` as const;
const R1 = `0x${"1".repeat(64)}` as const;

const ep = (o: Partial<EpochView> = {}): EpochView => ({
  openedAt: 1000n,
  closedAt: 0n,
  holdbackEnd: 0n,
  sampledAt: 0n,
  status: 1,
  responseRoot: ROOT,
  revenue: 200_000n,
  vrfRequestId: 0n,
  word: 0n,
  audited: false,
  claimant: ZERO,
  liable: 0,
  decided: 0,
  distributeCursor: 0,
  paidOut: 0n,
  requestedAt: 0n,
  wordSet: false,
  released: false,
  ...o,
});
const facts = (o: Partial<Omit<Facts, "ep">> & { ep?: Partial<EpochView> } = {}): Facts => {
  const { ep: e, ...rest } = o;
  return {
    now: 9999n,
    ep: ep(e),
    isCurrent: true,
    sales: 65,
    k: 5,
    epochDuration: 3600n,
    disclosureWindow: 600n,
    commitGrace: 600n,
    vrfRetryAfter: 86_400n,
    courtTimeout: 30n * 86_400n,
    vrfTimeout: 7n * 86_400n,
    commitLead: 300n,
    storeRoot: R1,
    disclosable: 0,
    primariesUndisclosed: 5,
    closeEarly: false,
    minSales: 0,
    night1: false,
    simulateVrf: false,
    fileForeign: false,
    ...rest,
  };
};
const what = (f: Facts) => {
  const s = nextStep(f);
  return "do" in s ? s.do : "wait" in s ? `wait: ${s.wait}` : `done: ${s.done}`;
};

describe("final audit: foreign (direct settleX402) sales in an Open class epoch", () => {
  it("does not close an epoch holding sales no seller-store record covers, but still commits its root", () => {
    expect(what(facts({ foreignSales: 3, minSales: 65, sales: 68 }))).toBe("commit");
    expect(what(facts({ foreignSales: 3, minSales: 65, sales: 68, ep: { responseRoot: R1 } }))).toMatch(/3 vault sale\(s\) not in the seller store.*not closing/);
  });
  it("--allow-foreign restores the old close", () => {
    expect(what(facts({ foreignSales: 3, allowForeign: true, minSales: 65, sales: 68, ep: { responseRoot: R1 } }))).toBe("close");
  });
  it("only store-backed sales count toward --min-sales", () => {
    // 60 buyers + 5 foreign sales: the watchdog's 5 buys have not landed, so keep holding
    expect(what(facts({ sales: 65, foreignSales: 5, minSales: 65 }))).toMatch(/holding until 65 sales \(60 so far, plus 5 not in the seller store\)/);
  });
  it("an epoch with no foreign sales is unchanged (runbook path)", () => {
    expect(what(facts({ sales: 65, foreignSales: 0, minSales: 65, ep: { responseRoot: R1 } }))).toBe("close");
  });
});

describe("final audit: a re-commit that does not land keeps the on-chain root's tree", () => {
  const tree = (root: Hex, tag: string): CommittedTree => ({ root, tree: { format: "standard-v1", tag } as never });
  const R2 = `0x${"2".repeat(64)}` as Hex;
  it("the tree of the root still on chain is found after a later commit was saved but never mined", () => {
    const rec: CommitLog = {};
    recordCommit(rec, tree(R1, "T1")); // commit 1: mined
    recordCommit(rec, tree(R2, "T2")); // commit 2: saved, then the simulate reverted (COMMIT_GRACE over)
    expect(committedFor(rec, R1)?.tree).toMatchObject({ tag: "T1" });
    expect(committedFor(rec, R2)?.tree).toMatchObject({ tag: "T2" });
    expect(committedFor(rec, `0x${"3".repeat(64)}`)).toBeUndefined();
  });
  it("state written by the old keeper (committed only) is still read", () => {
    const rec: CommitLog = { committed: tree(R1, "old") };
    expect(committedFor(rec, R1)?.tree).toMatchObject({ tag: "old" });
    recordCommit(rec, tree(R2, "new"));
    expect(committedFor(rec, R1)?.tree).toMatchObject({ tag: "old" });
    recordCommit(rec, tree(R1, "again")); // one entry per root
    expect(rec.committedTrees).toHaveLength(2);
  });
});

describe("final audit: the keeper's showcase rewrite keeps the hand-written sections", () => {
  it("merging the generated table into docs/showcase.md keeps the Class C section byte for byte", () => {
    const doc = readFileSync(join(KEEPER_DIR, "..", "..", "docs", "showcase.md"), "utf8");
    const at = doc.indexOf("## ");
    expect(at).toBeGreaterThan(0);
    const head = doc.slice(0, at).replace(/\n+$/, "\n");
    const merged = mergeShowcase(head, doc);
    expect(merged).toContain("## Class C: vault A epoch 1");
    expect(merged).toBe(doc);
  });
  it("a file with no hand-written section is just the generated table", () => {
    expect(mergeShowcase("# t\n", "# old\n| a |\n")).toBe("# t\n");
  });
});

describe("final audit: --network fork must be a local anvil, a real network must not be", () => {
  const fork = { name: "fork", isFork: true, chainId: 421614 } as const;
  const live = { name: "arbitrumSepolia", isFork: false, chainId: 421614 } as const;
  it("classifies loopback hosts", () => {
    for (const u of ["http://127.0.0.1:8545", "http://localhost:8610", "http://127.1.2.3:1", "http://[::1]:8545"]) expect(isLoopbackRpc(u)).toBe(true);
    for (const u of ["https://sepolia-rollup.arbitrum.io/rpc", "http://127.0.0.1.evil.com", "not a url"]) expect(isLoopbackRpc(u)).toBe(false);
  });
  it("refuses a fork on the public RPC and a real network on a local RPC (sync check)", () => {
    expect(() => checkRpcUrl({ ...fork, rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc" })).toThrow(/needs a local anvil/);
    expect(() => checkRpcUrl({ ...live, rpcUrl: "http://127.0.0.1:8610" })).toThrow(/is local/);
    expect(() => checkRpcUrl({ ...fork, rpcUrl: "http://127.0.0.1:8610" })).not.toThrow();
    expect(() => checkRpcUrl({ ...live, rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc" })).not.toThrow();
  });
  it("checks the chain id and the client version (async check)", async () => {
    const rpc = (chain: string, ver: string | Error) => async (m: string) => {
      if (m === "eth_chainId") return chain;
      if (ver instanceof Error) throw ver;
      return ver;
    };
    const f = { ...fork, rpcUrl: "http://127.0.0.1:8610" };
    const l = { ...live, rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc" };
    await expect(assertRpcMatches(f, rpc("0x66eee", "anvil/v1.4.0"))).resolves.toBeUndefined();
    await expect(assertRpcMatches(f, rpc("0x66eee", "nitro/v3.13.0"))).rejects.toThrow(/not anvil/);
    await expect(assertRpcMatches(f, rpc("0x1", "anvil/v1.4.0"))).rejects.toThrow(/is chain 1/);
    await expect(assertRpcMatches(l, rpc("0x66eee", "nitro/v3.13.0"))).resolves.toBeUndefined();
    await expect(assertRpcMatches(l, rpc("0x66eee", new Error("method not found")))).resolves.toBeUndefined();
    await expect(assertRpcMatches(l, rpc("0x66eee", "anvil/v1.4.0"))).rejects.toThrow(/dev node/);
  });
});

describe("final audit: pre-class-D hardening plan (ops/scripts/harden.ts)", () => {
  const D = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as const;
  const V = (n: string, i: number, feePool = 0n) => ({ name: n, address: `0x${String(i).repeat(40)}` as `0x${string}`, feePool, courtPending: 0n, owner: D });
  const base: HardenState = {
    subOwner: D,
    deployer: D,
    pendingRequest: false,
    consumers: [V("smoke", 1).address, V("A", 2).address, V("B", 3).address, V("ffwd", 4).address],
    vaults: [V("smoke", 1, 810_000_000_000_000n), V("A", 2), V("B", 3, 1_620_000_000_000_000n), V("ffwd", 4, 3_000_000_000n)],
    classVault: "A",
    current: { epoch: 2n, sales: 0n, status: 1, openedAt: 1000n, epochDuration: 3600n, now: 50_000n },
  };
  it("closes the stale empty class epoch first (audit round 2), removes every other consumer and withdraws their fee pools", () => {
    const p = planHardening(base, { closeEmptyEpoch: true });
    expect(p.refuse).toBeUndefined();
    expect(p.actions.map((a) => `${a.do}:${a.vault}`)).toEqual(["closeEmptyEpoch:A", "removeConsumer:smoke", "removeConsumer:B", "removeConsumer:ffwd", "withdrawFees:smoke", "withdrawFees:B"]);
  });
  it("refuses while a VRF request is pending (removeConsumer would revert)", () => {
    expect(planHardening({ ...base, pendingRequest: true }).refuse).toMatch(/pendingRequestExists/);
  });
  it("never closes a class epoch that already has sales, or one only the seller may close yet", () => {
    expect(planHardening({ ...base, current: { ...base.current, sales: 3n } }, { closeEmptyEpoch: true }).actions.some((a) => a.do === "closeEmptyEpoch")).toBe(false);
    expect(planHardening({ ...base, current: { ...base.current, now: 2000n } }, { closeEmptyEpoch: true }).actions.some((a) => a.do === "closeEmptyEpoch")).toBe(false);
  });
  it("restore adds the consumers back", () => {
    const p = planHardening({ ...base, consumers: [V("A", 2).address] }, { restore: true });
    expect(p.actions.map((a) => `${a.do}:${a.vault}`)).toEqual(["addConsumer:smoke", "addConsumer:B", "addConsumer:ffwd"]);
  });
});

describe("final audit: look-alike Case files are found and answered (ops/scripts/lookalike.ts)", () => {
  const D = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as const;
  const X = "0x000000000000000000000000000000000000dEaD" as const;
  const t = (c: string) => `0x${c.repeat(64)}` as Hex;
  const cf = (name: string) => JSON.stringify({ name, description: "x", fileURI: "/ipfs/Qm" });
  it("flags a Case file from any other address, before or after the operator's, and names the genuine one", () => {
    const f = lookalikeCaseFiles(
      [
        { disputeId: "240", party: X, evidence: cf("Case file: sale 1 of 65"), txHash: t("a") },
        { disputeId: "240", party: D, evidence: cf("Case file: sale 1 of 65"), txHash: t("b") },
        { disputeId: "240", party: X, evidence: cf("Comment"), txHash: t("c") },
        { disputeId: "241", party: D.toLowerCase() as Hex, evidence: cf("Case file: sale 2 of 65"), txHash: t("d") },
      ],
      D,
    );
    expect(f).toMatchObject([{ disputeId: "240", party: X, txHash: t("a"), genuine: t("b"), answered: false }]);
    expect(f).toHaveLength(1);
    expect(lookalikeNotice(f[0], D)).toContain(t("b"));
  });
});

describe("verify-epoch accepts the operator's look-alike notice beside its Case file", () => {
  it("passes one Case file, with or without notices, and fails everything else", () => {
    expect(caseFileOk(["Case file: sale 1 of 65"])).toBe(true);
    expect(caseFileOk(["Case file: sale 1 of 65", NOTICE_NAME])).toBe(true);
    expect(caseFileOk([NOTICE_NAME, "Case file: sale 1 of 65", NOTICE_NAME])).toBe(true);
    expect(caseFileOk(["Case file: x", "Case file: y"])).toBe(false);
    expect(caseFileOk([NOTICE_NAME])).toBe(false);
    expect(caseFileOk([])).toBe(false);
    expect(caseFileOk(["Case file: x", "(not JSON)"])).toBe(false);
    expect(caseFileOk(["Case file: x", "Notice: look-alike something else"])).toBe(false);
    const n = JSON.parse(lookalikeNotice({ txHash: `0x${"a".repeat(64)}`, party: "0x000000000000000000000000000000000000dEaD", genuine: null }, "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9")) as { name: string };
    expect(caseFileOk(["Case file: x", n.name])).toBe(true);
  });
});
