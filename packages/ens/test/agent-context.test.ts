// r6 #4: the sellers' agent-context must not claim a random audit their vault does not run.
import { describe, expect, it } from "vitest";
import { sellerAgentContext } from "../src/setup-lib.js";

describe("sellerAgentContext", () => {
  it("never says 'random audit' for a never-audited or always-audited vault, or with no auditBps", () => {
    for (const bps of [undefined, 0, 10000]) expect(sellerAgentContext("Sage Research API", bps)).not.toMatch(/random audit/i);
  });
  it("vault A (auditBps 0): only a complaint sends a batch to court", () => {
    const t = sellerAgentContext("Sage Research API", 0);
    expect(t).toContain("If a buyer complains, a random sample of that batch's answers goes to a Kleros court, and every buyer");
    expect(t).not.toMatch(/audit/i);
  });
  it("vault B (auditBps 10000): every batch is audited", () => {
    expect(sellerAgentContext("Atlas Data API", 10000)).toContain("Every batch is audited: a random sample of its answers goes to a Kleros court, and every buyer");
  });
  it("names the real lottery share only for a vault that has one", () => {
    expect(sellerAgentContext("X", 2500)).toContain("a random audit picks the batch (25% of batches)");
  });
});
