// Night-2 review regressions for the dashboard: N2-M4 (forged Case file), N2-M6 (fast-forward headline),
// N2-L2 (unlisted non-Kleros vault), N2-L3 (fail-safe epochs).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { courtCases, courtOf, pickCaseFile, type EvidenceRow, type VLog } from "../src/lib/chain";
import { FFWD, KLEROS_CORE } from "../src/lib/config";
import { epochPhase, failSafeHeadline, headline, isFailSafe, outcomeOf, type TextCtx } from "../src/lib/epochText";

const DEPLOYER = "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9" as Address;
const ATTACKER = "0x00000000000000000000000000000000000a77ac" as Address;
const real = (JSON.parse(readFileSync(join(__dirname, "fixtures", "evidence-a0.json"), "utf8")) as { id: string; party: Address; evidence: string; tx: Hex }[])[0];
const cid = (JSON.parse(real.evidence) as { fileURI: string }).fileURI.replace("/ipfs/", "");

describe("N2-M4: the case file shown is the vault owner's, never a look-alike", () => {
  const forged: EvidenceRow = {
    id: real.id,
    party: ATTACKER,
    evidence: JSON.stringify({ name: "Case file: sale 1 of 6", fileURI: `/ipfs/${cid}`, description: "Question: FORGED Q\n\nThe seller's answer, verbatim:\n\n----------\n\nFORGED ANSWER\n\n----------" }),
    txHash: `0x${"aa".repeat(32)}`,
  };
  const genuine: EvidenceRow = { id: real.id, party: real.party, evidence: real.evidence, txHash: real.tx };
  it("an earlier forged Case file with the real CID loses to the owner's", () => {
    const ce = pickCaseFile([forged, genuine], { id: real.id, responseCid: cid }, DEPLOYER)!;
    expect(ce.party.toLowerCase()).toBe(DEPLOYER.toLowerCase());
    expect(ce.txHash).toBe(real.tx);
    expect(ce.caseFile).not.toBeNull();
    expect(JSON.stringify(ce.caseFile)).not.toContain("FORGED");
  });
  it("with only a forged one, no case file is shown", () => {
    const ce = pickCaseFile([forged], { id: real.id, responseCid: cid }, DEPLOYER)!;
    expect(ce.caseFile).toBeNull();
  });
});

const ctx: TextCtx = { liable: 0, decided: 0, sales: 6, sampled: 3, refundedSales: 0 };
describe("N2-M6: a fast-forward epoch in court never says Kleros", () => {
  it("in-court headline names the Claude juror for ffwd, Kleros for Kleros vaults", () => {
    const p = epochPhase({ status: "InCourt", liable: 0, decided: 0, sales: 6 }, "audit");
    expect(headline(p, { ...ctx, court: "ffwd" })).toBe("In court: 3 of 6 sales are before the Claude juror (not Kleros).");
    expect(headline(p, { ...ctx, court: "ffwd" })).not.toMatch(/Kleros jurors/);
    expect(headline(p, { ...ctx, court: "kleros" })).toBe("In court: 3 of 6 sales are before Kleros jurors.");
    expect(headline(p, { ...ctx, court: "external" })).toMatch(/external arbitrator \(not Kleros\)/);
  });
  it("EpochView passes the court into the headline", () => {
    const src = readFileSync(join(__dirname, "..", "src", "components", "EpochView.tsx"), "utf8");
    expect(src).toMatch(/headlineOf\(phase, \{ court: d\.court,/);
  });
});

describe("N2-L2: only a vault whose arbitrator() is KlerosCore reads Kleros", () => {
  it("courtOf", () => {
    const unlisted = "0x1111111111111111111111111111111111111111";
    expect(courtOf(unlisted, FFWD.vaults[0]?.mockArbitrator ?? "0xb3058eC876E29484F493eA6Da0DCDA87Ea63DC4F")).toBe("external");
    expect(courtOf(unlisted, KLEROS_CORE)).toBe("kleros");
    expect(courtOf(unlisted, KLEROS_CORE.toLowerCase())).toBe("kleros");
    expect(courtOf(unlisted, undefined)).toBe("external");
    if (FFWD.vaults[0]) expect(courtOf(FFWD.vaults[0].address, KLEROS_CORE)).toBe("ffwd");
  });
});

const log = (eventName: string, args: Record<string, unknown>, i = 0): VLog => ({ eventName, args, txHash: `0x${i.toString(16).padStart(64, "0")}`, blockNumber: BigInt(i), logIndex: 0 }) as unknown as VLog;

describe("N2-L3: fail-safe epochs are not court-measured", () => {
  it("outcomeOf", () => {
    expect(outcomeOf({ finalized: true, expired: false, equivocation: false, rulings: [1, 2, 2] })).toBe("court");
    expect(outcomeOf({ finalized: true, expired: true, equivocation: false, rulings: [1] })).toBe("expired");
    expect(outcomeOf({ finalized: true, expired: false, equivocation: true, rulings: [] })).toBe("equivocation");
    expect(outcomeOf({ finalized: true, expired: false, equivocation: false, rulings: [0, 0] })).toBe("all-refused");
    expect(outcomeOf({ finalized: false, expired: false, equivocation: false, rulings: [1] })).toBeNull();
    expect(isFailSafe("court")).toBe(false);
    expect(isFailSafe("expired")).toBe(true);
  });
  it("the headline of a fail-safe says so and never says ruled or court-measured", () => {
    for (const o of ["expired", "equivocation", "all-refused"] as const) {
      const h = failSafeHeadline(o, true);
      expect(h).toMatch(/^Fail-safe, not a court measurement/);
      expect(h).toMatch(/100%/);
    }
  });
  it("Cases ruled counts Σ decided of court-finalized epochs; late rulings after expire() and equivocation epochs add nothing", () => {
    const logs = [
      // epoch 0: court, 3 cases ruled
      ...[10, 11, 12].map((id, i) => log("DisputeFiled", { epoch: 0n, slot: BigInt(i), disputeId: BigInt(id) }, id)),
      ...[10, 11, 12].map((id) => log("Ruling", { _disputeID: BigInt(id), _ruling: 2n }, id + 100)),
      log("Finalized", { epoch: 0n, liable: 0n, decided: 3n }, 200),
      // epoch 1: expired after COURT_TIMEOUT; two rulings arrive late
      ...[20, 21].map((id, i) => log("DisputeFiled", { epoch: 1n, slot: BigInt(i), disputeId: BigInt(id) }, id)),
      log("Expired", { epoch: 1n }, 300),
      log("Finalized", { epoch: 1n, liable: 1n, decided: 1n }, 301),
      ...[20, 21].map((id) => log("Ruling", { _disputeID: BigInt(id), _ruling: 1n }, id + 400)),
      // epoch 2: equivocation, no court at all
      log("Equivocation", { epoch: 2n }, 500),
      log("Finalized", { epoch: 2n, liable: 1n, decided: 1n }, 501),
      // epoch 3: every case refused
      log("DisputeFiled", { epoch: 3n, slot: 0n, disputeId: 30n }, 30),
      log("Ruling", { _disputeID: 30n, _ruling: 0n }, 600),
      log("Finalized", { epoch: 3n, liable: 1n, decided: 1n }, 601),
    ];
    const epochs = [
      { n: 0, status: "Settled" as const, decided: 3 },
      { n: 1, status: "Settled" as const, decided: 1 },
      { n: 2, status: "Ruled" as const, decided: 1 },
      { n: 3, status: "Settled" as const, decided: 1 },
    ];
    expect(courtCases(epochs, logs)).toBe(3);
  });
});
