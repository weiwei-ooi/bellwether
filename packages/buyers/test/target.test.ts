// --deployments: a fork rehearsal buys from the live vaults (deployments/arbitrumSepolia.json), like the facilitator,
// seller and keeper; a real network can only use its own deployments.
import { afterEach, describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { loadDeployments, NETWORKS } from "../../ops/lib/config.js";
import { deploymentsFromArgs, targetFromArgs } from "../src/target.js";

const argv = process.argv;
afterEach(() => {
  process.argv = argv;
});
const withArgs = (...a: string[]) => {
  process.argv = ["node", "script", ...a];
};

describe("deploymentsFromArgs / targetFromArgs", () => {
  it("defaults to the network's own deployments", () => {
    withArgs();
    expect(deploymentsFromArgs(NETWORKS.fork).name).toBe("fork");
  });
  it("fork + --deployments arbitrumSepolia targets the live vault A", () => {
    withArgs("--deployments", "arbitrumSepolia", "--vault", "A", "--seller", "http://127.0.0.1:1");
    const t = targetFromArgs(NETWORKS.fork);
    const live = loadDeployments(NETWORKS.arbitrumSepolia).vaults.A!;
    expect(t.vault).toBe(getAddress(live.address));
    expect(t.signer).toBe(getAddress(live.signer));
    expect(t.network).toBe("fork");
    expect(t.sellerUrl).toBe("http://127.0.0.1:1");
  });
  it("a real network refuses another network's deployments", () => {
    withArgs("--deployments", "fork");
    expect(() => deploymentsFromArgs(NETWORKS.arbitrumSepolia)).toThrow(/own deployments/);
  });
  it("refuses an unknown deployments name", () => {
    withArgs("--deployments", "mainnet");
    expect(() => deploymentsFromArgs(NETWORKS.fork)).toThrow(/unknown --deployments/);
  });
});
