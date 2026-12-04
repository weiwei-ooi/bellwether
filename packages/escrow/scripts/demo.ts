// Escrow class demo (spec §10): deploy, serve, buyers pay over x402 auth-capture, keeper drives the court, settle.
//   tsx scripts/demo.ts --fork [--buyers 6]     (anvil fork of Arbitrum Sepolia: ESCROW_FORK_RPC_URL, default :8743)
//   tsx scripts/demo.ts --live                  (refused unless ESCROW_LIVE=go: real transactions need Wei Wei's go)
// Fork run, in order:
//   1. fresh deploy (vault + operator + template 205 + fee pool + VRF consumer via the impersonated sub owner);
//   2. escrow facilitator (4031) and seller (4032) in process; buyers 9200.. pay through the vendored x402 client;
//   3. the signer closes epoch 0 early (n >= k); two more buyers pay into epoch 1 (left alone for the expiry path);
//   4. the keeper runs epoch 0: commit, close, VRF (fork word), sample, disclose, file + Case files, rulings
//      (fork-simulated KlerosCore: 1 for a cheat, 2 for an honest answer), finalize, settleBatch;
//   5. time passes beyond epoch 1's authorizationExpiry: buyer A reclaims from the escrow on its own (no Bellwether
//      component), the keeper settles buyer B (expired: full void);
//   6. report: state/fork-escrow-report.json and data/escrow-report-fork.json.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { decodeEventLog, getAddress, keccak256, parseAbi, toBytes, toEventSelector, type Address, type Hex } from "viem";
import { loadPool } from "../../seller/src/pool.js";
import { escrowAbi, usdcAbi } from "../src/abi.js";
import { buyEscrowAnswer, saveBuyerRecord, type EscrowReceiptRecord, type EscrowTarget } from "../src/buyer.js";
import { clients, fmtUsdc, gasRows, gasLogPath, increaseTime, sender, setEth, setUsdc } from "../src/chain.js";
import { arg, buyersDir, deploymentPath, ESCROW, ESCROW_PKG_DIR, netFromArgs, PORTS, reportPath, sellerDataDir, statePath, USDC, writeJson } from "../src/config.js";
import { deployEscrowRail } from "../src/deploy.js";
import { EscrowKeeper } from "../src/keeper.js";
import { escrowKeys } from "../src/keys.js";
import { fromJson } from "../src/paymentInfo.js";
import { escrowStore, startFacilitator, startSeller } from "../src/serve.js";

const net = netFromArgs();
if (!net.isFork && process.env.ESCROW_LIVE !== "go") {
  console.error("live escrow class refused: set ESCROW_LIVE=go only after Wei Wei's go (spec §11). Nothing was sent.");
  process.exit(2);
}
if (!net.isFork) {
  console.error("live mode: run the steps by hand (spec §11): deploy, src/serve.ts --live, buyers, src/keeper.ts --live. This script automates the fork rehearsal only.");
  process.exit(2);
}

const nBuyers = Number(arg("buyers") ?? 6);
const log = (m: string) => console.log(m);
const { pub } = clients(net);
const send = sender(net, log);

// ---------------------------------------------------------------- 0. fork sanity + fresh state
const client = String(await pub.request({ method: "web3_clientVersion" as never }));
if (!/anvil/i.test(client)) throw new Error(`--fork needs an anvil fork; ${net.rpcUrl} is ${client}`);
if ((await pub.getChainId()) !== net.chainId) throw new Error("fork chain id is not Arbitrum Sepolia");
const skew = Number((await pub.getBlock()).timestamp) - Math.floor(Date.now() / 1000);
if (Math.abs(skew) > 600) throw new Error(`fork clock is ${skew}s off wall time: x402 deadlines are wall-clock; start a fresh fork`);
for (const p of [deploymentPath(net), statePath(net), reportPath(net), gasLogPath(net), sellerDataDir(net), buyersDir(net)]) rmSync(p, { recursive: true, force: true });

const keys = await escrowKeys(net, nBuyers + 2);
for (const a of [keys.keeper, keys.signer, keys.relayer]) await setEth(net, a.address, 10n ** 18n);
for (const b of keys.buyers) {
  await setEth(net, b.address, 10n ** 16n); // gas for buyer A's own reclaim only; paying is gasless
  await setUsdc(net, b.address, 1_000_000n);
}
log(`fork ${net.rpcUrl} (${client}), keeper ${keys.keeper.address}, signer ${keys.signer.address}, payout ${keys.seller.address}, relayer ${keys.relayer.address}`);

// ---------------------------------------------------------------- 1. deploy
const d = await deployEscrowRail(net, { owner: keys.keeper, seller: keys.seller.address, signer: keys.signer.address, log });

