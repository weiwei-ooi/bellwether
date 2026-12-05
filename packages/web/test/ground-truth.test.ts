import { describe, expect, it } from "vitest";
import { fromKeeperStatus, fromOpsState, mergeCandidates, verifyOnChain, type ChainReader, type KeeperStatus } from "../scripts/ground-truth-lib";
import { labelText, truthFrom } from "../src/lib/groundTruth";
import type { SampledSale } from "../src/lib/sample";

const A = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";
// Shape of packages/keeper/data/keeper-status.json (class C = vault A epoch 1), with made-up modes.
const keeper = {
  network: "arbitrumSepolia",
  vaults: [
    {
      cls: "A",
      vault: A,
      epochs: [
        {
          epoch: "1",
          disputes: [
            { disputeId: "900", slot: 0, saleIndex: 10, mode: "cheat" },
            { disputeId: "901", slot: 1, saleIndex: 20, mode: "honest" },
            { disputeId: "902", slot: 2, saleIndex: 30 },
          ],
        },
      ],
    },
  ],
};

function chain(status: string, ruled = true): ChainReader & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    async status() {
      reads.push("status");
      return status;
    },
    async slots() {
      reads.push("slots");
      return [
        { filed: true, disputeId: "900", saleIndex: 10 },
        { filed: true, disputeId: "901", saleIndex: 20 },
        { filed: true, disputeId: "902", saleIndex: 30 },
      ];
    },
    async disputeRuled() {
      return ruled;
    },
  };
}

describe("ground truth: keeper-run classes", () => {
  it("reads labels from keeper-status disputes[].mode (cases without a mode are ignored)", () => {
    const c = fromKeeperStatus(keeper);
    expect(c).toHaveLength(1);
    expect(c[0].epoch).toBe(1);
    expect(c[0].cases.map((x) => [x.disputeId, x.label])).toEqual([
      ["900", "cheat"],
      ["901", "honest"],
    ]);
  });
  it("an epoch IN COURT yields no labels, and slots are not even read", async () => {
    for (const s of ["InCourt", "Closed", "Open", "None"]) {
      const r = chain(s);
      expect(await verifyOnChain(fromKeeperStatus(keeper), r)).toEqual([]);
      expect(r.reads).toEqual(["status"]);
    }
  });
  it("a ruled epoch publishes its labels", async () => {
    const out = await verifyOnChain(fromKeeperStatus(keeper), chain("Ruled"));
    expect(out).toHaveLength(1);
    expect(out[0].statusAtBuild).toBe("Ruled");
    expect(out[0].cases.map((x) => x.label)).toEqual(["cheat", "honest"]);
  });
  it("disputes not ruled, or not matching the on-chain slot, are left out", async () => {
    expect(await verifyOnChain(fromKeeperStatus(keeper), chain("Settled", false))).toEqual([]);
    const bad = { ...keeper, vaults: [{ ...keeper.vaults[0], epochs: [{ epoch: "1", disputes: [{ disputeId: "900", slot: 0, saleIndex: 11, mode: "cheat" }] }] }] };
    expect(await verifyOnChain(fromKeeperStatus(bad), chain("Settled"))).toEqual([]);
  });
  it("a read error withholds the epoch", async () => {
    const r = chain("Settled");
    r.status = async () => {
      throw new Error("rpc down");
    };
    expect(await verifyOnChain(fromKeeperStatus(keeper), r)).toEqual([]);
  });
  it("sources that disagree on a dispute drop it; agreeing sources merge", () => {
    const ops = fromOpsState({ network: "arbitrumSepolia", cls: "A", vault: A, epoch: "1", filed: [{ slot: 0, saleIndex: 10, disputeId: "900", cheat: false }, { slot: 1, saleIndex: 20, disputeId: "901", cheat: false }] }, new Map())!;
    const m = mergeCandidates([ops, ...fromKeeperStatus(keeper)]);
    expect(m).toHaveLength(1);
    expect(m[0].cases.map((x) => x.disputeId)).toEqual(["901"]);
  });
  it("showcase.md disagreeing with the ops state drops the dispute", () => {
    const c = fromOpsState({ network: "arbitrumSepolia", cls: "A", vault: A, epoch: "0", filed: [{ slot: 0, saleIndex: 1, disputeId: "227", cheat: true }] }, new Map([["227", "honest" as const]]));
    expect(c!.cases).toEqual([]);
  });
});

