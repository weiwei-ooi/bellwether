// Escrow review R1-R4 regressions on an anvil fork of Arbitrum Sepolia (real escrow, collector, USDC, KlerosCore):
// the keeper must follow disputes it did not record itself, retry Case files without duplicating them, and keep
// settling when another epoch's step fails. Skipped unless ESCROW_FORK_TESTS=1 and ESCROW_FORK_RPC_URL point at a
// fork (no real-network transaction is ever sent: every helper here is fork-only).
//   ESCROW_FORK_TESTS=1 ESCROW_FORK_RPC_URL=http://127.0.0.1:8745 npx vitest run test/keeper.fork.test.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256, toBytes, type Hex } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The court warps fork time by days, while the x402 client, facilitator, seller and buyer policy take "now" from
// Date: before any purchase the test sets Date (only Date, timers stay real) to the fork's block time, so every test
// can share one fork.
const ON = process.env.ESCROW_FORK_TESTS === "1" && !!process.env.ESCROW_FORK_RPC_URL;
// Before any src import: config.ts reads these at load. A fresh state dir, never packages/escrow/state.
if (ON) process.env.ESCROW_STATE_DIR = mkdtempSync(join(tmpdir(), "escrow-keeper-fork-"));
const FAC_PORT = Number(process.env.ESCROW_TEST_FAC_PORT ?? 4141);
const SELLER_PORT = Number(process.env.ESCROW_TEST_SELLER_PORT ?? 4142);

type M = {
  config: typeof import("../src/config.js");
  chain: typeof import("../src/chain.js");
  keys: typeof import("../src/keys.js");
  deploy: typeof import("../src/deploy.js");
  serve: typeof import("../src/serve.js");
  buyer: typeof import("../src/buyer.js");
  keeper: typeof import("../src/keeper.js");
  abi: typeof import("../src/abi.js");
  pi: typeof import("../src/paymentInfo.js");
  pool: typeof import("../../seller/src/pool.js");
};
let m: M;

beforeAll(async () => {
  if (!ON) return;
  m = {
    config: await import("../src/config.js"),
    chain: await import("../src/chain.js"),
    keys: await import("../src/keys.js"),
    deploy: await import("../src/deploy.js"),
    serve: await import("../src/serve.js"),
    buyer: await import("../src/buyer.js"),
    keeper: await import("../src/keeper.js"),
    abi: await import("../src/abi.js"),
    pi: await import("../src/paymentInfo.js"),
    pool: await import("../../seller/src/pool.js"),
  };
}, 60_000);

const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"];
const quiet = (m: string) => {
  if (process.env.ESCROW_TEST_DEBUG) console.log(m);
};

/** Date follows the fork's block time from here on (real timers, so it keeps advancing). */
async function alignClock() {
  const net = m.config.netFromArgs(["", "", "--fork"]);
  const t = (await m.chain.clients(net).pub.getBlock()).timestamp;
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date"], now: Number(t) * 1000, shouldAdvanceTime: true });
}

async function rail(nSales: number) {
  const net = m.config.netFromArgs(["", "", "--fork"]);
  expect(net.isFork).toBe(true);
  const { pub } = m.chain.clients(net);
  const keys = await m.keys.escrowKeys(net, 8);
  for (const a of [keys.keeper, keys.signer, keys.relayer]) await m.chain.setEth(net, a.address, 10n ** 18n);
  for (const b of keys.buyers) {
    await m.chain.setEth(net, b.address, 10n ** 16n);
    await m.chain.setUsdc(net, b.address, 1_000_000n);
  }
  const d = await m.deploy.deployEscrowRail(net, { owner: keys.keeper, seller: keys.seller.address, signer: keys.signer.address, log: quiet });
  const fac = await m.serve.startFacilitator(net, d, keys.relayer, FAC_PORT, quiet);
  // cheatRate 0: every answer is honest, so a working court rules r = 0 and the seller keeps everything.
  const seller = await m.serve.startSeller(net, d, keys.signer, { port: SELLER_PORT, facilitatorUrl: `http://127.0.0.1:${FAC_PORT}`, cheatRate: 0, log: quiet });
  const target = { sellerUrl: `http://127.0.0.1:${SELLER_PORT}`, chainId: net.chainId, vault: d.vault, operator: d.operator, payTo: d.seller, signer: d.signer, price: BigInt(d.price), minHold: BigInt(d.minHold), maxHold: BigInt(d.maxHold) };
  const qs = [...m.pool.loadPool().keys()];
  const buy = async (i: number) => {
    await alignClock();
    return m.buyer.buyEscrowAnswer(keys.buyers[i] as never, target as never, qs[i % qs.length]);
  };
  for (let i = 0; i < nSales; i++) await buy(i);
  const read = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: d.vault, abi: m.abi.vaultAbi, functionName, args } as never) as Promise<T>;
  const bal = (a: string) => pub.readContract({ address: m.config.USDC, abi: m.abi.usdcAbi, functionName: "balanceOf", args: [a as Hex] }) as Promise<bigint>;
  const mkKeeper = (epochs?: (e: bigint) => boolean) =>
    new m.keeper.EscrowKeeper({
      net,
      d,
      keeper: keys.keeper,
      signer: keys.signer,
      store: m.serve.escrowStore(net),
      pool: m.pool.loadPool(),
      log: quiet,
      stubPins: true,
      maxTopUpWei: 10n ** 16n,
      closeEarly: true,
      forkWord: (e) => BigInt(keccak256(toBytes(`keeper-fork-test-${d.vault}-${e}`))),
      forkRuling: ({ record }) => (record && record.mode === "honest" ? 2n : 1n),
      epochs,
      statePath: join(process.env.ESCROW_STATE_DIR!, `keeper-${d.vault}.json`),
    });
  const evidenceFor = async (ids: Set<string>) => {
    const logs = await pub.getContractEvents({ address: m.config.EVIDENCE_MODULE, abi: m.abi.evidenceAbi, eventName: "Evidence", fromBlock: BigInt(d.deployBlock) });
    return (logs as unknown as { args: { _externalDisputeID: bigint } }[]).filter((l) => ids.has(l.args._externalDisputeID.toString())).length;
  };
  const close = () => {
    fac.close();
    seller.server.close();
  };
  return { net, pub, keys, d, read, bal, buy, mkKeeper, evidenceFor, close };
}