// ---------------------------------------------------------------- 2. serve + pay
const servers: Server[] = [];
servers.push(await startFacilitator(net, d, keys.relayer, PORTS.facilitator, (m) => log(`  [facilitator] ${m}`)));
// About half cheats, as the class E plan (spec §10.2); the draw is per payment hash, so r varies run to run.
const seller = await startSeller(net, d, keys.signer, { port: PORTS.seller, facilitatorUrl: `http://127.0.0.1:${PORTS.facilitator}`, cheatRate: Number(process.env.CHEAT_RATE ?? 0.5), log: (m) => log(`  [seller] ${m}`) });
servers.push(seller.server);
const target: EscrowTarget = {
  sellerUrl: `http://127.0.0.1:${PORTS.seller}`,
  chainId: net.chainId,
  vault: d.vault,
  operator: d.operator,
  payTo: d.seller,
  signer: d.signer,
  price: BigInt(d.price),
  minHold: BigInt(d.minHold),
  maxHold: BigInt(d.maxHold),
};
const questions = [...loadPool().keys()];
const bal = async (a: Address) => pub.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [a] });
const snapshot = async (label: string) => {
  const s = { label, tokenStore: await bal(d.tokenStore), seller: await bal(d.seller), vault: await bal(d.vault), operator: await bal(d.operator), buyers: await Promise.all(keys.buyers.map((b) => bal(b.address))) };
  log(`  [${label}] TokenStore ${fmtUsdc(s.tokenStore)}, seller ${fmtUsdc(s.seller)}, vault ${fmtUsdc(s.vault)}, operator ${fmtUsdc(s.operator)}`);
  return s;
};
const before = await snapshot("before");

const buy = async (i: number): Promise<EscrowReceiptRecord> => {
  const r = await buyEscrowAnswer(keys.buyers[i] as never, target, questions[i % questions.length]);
  saveBuyerRecord(buyersDir(net), r);
  log(`  buyer ${i} ${keys.buyers[i].address}: paid ${r.paymentHash.slice(0, 12)}.. authorize ${r.authorizeTx}`);
  return r;
};
const phase1: EscrowReceiptRecord[] = [];
for (let i = 0; i < nBuyers; i++) phase1.push(await buy(i));
const held1 = await snapshot("after payments");

const keeper = new EscrowKeeper({
  net,
  d,
  keeper: keys.keeper,
  signer: keys.signer,
  store: escrowStore(net),
  pool: loadPool(),
  log,
  stubPins: true,
  maxTopUpWei: 10n ** 16n,
  closeEarly: true,
  forkWord: (e) => BigInt(keccak256(toBytes(`bellwether-escrow-fork-word-${e}`))),
  forkRuling: ({ record }) => (record && record.mode === "honest" ? 2n : 1n),
  epochs: (e) => e === 0n,
});
// 3. close epoch 0 now (commit + close by the signer), then two buyers pay into epoch 1 before any time passes.
// The keeper isolates step failures (escrow review R4) and reports them in `errors`; the acceptance gate wants none.
const strict = (r: Awaited<ReturnType<typeof keeper.tick>>) => {
  if (r.errors.length) throw new Error(`keeper tick errors: ${r.errors.join(" | ")}`);
  return r;
};
strict(await keeper.tick());
const phase2 = [await buy(nBuyers), await buy(nBuyers + 1)];

// ---------------------------------------------------------------- 4. keeper drives epoch 0 (fork time warps)
const epoch0 = () => Object.values(keeper.state.payments).filter((p) => p.epoch === "0");
let warped = 0;
for (let i = 0; i < 80 && !(epoch0().length === nBuyers && epoch0().every((p) => p.state !== "Held")); i++) {
  const r = strict(await keeper.tick());
  if (r.steps.length === 0 && r.settled === 0) {
    await increaseTime(net, 600);
    warped += 600;
  }
}
if (!epoch0().every((p) => p.state !== "Held")) throw new Error(`epoch 0 not settled: ${keeper.state.epochs["0"]?.lastStep}`);
const settled1 = await snapshot("epoch 0 settled");

// ---------------------------------------------------------------- 5. expiry: buyer A reclaims alone, B is voided by settle
const [recA, recB] = phase2;
const expiry = Math.max(...phase2.map((r) => r.paymentInfo.authorizationExpiry));
const now = Number((await pub.getBlock()).timestamp);
await increaseTime(net, expiry - now + 1);
warped += expiry - now + 1;
const buyerA = keys.buyers[nBuyers];
const reclaim = await send(buyerA, { address: ESCROW, abi: escrowAbi, functionName: "reclaim", args: [fromJson(recA.paymentInfo)] }, "reclaim", "buyer A reclaim (escrow, no Bellwether call)");
await keeper.scanPayments();
const s2 = await keeper.settleReady();
const final = await snapshot("after expiry");
for (const s of servers) s.close();