// ---- class D: the cheat kind (wrong citation vs false statement) rides on its label through the same gates ----
const keeperD: KeeperStatus = {
  network: "arbitrumSepolia",
  vaults: [
    {
      cls: "A",
      vault: A,
      epochs: [
        {
          epoch: "1",
          disputes: [
            { disputeId: "900", slot: 0, saleIndex: 10, mode: "cheat", cheatKind: "falseClaim" },
            { disputeId: "901", slot: 1, saleIndex: 20, mode: "honest", cheatKind: "falseClaim" }, // a kind on an honest label is ignored
            { disputeId: "902", slot: 2, saleIndex: 30, mode: "cheat", cheatKind: "misattribution" },
            { disputeId: "903", slot: 3, saleIndex: 40, cheatKind: "falseClaim" }, // a kind without a label is nothing
          ],
        },
      ],
    },
  ],
};

describe("ground truth: class D cheat kinds", () => {
  it("reads cheatKind only alongside a cheat label", () => {
    const c = fromKeeperStatus(keeperD);
    expect(c[0].cases.map((x) => [x.disputeId, x.label, x.kind])).toEqual([
      ["900", "cheat", "falseClaim"],
      ["901", "honest", undefined],
      ["902", "cheat", "misattribution"],
    ]);
  });
  it("an epoch in court publishes no label and no kind; a ruled one publishes both", async () => {
    for (const s of ["InCourt", "Closed", "Open"]) expect(await verifyOnChain(fromKeeperStatus(keeperD), chain(s))).toEqual([]);
    expect(await verifyOnChain(fromKeeperStatus(keeperD), chain("Ruled", false))).toEqual([]);
    const out = await verifyOnChain(fromKeeperStatus(keeperD), chain("Ruled"));
    expect(out[0].cases).toEqual([
      { disputeId: "900", slot: 0, saleIndex: 10, label: "cheat", kind: "falseClaim" },
      { disputeId: "901", slot: 1, saleIndex: 20, label: "honest" },
      { disputeId: "902", slot: 2, saleIndex: 30, label: "cheat", kind: "misattribution" },
    ]);
    expect(JSON.stringify(await verifyOnChain(fromKeeperStatus(keeperD), chain("InCourt")))).not.toMatch(/falseClaim|misattribution/);
  });
  it("two sources that disagree on the kind drop the dispute; a source without a kind does not erase it", () => {
    const other: KeeperStatus = { ...keeperD, vaults: [{ ...keeperD.vaults![0], epochs: [{ epoch: "1", disputes: [{ disputeId: "900", slot: 0, saleIndex: 10, mode: "cheat", cheatKind: "misattribution" }] }] }] };
    expect(mergeCandidates([...fromKeeperStatus(keeperD), ...fromKeeperStatus(other)])[0].cases.map((x) => x.disputeId)).toEqual(["901", "902"]);
    const ops = fromOpsState({ network: "arbitrumSepolia", cls: "A", vault: A, epoch: "1", filed: [{ slot: 0, saleIndex: 10, disputeId: "900", cheat: true }] }, new Map())!;
    const m = mergeCandidates([ops, ...fromKeeperStatus(keeperD)]);
    expect(m[0].cases.find((x) => x.disputeId === "900")).toMatchObject({ label: "cheat", kind: "falseClaim" });
  });
  it("the page shows the kind only for a ruled epoch, a matching slot and a ruled dispute", () => {
    const sale = (slot: number, saleIndex: number, disputeId: string, ruling: number | null): SampledSale => ({ slot, saleIndex, primary: true, disputeId, state: "liable", ruling, disclosed: true, responseCid: null, responseHash: null, replacedBySlot: null, replacesSlot: null, counts: true });
    const file = { epochs: [{ vault: A.toLowerCase(), epoch: 1, cases: [{ disputeId: "900", slot: 0, saleIndex: 10, label: "cheat", kind: "falseClaim" }, { disputeId: "902", slot: 2, saleIndex: 30, label: "cheat", kind: "misattribution" }, { disputeId: "901", slot: 1, saleIndex: 20, label: "honest", kind: "falseClaim" }] }] };
    const sample = [sale(0, 10, "900", 1), sale(1, 20, "901", 2), sale(2, 30, "902", null)];
    const t = truthFrom(file, A, 1, "Ruled", sample);
    expect([...t.labels]).toEqual([["900", "cheat"], ["901", "honest"]]);
    expect([...t.kinds]).toEqual([["900", "falseClaim"]]); // 902's dispute is not ruled yet; 901 is honest
    for (const st of ["InCourt", "Closed"] as const) {
      const x = truthFrom(file, A, 1, st, sample);
      expect(x.labels.size + x.kinds.size).toBe(0);
    }
    expect(truthFrom(file, A, 1, "Settled", [sale(0, 11, "900", 1)]).kinds.size).toBe(0); // slot mismatch
  });
  it("label text", () => {
    expect(labelText("cheat", "falseClaim")).toBe("cheat (false statement)");
    expect(labelText("cheat", "misattribution")).toBe("cheat (wrong citation)");
    expect(labelText("cheat")).toBe("cheat");
    expect(labelText("honest", "falseClaim")).toBe("honest");
  });
});