type Rail = Awaited<ReturnType<typeof rail>>;
type K = InstanceType<M["keeper"]["EscrowKeeper"]>;

/** Wraps the keeper's own sender: `when(label)` decides whether to fail before the tx, or after it was mined (a
 *  receipt-wait timeout), or to run `first` (a third party's tx) before the keeper's own. */
function inject(k: K, pred: (label: string) => boolean, how: { mode: "before" | "after" | "first"; first?: () => Promise<unknown>; times?: number }) {
  const kk = k as unknown as { send: (a: unknown, c: unknown, s: string, l: string) => Promise<unknown> };
  const real = kk.send;
  let left = how.times ?? 1;
  const hits: string[] = [];
  kk.send = async (acct, call, step, label) => {
    if (left > 0 && pred(label)) {
      left--;
      hits.push(label);
      if (how.mode === "before") throw new Error(`INJECTED: transient failure before ${label}`);
      if (how.mode === "first") await how.first!();
      else {
        await real(acct, call, step, label);
        throw new Error(`INJECTED: receipt wait timed out after ${label} was mined`);
      }
    }
    return real(acct, call, step, label);
  };
  return hits;
}

/** Ticks like the daemon (a thrown tick is logged and the loop goes on), warping 10 min whenever nothing moved. */
async function run(r: Rail, k: K, until: () => Promise<boolean>, max = 150) {
  const errors: string[] = [];
  for (let i = 0; i < max && !(await until()); i++) {
    let t;
    try {
      t = await k.tick();
    } catch (e) {
      errors.push(`threw: ${(e as Error).message}`);
      continue;
    }
    errors.push(...(t.errors ?? []));
    if (t.steps.length === 0 && t.settled === 0) await m.chain.increaseTime(r.net, 600);
  }
  return errors;
}

const allSettled = (k: K) => async () => Object.values(k.state.payments).length > 0 && Object.values(k.state.payments).every((p) => p.state === "Done");

async function expectHonestOutcome(r: Rail, k: K, sellerBefore: bigint, nSales: number) {
  const ep = await r.read<{ status: number; liable: bigint; decided: bigint }>("epochView", [0n]);
  expect(STATUS[ep.status]).toBe("Ruled");
  expect(Number(ep.liable)).toBe(0);
  expect(Number(ep.decided)).toBeGreaterThan(0);
  const slots = await r.read<readonly { filed: boolean; disputeId: bigint }[]>("slotsOf", [0n]);
  const filed = slots.filter((s) => s.filed);
  const rec = k.state.epochs["0"];
  expect(rec.disputes.map((x) => x.disputeId).sort()).toEqual(filed.map((s) => s.disputeId.toString()).sort());
  for (const x of rec.disputes) {
    expect(x.evidenceTx, `Case file for #${x.disputeId}`).toMatch(/^0x[0-9a-f]{64}$/);
    expect(x.ruling).toBe(2);
  }
  // exactly one Case file per dispute: none lost, none duplicated
  expect(await r.evidenceFor(new Set(filed.map((s) => s.disputeId.toString())))).toBe(filed.length);
  expect((await r.bal(r.d.seller)) - sellerBefore).toBe(BigInt(r.d.price) * BigInt(nSales));
}