// ---------------------------------------------------------------- 6. report
const transfer = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const TRANSFER_TOPIC = toEventSelector(transfer[0]);
const moves = async (tx: Hex) => {
  const r = await pub.getTransactionReceipt({ hash: tx });
  return r.logs
    .filter((l) => l.address.toLowerCase() === USDC.toLowerCase() && l.topics[0] === TRANSFER_TOPIC)
    .map((l) => decodeEventLog({ abi: transfer, data: l.data, topics: l.topics }))
    .map((e) => ({ from: getAddress(e.args.from), to: getAddress(e.args.to), value: e.args.value.toString() }));
};
const recs = escrowStore(net).records();
const modeOf = (payer: Address, h: Hex) => recs.find((r) => r.from.toLowerCase() === payer.toLowerCase() && r.nonce.toLowerCase() === h.toLowerCase());
const payments = [];
for (const p of Object.values(keeper.state.payments)) {
  const ar = await pub.getTransactionReceipt({ hash: p.authorizeTx });
  const st = modeOf(p.payer, p.hash);
  payments.push({
    payer: p.payer,
    paymentHash: p.hash,
    epoch: p.epoch,
    mode: st?.mode,
    cheatKind: st?.cheatKind,
    state: p.state,
    captured: p.captured,
    voided: p.voided,
    authorizeTx: p.authorizeTx,
    authorizeGas: ar.gasUsed.toString(),
    authorizeMoves: await moves(p.authorizeTx),
    settleTx: p.settleTx,
    // the refund Transfer TokenStore -> this buyer inside the (batch) settle tx; captures go TokenStore -> seller
    refundTransfer: p.settleTx ? ((await moves(p.settleTx)).find((m) => m.from === d.tokenStore && m.to === p.payer) ?? null) : null,
  });
}
const gas = gasRows(net);
const rec0 = keeper.state.epochs["0"];
const report = {
  v: 1,
  rail: "escrow",
  network: net.name,
  generatedAt: new Date().toISOString(),
  credits: "Kleros x402 escrow deployment and auth-capture patch by Diogo (kleros-x402); escrow contracts: Coinbase commerce-payments v1.1 (AuthCaptureEscrow, ERC3009PaymentCollector)",
  note: "Fork rehearsal: VRF word and KlerosCore rulings are fork-simulated (ruling 1 for a cheat, 2 for an honest answer); Case file CIDs are stubs. Keys are the public anvil test mnemonic at the reserved escrow HD indices.",
  deployment: d,
  outcome: rec0.outcome,
  disputes: rec0.disputes,
  timeWarpedSeconds: warped,
  balances: { before, afterPayments: held1, afterEpoch0: settled1, afterExpiry: final },
  invariants: {
    usdcInVaultOrOperator: (final.vault + final.operator).toString(),
    tokenStoreAfter: final.tokenStore.toString(),
    sellerGot: (final.seller - before.seller).toString(),
  },
  expiry: { reclaimTx: reclaim.transactionHash, reclaimMoves: await moves(reclaim.transactionHash), reclaimedBy: buyerA.address, settledAfterExpiry: s2 },
  payments,
  keeperTxs: rec0.txs,
  settleTxs: await Promise.all([...new Set(payments.map((p) => p.settleTx).filter((t): t is Hex => !!t))].map(async (tx) => ({ tx, tokenStoreTransfers: (await moves(tx)).filter((m) => m.from === d.tokenStore) }))),
  gas: gas.map((g) => ({ step: g.step, label: g.label, gasUsed: g.gasUsed })),
};
writeJson(reportPath(net), report);
const dataDir = join(ESCROW_PKG_DIR, "data");
if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
writeJson(join(dataDir, "escrow-report-fork.json"), report);

// ---------------------------------------------------------------- checks (the demo fails loudly if any is off)
const price = BigInt(d.price);
const [liable, decided] = [BigInt(rec0.outcome!.liable), BigInt(rec0.outcome!.decided)];
const refund = (price * liable) / decided;
const bad: string[] = [];
if (final.vault !== 0n || final.operator !== 0n) bad.push("USDC in a Bellwether contract");
if (final.tokenStore !== 0n) bad.push(`TokenStore still holds ${final.tokenStore}`);
if (held1.tokenStore - before.tokenStore !== price * BigInt(nBuyers)) bad.push("TokenStore did not receive every payment");
if (held1.seller !== before.seller) bad.push("seller was paid before the court");
if (final.seller - before.seller !== (price - refund) * BigInt(nBuyers)) bad.push("seller total != (price - refund) x n");
for (const p of payments.filter((x) => x.epoch === "0")) {
  if (p.captured !== (price - refund).toString() || p.voided !== refund.toString()) bad.push(`payment ${p.paymentHash}: ${p.captured}/${p.voided}`);
  if (refund > 0n && p.refundTransfer?.value !== refund.toString()) bad.push(`payment ${p.paymentHash}: no TokenStore -> buyer refund Transfer`);
}
const pB = keeper.state.payments[recB.paymentHash];
if (pB?.voided !== price.toString() || pB.captured !== "0") bad.push("expired payment B was not fully voided");
log(`\nescrow demo (${net.name}): r = ${liable}/${decided}; per sale capture ${fmtUsdc(price - refund)}, refund ${fmtUsdc(refund)}; report ${reportPath(net)}`);
if (bad.length) {
  console.error(`FAILED:\n  ${bad.join("\n  ")}`);
  process.exit(1);
}
log("all checks passed");
process.exit(0);
