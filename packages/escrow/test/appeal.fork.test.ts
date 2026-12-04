// Audit round 2 (appeal override, ops/lib/appeal.ts) on an anvil fork of Arbitrum Sepolia: the REAL KlerosCore and
// DisputeKitClassic. A court-8 dispute is created and its 3 drawn jurors vote 2 (impersonated); in the appeal period
// an outsider funds only choice 1. Without a defence the ruling would become 1 (overridden) for free. The escrow
// keeper's followKleros must fund choice 2, which forces a real new round instead. Skipped unless
// ESCROW_FORK_TESTS=1 and ESCROW_FORK_RPC_URL point at a fork (fork-only helpers; nothing real is sent).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256, parseAbi, toBytes, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

const ON = process.env.ESCROW_FORK_TESTS === "1" && !!process.env.ESCROW_FORK_RPC_URL;
if (ON) process.env.ESCROW_STATE_DIR = mkdtempSync(join(tmpdir(), "escrow-appeal-fork-"));

const coreX = parseAbi([
  "function createDispute(uint256 choices, bytes extra) payable returns (uint256)",
  "function arbitrationCost(bytes extra) view returns (uint256)",
  "function passPeriod(uint256 id)",
  "function draw(uint256 id, uint256 iterations)",
  "function appealCost(uint256 id) view returns (uint256)",
  "function appealPeriod(uint256 id) view returns (uint256 start, uint256 end)",
  "function currentRuling(uint256 id) view returns (uint256 ruling, bool tied, bool overridden)",
  "function disputes(uint256 id) view returns (uint96, address, uint8 period, bool ruled, uint256 lastPeriodChange)",
  "function sortitionModule() view returns (address)",
  "function getNumberOfRounds(uint256 id) view returns (uint256)",
]);
const smX = parseAbi(["function passPhase()", "function phase() view returns (uint8)", "function minStakingTime() view returns (uint256)", "function lastPhaseChange() view returns (uint256)", "function rng() view returns (address)"]);
const rngX = parseAbi(["function lastRequestId() view returns (uint256)", "function s_vrfCoordinator() view returns (address)", "function rawFulfillRandomWords(uint256 requestId, uint256[] words)"]);
const dkX = parseAbi([
  "function castCommit(uint256 id, uint256[] voteIDs, bytes32 commit)",
  "function castVote(uint256 id, uint256[] voteIDs, uint256 choice, uint256 salt, string just)",
  "function hashVote(uint256 choice, uint256 salt, string just) view returns (bytes32)",
  "function fundAppeal(uint256 id, uint256 choice) payable",
  "function getVoteInfo(uint256 id, uint256 round, uint256 voteID) view returns (address account, bytes32 commit, uint256 choice, bool voted)",
  "function getFundedChoices(uint256 id) view returns (uint256[])",
]);
const DK = "0x0c38f115D001d3b5bBec5e8D44f78C7B61A27D94" as Address;