describe.skipIf(!ON)("escrow keeper on a fork: review R1-R4", () => {
  const opened: Rail[] = [];
  afterEach(() => {
    for (const r of opened.splice(0)) r.close();
    vi.useRealTimers();
  });
  afterAll(() => opened.forEach((r) => r.close()));

  it("R1: a buyer front-runs fileDisputes; the keeper records, files Case files, follows and settles", async () => {
    const r = await rail(4);
    opened.push(r);
    const sellerBefore = await r.bal(r.d.seller);
    const k = r.mkKeeper();
    const send = m.chain.sender(r.net, quiet);
    const hits = inject(k, (l) => l.startsWith("fileDisputes"), {
      mode: "first",
      first: () => send(r.keys.buyers[4], { address: r.d.vault, abi: m.abi.vaultAbi, functionName: "fileDisputes", args: [0n] }, "attack", "buyer fileDisputes"),
    });
    const errors = await run(r, k, allSettled(k));
    expect(hits).toHaveLength(1);
    expect(errors.some((e) => /fileDisputes/.test(e))).toBe(true); // the keeper's own send lost the race
    await expectHonestOutcome(r, k, sellerBefore, 4);
    // the recorded filing tx is the buyer's, from the DisputeFiled log
    const tx = await r.pub.getTransaction({ hash: k.state.epochs["0"].disputes[0].fileTx });
    expect(tx.from.toLowerCase()).toBe(r.keys.buyers[4].address.toLowerCase());
  }, 600_000);

  it("R2: the keeper's fileDisputes is mined but its receipt wait fails; disputes are recovered from DisputeFiled", async () => {
    const r = await rail(4);
    opened.push(r);
    const sellerBefore = await r.bal(r.d.seller);
    const k = r.mkKeeper();
    const hits = inject(k, (l) => l.startsWith("fileDisputes"), { mode: "after" });
    const errors = await run(r, k, allSettled(k));
    expect(hits).toHaveLength(1);
    expect(errors.some((e) => /INJECTED: receipt wait/.test(e))).toBe(true);
    await expectHonestOutcome(r, k, sellerBefore, 4);
  }, 600_000);

  it("R3: a failed Case file is retried; one mined with its receipt lost is found on chain, not sent twice", async () => {
    const r = await rail(4);
    opened.push(r);
    const sellerBefore = await r.bal(r.d.seller);
    const k = r.mkKeeper();
    // inner: a later, different dispute's Case file is mined but its receipt is lost; outer: the first one fails
    const after = inject(k, (l) => l.startsWith("Case file #") && !before.includes(l), { mode: "after" });
    const before: string[] = inject(k, (l) => l.startsWith("Case file #"), { mode: "before" });
    const errors = await run(r, k, allSettled(k));
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(errors.filter((e) => /Case file/.test(e))).toEqual([]); // per-dispute catch: the tick itself never failed
    await expectHonestOutcome(r, k, sellerBefore, 4);
  }, 600_000);

  it("R4: a failing step of epoch 1 does not stop settlement of epoch 0", async () => {
    const r = await rail(4);
    opened.push(r);
    const k1 = r.mkKeeper((e) => e === 0n);
    await k1.tick(); // closes epoch 0 (close early)
    for (let i = 4; i < 7; i++) await r.buy(i);
    // drive epoch 0 to Ruled without settling it
    const kk1 = k1 as unknown as { records: unknown };
    for (let i = 0; i < 150 && (await r.read<{ status: number }>("epochView", [0n])).status < 4; i++) {
      kk1.records = m.serve.escrowStore(r.net).records();
      await k1.scanPayments();
      if ((await k1.driveEpoch(0n)).length === 0) await m.chain.increaseTime(r.net, 600);
    }
    expect(STATUS[(await r.read<{ status: number }>("epochView", [0n])).status]).toBe("Ruled");
    const k2 = r.mkKeeper();
    inject(k2, (l) => / e1$/.test(l), { mode: "before" });
    const t = await k2.tick();
    expect(t.errors.some((e) => /epoch 1: .*INJECTED/.test(e))).toBe(true);
    const e0 = Object.values(k2.state.payments).filter((p) => p.epoch === "0");
    expect(e0).toHaveLength(4);
    for (const p of e0) {
      const [, st] = (await r.pub.readContract({ address: r.d.operator, abi: m.abi.operatorAbi, functionName: "pays", args: [p.hash] } as never)) as readonly [bigint, number];
      expect(m.keeper.PAY_STATE[st]).toBe("Done");
    }
    expect(t.settled).toBe(4);
  }, 600_000);
});

describe.skipIf(ON)("escrow keeper fork regressions", () => {
  it("are skipped without ESCROW_FORK_TESTS=1 and ESCROW_FORK_RPC_URL", () => {
    expect(ON).toBe(false);
  });
});