describe.skipIf(!ON)("appeal override on a fork (real KlerosCore + DisputeKitClassic)", () => {
  it("the escrow keeper funds the jurors' ruling when an outsider funds only the other choice", async () => {
    const config = await import("../src/config.js");
    const chain = await import("../src/chain.js");
    const { EscrowKeeper } = await import("../src/keeper.js");
    const net = config.netFromArgs(["", "", "--fork"]);
    const { pub } = chain.clients(net);
    const send = chain.sender(net, () => undefined);
    const CORE = config.KLEROS_CORE;
    await chain.installArbSysStub(net);
    const creator = "0x00000000000000000000000000000000c0ffee01" as Address;
    const outsider = "0x00000000000000000000000000000000bad00002" as Address;
    const cost = await pub.readContract({ address: CORE, abi: coreX, functionName: "arbitrationCost", args: [config.ARBITRATOR_EXTRA_DATA] });
    const before = await pub.readContract({ address: CORE, abi: parseAbi(["function disputes(uint256) view returns (uint96, address, uint8, bool, uint256)"]), functionName: "disputes", args: [0n] }).catch(() => null);
    expect(before).not.toBeNull();
    // 1. a court-8 dispute (3 jurors), created by an EOA standing in for the vault
    const { result: id } = await chain.asImpersonated(net, creator, async (a) => {
      const sim = await pub.simulateContract({ address: CORE, abi: coreX, functionName: "createDispute", args: [2n, config.ARBITRATOR_EXTRA_DATA], value: cost, account: a });
      await send(a, { address: CORE, abi: coreX, functionName: "createDispute", args: [2n, config.ARBITRATOR_EXTRA_DATA], value: cost }, "fork-only", "createDispute");
      return { result: sim.result };
    });
    // 2. sortition: staking -> generating -> (word) -> drawing, then draw
    const SM = await pub.readContract({ address: CORE, abi: coreX, functionName: "sortitionModule" });
    const anyone = "0x00000000000000000000000000000000a11ce003" as Address;
    const call = (address: Address, abi: never, functionName: string, args: unknown[] = []) => chain.asImpersonated(net, anyone, (a) => send(a, { address, abi, functionName, args }, "fork-only", functionName));
    if ((await pub.readContract({ address: SM, abi: smX, functionName: "phase" })) === 0) {
      const [lpc, mst] = await Promise.all([pub.readContract({ address: SM, abi: smX, functionName: "lastPhaseChange" }), pub.readContract({ address: SM, abi: smX, functionName: "minStakingTime" })]);
      const now = (await pub.getBlock()).timestamp;
      if (lpc + mst + 1n > now) await chain.increaseTime(net, Number(lpc + mst + 1n - now));
      await call(SM, smX as never, "passPhase");
    }
    if ((await pub.readContract({ address: SM, abi: smX, functionName: "phase" })) === 1) {
      const rng = await pub.readContract({ address: SM, abi: smX, functionName: "rng" });
      await chain.anvil(net, "anvil_mine", ["0x20"]);
      const [coord, req] = await Promise.all([pub.readContract({ address: rng, abi: rngX, functionName: "s_vrfCoordinator" }), pub.readContract({ address: rng, abi: rngX, functionName: "lastRequestId" })]);
      await chain.asImpersonated(net, coord, (a) => send(a, { address: rng, abi: rngX, functionName: "rawFulfillRandomWords", args: [req, [BigInt(keccak256(toBytes("appeal-fork-word")))]] }, "fork-only", "fork: RNG word"));
      await call(SM, smX as never, "passPhase");
    }
    expect(await pub.readContract({ address: SM, abi: smX, functionName: "phase" })).toBe(2);
    await call(CORE, coreX as never, "draw", [id, 50n]);
    // 3. evidence -> commit; all 3 jurors commit and reveal 2 (the honest answer)
    await chain.increaseTime(net, 7 * 86_400);
    await call(CORE, coreX as never, "passPeriod", [id]);
    for (let v = 0n; v < 3n; v++) {
      const [juror] = await pub.readContract({ address: DK, abi: dkX, functionName: "getVoteInfo", args: [id, 0n, v] });
      const c = await pub.readContract({ address: DK, abi: dkX, functionName: "hashVote", args: [2n, 1000n + v, ""] });
      await chain.asImpersonated(net, juror, (a) => send(a, { address: DK, abi: dkX, functionName: "castCommit", args: [id, [v], c as Hex] }, "fork-only", "castCommit"));
    }
    await call(CORE, coreX as never, "passPeriod", [id]);
    for (let v = 0n; v < 3n; v++) {
      const [juror] = await pub.readContract({ address: DK, abi: dkX, functionName: "getVoteInfo", args: [id, 0n, v] });
      await chain.asImpersonated(net, juror, (a) => send(a, { address: DK, abi: dkX, functionName: "castVote", args: [id, [v], 2n, 1000n + v, ""] }, "fork-only", "castVote"));
    }
    await call(CORE, coreX as never, "passPeriod", [id]); // vote -> appeal
    expect((await pub.readContract({ address: CORE, abi: coreX, functionName: "currentRuling", args: [id] }))[0]).toBe(2n);
    // 4. the outsider funds ONLY choice 1 (appealCost x 3)
    const ac = await pub.readContract({ address: CORE, abi: coreX, functionName: "appealCost", args: [id] });
    await chain.setEth(net, outsider, 10n ** 18n);
    await chain.asImpersonated(net, outsider, (a) => send(a, { address: DK, abi: dkX, functionName: "fundAppeal", args: [id, 1n], value: ac * 3n }, "fork-only", "outsider fundAppeal(1)"));
    expect(await pub.readContract({ address: DK, abi: dkX, functionName: "getFundedChoices", args: [id] })).toEqual([1n]);
    // 5. the escrow keeper's next follow funds choice 2 from its key
    const keeperAddr = "0x00000000000000000000000000000000beef0004" as Address;
    await chain.setEth(net, keeperAddr, 10n ** 18n);
    await chain.anvil(net, "anvil_impersonateAccount", [keeperAddr]);
    const k = new EscrowKeeper({
      net,
      d: { vault: creator, operator: anyone, deployBlock: "0" } as never,
      keeper: { address: keeperAddr, type: "json-rpc" } as never,
      signer: { address: keeperAddr, type: "json-rpc" } as never,
      store: { records: () => [] } as never,
      pool: new Map(),
      log: () => undefined,
      stubPins: true,
      maxTopUpWei: 0n,
      statePath: join(process.env.ESCROW_STATE_DIR!, "appeal-keeper.json"),
    });
    const rec = { pins: {}, disputes: [{ disputeId: id.toString() }], txs: [] as { what: string; tx: Hex }[] };
    const moved = await (k as unknown as { followKleros: (i: bigint, r: unknown) => Promise<boolean> }).followKleros(id, rec);
    expect(moved).toBe(true);
    expect(rec.txs.map((t) => t.what)).toContain(`fundAppeal #${id} (defence)`);
    // both sides funded: a real appeal round was created; no free override is possible
    expect(await pub.readContract({ address: CORE, abi: coreX, functionName: "getNumberOfRounds", args: [id] })).toBe(2n);
    const [, , , , lpc] = await pub.readContract({ address: CORE, abi: coreX, functionName: "disputes", args: [id] });
    const [, , period] = await pub.readContract({ address: CORE, abi: coreX, functionName: "disputes", args: [id] });
    expect(period).toBe(0); // the new round starts at evidence
    expect(lpc).toBeGreaterThan(0n);
    expect((await pub.readContract({ address: CORE, abi: coreX, functionName: "currentRuling", args: [id] }))[2]).toBe(false);
  }, 600_000);
});

describe.skipIf(ON)("appeal override fork test", () => {
  it("is skipped without ESCROW_FORK_TESTS=1 and ESCROW_FORK_RPC_URL", () => expect(ON).toBe(false));
});
