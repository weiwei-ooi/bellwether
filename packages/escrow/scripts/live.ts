// Operator commands for one live escrow class (the run: docs/showcase.md, escrow rail section). Every command also runs on a fork.
//   tsx scripts/live.ts preflight     --live|--fork [--buyers 9]          read-only: keys, balances, fees, VRF sub, budget
//   tsx scripts/live.ts fund          --live|--fork [--buyers 9] [--send] DEPLOYER -> keeper/signer/relayer ETH, buyers USDC
//                                     [--keys-only]                       ETH top-up of the three keys only (no buyer USDC)
//                                     a buyer that has already paid (a buyer record, a keeper payment or an EscrowSale) is never re-funded
//   tsx scripts/live.ts add-consumer  --live|--fork                       DEPLOYER (VRF sub owner) adds the escrow vault
//   tsx scripts/live.ts buy           --live|--fork [--from 0] [--count 9] buyers pay the running escrow seller over x402
//   tsx scripts/live.ts report        --live|--fork                       read-only report + checks (exit 1 if one fails)
//   tsx scripts/live.ts withdraw-fees --live|--fork [--to <addr>]         owner returns the fee pool's leftover
// Sending commands on the real network are refused unless ESCROW_LIVE=go (Wei Wei's go, spec §11), and refused
// inside class D's window (Sat 5 Dec 12:00-15:30 UTC) so nothing here shares a block range or a key with class D.
// DEPLOYER is read by packages/ops/lib/keys.ts (address only leaves it); on a fork a test-mnemonic stand-in is used.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { decodeEventLog, formatEther, getAddress, parseAbi, parseEther, toEventSelector, type Account, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { loadPool } from "../../seller/src/pool.js";
import { coreAbi, escrowAbi, usdcAbi, vaultAbi, vrfCoordinatorAbi } from "../src/abi.js";
import { buyEscrowAnswer, saveBuyerRecord, type EscrowTarget } from "../src/buyer.js";
import { asImpersonated, clients, fmtUsdc, gasRows, logGas, revertReason, sender, setEth, setUsdc } from "../src/chain.js";
import {
  arg,
  ARBITRATOR_EXTRA_DATA,
  buyersDir,
  COLLECTOR,
  deployJournalPath,
  deploymentPath,
  ESCROW,
  ESCROW_PKG_DIR,
  KLEROS_CORE,
  loadDeployment,
  netFromArgs,
  PORTS,
  readJson,
  reportPath,
  statePath,
  USDC,
  VRF_COORDINATOR,
  writeJson,
  type EscrowDeployment,
} from "../src/config.js";
import { CLASS_E, exactRailRefs } from "../src/deploy.js";
import type { KeeperState } from "../src/keeper.js";
import { escrowKeys, TEST_MNEMONIC } from "../src/keys.js";
import { inClassDWindow, liveSendRefusal } from "../src/liveGuard.js";
import { appealChecks, balanceChecks, coverageChecks, outsiderEpochNote, paymentChecks, planFund } from "../src/liveChecks.js";
import { indexEpoch } from "../../keeper/src/store.js";
import type { SaleView } from "../../ops/lib/lifecycle.js";
import { coreAppealAbi } from "../../ops/lib/appeal.js";

const cmd = process.argv[2];
const net = netFromArgs();
const log = (m: string) => console.log(m);
const { pub, wallet } = clients(net);
const send = sender(net, log);
const nBuyers = Number(arg("buyers") ?? 9);
/** Every real-network send goes through this (src/liveGuard.ts, unit-tested). */
function mustMaySend(what: string) {
  const why = liveSendRefusal(net, what);
  if (why) {
    console.error(why);
    process.exit(2);
  }
}

async function deployer(): Promise<Account & { address: Address }> {
  if (net.isFork) {
    const a = mnemonicToAccount(TEST_MNEMONIC, { addressIndex: 9099 }); // fork stand-in for DEPLOYER
    if ((await pub.getBalance({ address: a.address })) < parseEther("0.1")) await setEth(net, a.address, parseEther("1"));
    const u = await pub.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [a.address] });
    if (u < 10_000_000n) await setUsdc(net, a.address, 10_000_000n);
    return a;
  }
  const { account } = await import("../../ops/lib/keys.js");
  return account("DEPLOYER_PK");
}

const usdcOf = (a: Address) => pub.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [a] });
const eth4 = (w: bigint) => Number(formatEther(w)).toFixed(6);
/** Budget per key from data/escrow-live-estimate.json (scripts/estimate-live.ts), with floors. */
function budget() {
  const est = readJson<{ perKey?: Record<string, { budgetEth?: string }>; live?: { arbitrationCostWei: string } } | null>(join(ESCROW_PKG_DIR, "data", "escrow-live-estimate.json"), null);
  const b = (k: string, floor: string) => {
    const v = est?.perKey?.[k]?.budgetEth;
    const w = v ? parseEther(v) : 0n;
    const f = parseEther(floor);
    return w > f ? w : f;
  };
  return { keeper: b("keeper", "0.006"), signer: b("signer", "0.0005"), relayer: b("relayer", "0.001"), source: est ? "data/escrow-live-estimate.json" : "floors (no estimate file)" };
}

// ---------------------------------------------------------------- preflight (read-only)
async function preflight() {
  const k = await escrowKeys(net, nBuyers);
  const dep = await deployer();
  const [block, gasPrice, cost] = await Promise.all([pub.getBlock(), pub.getGasPrice(), pub.readContract({ address: KLEROS_CORE, abi: coreAbi, functionName: "arbitrationCost", args: [ARBITRATOR_EXTRA_DATA] })]);
  log(`${net.name} block ${block.number} at ${new Date(Number(block.timestamp) * 1000).toISOString()}; gas price ${gasPrice} wei; arbitrationCost(court 8, 3 jurors) ${formatEther(cost)} ETH`);
  log(`class D window (Sat 12:00-15:30 UTC): ${inClassDWindow(Date.now()) ? "NOW - sending commands refuse" : "not now"}`);
  for (const [n, a] of [["AuthCaptureEscrow", ESCROW], ["ERC3009PaymentCollector", COLLECTOR], ["KlerosCore", KLEROS_CORE], ["USDC", USDC], ["VRF coordinator", VRF_COORDINATOR]] as const) {
    const code = await pub.getCode({ address: a });
    log(`  ${n.padEnd(24)} ${a} code ${code ? `${(code.length - 2) / 2} B` : "MISSING"}`);
  }
  const b = budget();
  const row = async (name: string, a: Address, need?: bigint, needUsdc?: bigint) => {
    const [e, u, n] = await Promise.all([pub.getBalance({ address: a }), usdcOf(a), pub.getTransactionCount({ address: a })]);
    const short = [need !== undefined && e < need ? `needs ${eth4(need - e)} ETH` : "", needUsdc !== undefined && u < needUsdc ? `needs ${fmtUsdc(needUsdc - u)}` : ""].filter(Boolean).join(", ");
    log(`  ${name.padEnd(16)} ${a}  ${eth4(e)} ETH  ${fmtUsdc(u)}  nonce ${n}${short ? `  <- ${short}` : ""}`);
    return { name, address: a, eth: e, usdc: u, nonce: n };
  };
  log(`keys (budget from ${b.source}):`);
  const rows = [
    await row("DEPLOYER", dep.address),
    await row("keeper 9100", k.keeper.address, b.keeper),
    await row("payout 9101", k.seller.address),
    await row("signer 9102", k.signer.address, b.signer),
    await row("relayer 9103", k.relayer.address, b.relayer),
  ];
  for (let i = 0; i < k.buyers.length; i++) rows.push(await row(`buyer ${9200 + i}`, k.buyers[i].address, undefined, CLASS_E.price));
  const { vrfSubId } = exactRailRefs();
  const [subBal, subNative, reqCount, subOwner, consumers] = await pub.readContract({ address: VRF_COORDINATOR, abi: vrfCoordinatorAbi, functionName: "getSubscription", args: [vrfSubId] });
  log(`VRF sub ${vrfSubId.toString().slice(0, 12)}..: owner ${subOwner}${getAddress(subOwner) === dep.address ? " (DEPLOYER)" : net.isFork ? " (fork: impersonated by add-consumer)" : " (NOT DEPLOYER)"}, native ${formatEther(subNative)} ETH, LINK ${subBal}, requests ${reqCount}, consumers ${consumers.length}`);
  const d = readJson<EscrowDeployment | null>(deploymentPath(net), null);
  if (d) {
    const [epoch, feePool, vEth] = await Promise.all([pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "currentEpoch" } as never) as Promise<bigint>, pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "feePool" } as never) as Promise<bigint>, pub.getBalance({ address: d.vault })]);
    log(`deployment: vault ${d.vault}, operator ${d.operator}, TokenStore ${d.tokenStore}; currentEpoch ${epoch}, feePool ${formatEther(feePool)} ETH (vault ETH ${formatEther(vEth)}), VRF consumer ${consumers.some((c) => getAddress(c) === d.vault) ? "yes" : "NO"}`);
  } else if (existsSync(deployJournalPath(net))) log(`deployment: PARTIAL (a deploy stopped half way: ${deployJournalPath(net)}). Do not deploy again: finish it with deploy.ts --resume`);
  else log("deployment: none yet");
  const total = b.keeper + b.signer + b.relayer;
  log(`fund plan: keeper ${eth4(b.keeper)} + signer ${eth4(b.signer)} + relayer ${eth4(b.relayer)} = ${eth4(total)} ETH, buyers ${nBuyers} x ${fmtUsdc(CLASS_E.price)}; DEPLOYER has ${eth4(rows[0].eth)} ETH, ${fmtUsdc(rows[0].usdc)}`);
}

// ---------------------------------------------------------------- fund (DEPLOYER -> escrow keys; top-up only)
async function fund() {
  const doSend = process.argv.includes("--send");
  if (doSend) mustMaySend("fund");
  const k = await escrowKeys(net, nBuyers);
  const dep = await deployer();
  const b = budget();
  const keysOnly = process.argv.includes("--keys-only");
  // Audit round 2: a buyer that already paid is never re-funded (that would re-arm it for a second buy).
  const paid = await paidBuyers();
  const keys = [];
  for (const [n, a, want] of [["keeper 9100", k.keeper.address, b.keeper], ["signer 9102", k.signer.address, b.signer], ["relayer 9103", k.relayer.address, b.relayer]] as const)
    keys.push({ what: n, address: a, eth: await pub.getBalance({ address: a }), want });
  const buyers = [];
  for (let i = 0; i < k.buyers.length; i++) buyers.push({ what: `buyer ${9200 + i}`, address: k.buyers[i].address, usdc: await usdcOf(k.buyers[i].address), paid: paid.has(k.buyers[i].address.toLowerCase()) });
  const { plan, skipped } = planFund({ keys, buyers, price: CLASS_E.price, keysOnly });
  for (const x of skipped) log(`  skip ${x}`);
  const ethTotal = plan.reduce((s, p) => s + (p.eth ?? 0n), 0n);
  const usdcTotal = plan.reduce((s, p) => s + (p.usdc ?? 0n), 0n);
  log(`fund from DEPLOYER ${dep.address}: ${plan.length} transfers, ${formatEther(ethTotal)} ETH and ${fmtUsdc(usdcTotal)}`);
  for (const p of plan) log(`  ${p.what.padEnd(12)} ${p.to}  ${p.eth ? `${formatEther(p.eth)} ETH` : fmtUsdc(p.usdc!)}`);
  if (!doSend) return log("dry run: pass --send to send these");
  const [depEth, depUsdc] = await Promise.all([pub.getBalance({ address: dep.address }), usdcOf(dep.address)]);
  if (depEth < ethTotal + parseEther("0.0005") || depUsdc < usdcTotal) throw new Error(`DEPLOYER has ${formatEther(depEth)} ETH / ${fmtUsdc(depUsdc)}: not enough`);
  for (const p of plan) {
    if (p.eth) {
      const hash = await wallet(dep).sendTransaction({ to: p.to, value: p.eth, chain: undefined } as never);
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (r.status !== "success") throw new Error(`ETH to ${p.what} reverted: ${hash}`);
      logGas(net, "fund", `fund ${p.what} ${formatEther(p.eth)} ETH`, dep.address, r);
      log(`  ${p.what}: ${formatEther(p.eth)} ETH ${hash}`);
    } else await send(dep, { address: USDC, abi: usdcAbi, functionName: "transfer", args: [p.to, p.usdc!] }, "fund", `fund ${p.what} ${fmtUsdc(p.usdc!)}`);
  }
}

/** Payers that already paid into this rail: buyer records, keeper payments, and the operator's EscrowSale logs. */
async function paidBuyers(): Promise<Set<string>> {
  const out = new Set<string>();
  const dir = buyersDir(net);
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (/^0x[0-9a-fA-F]{40}-/.test(f)) out.add(f.slice(0, 42).toLowerCase());
  const st = readJson<KeeperState | null>(statePath(net), null);
  for (const p of Object.values(st?.payments ?? {})) out.add(p.payer.toLowerCase());
  const d = readJson<EscrowDeployment | null>(deploymentPath(net), null);
  if (d) {
    const latest = await pub.getBlockNumber({ cacheTime: 0 });
    for (let b = BigInt(d.deployBlock); b <= latest; b += 100_000n) {
      const to = b + 99_999n > latest ? latest : b + 99_999n;
      const logs = (await pub.getContractEvents({ address: d.operator, abi: (await import("../src/abi.js")).operatorAbi, eventName: "EscrowSale", fromBlock: b, toBlock: to } as never)) as unknown as { args: { payer: Address } }[];
      for (const l of logs) out.add(l.args.payer.toLowerCase());
    }
  }
  return out;
}

// ---------------------------------------------------------------- add-consumer (DEPLOYER owns the VRF sub)
async function addConsumer() {
  mustMaySend("add-consumer");
  const d = loadDeployment(net);
  const { vrfSubId } = exactRailRefs();
  const [, , , owner, consumers] = await pub.readContract({ address: VRF_COORDINATOR, abi: vrfCoordinatorAbi, functionName: "getSubscription", args: [vrfSubId] });
  if (consumers.some((c) => getAddress(c) === d.vault)) return log(`vault ${d.vault} is already a consumer of the VRF subscription`);
  const call = { address: VRF_COORDINATOR, abi: vrfCoordinatorAbi, functionName: "addConsumer", args: [vrfSubId, d.vault] } as const;
  if (net.isFork) await asImpersonated(net, getAddress(owner), (a) => send(a, call, "vrf", "addConsumer escrow vault (fork: impersonated sub owner)"));
  else {
    const dep = await deployer();
    if (getAddress(owner) !== dep.address) throw new Error(`VRF subscription owner is ${owner}, not DEPLOYER ${dep.address}`);
    await send(dep, call, "vrf", "addConsumer escrow vault");
  }
}

// ---------------------------------------------------------------- buy (buyers pay the running seller)
async function buy() {
  mustMaySend("buy");
  const d = loadDeployment(net);
  const from = Number(arg("from") ?? 0);
  const count = Number(arg("count") ?? nBuyers);
  const k = await escrowKeys(net, from + count);
  const sellerUrl = arg("seller") ?? `http://127.0.0.1:${PORTS.seller}`;
  const health = await fetch(`${sellerUrl}/health`).then((r) => r.json() as Promise<{ vault?: string; operator?: string }>);
  if (getAddress(health.vault ?? "0x0000000000000000000000000000000000000000") !== d.vault || getAddress(health.operator ?? "0x0000000000000000000000000000000000000000") !== d.operator) throw new Error(`seller at ${sellerUrl} serves vault ${health.vault}, not ${d.vault}`);
  const t: EscrowTarget = { sellerUrl, chainId: net.chainId, vault: d.vault, operator: d.operator, payTo: d.seller, signer: d.signer, price: BigInt(d.price), minHold: BigInt(d.minHold), maxHold: BigInt(d.maxHold) };
  const questions = [...loadPool().keys()];
  for (let i = from; i < from + count; i++) {
    const b = k.buyers[i];
    if ((await usdcOf(b.address)) < t.price) throw new Error(`buyer ${9200 + i} ${b.address} holds less than the price; run fund first`);
    try {
      const r = await buyEscrowAnswer(b as never, t, questions[i % questions.length]);
      saveBuyerRecord(buyersDir(net), r);
      log(`  buyer ${9200 + i} ${b.address}: payment ${r.paymentHash} authorize ${r.authorizeTx}`);
    } catch (e) {
      // Not proof the buyer was not charged: check saleOf / the escrow's paymentState before buying again.
      console.error(`  buyer ${9200 + i} ${b.address}: ${revertReason(e)} (check vault.saleOf and the buyer's USDC before retrying)`);
      process.exitCode = 1;
    }
  }
}

// ---------------------------------------------------------------- report (read-only)
async function report() {
  const d = loadDeployment(net);
  const st = readJson<KeeperState | null>(statePath(net), null);
  if (!st) throw new Error(`no keeper state at ${statePath(net)}`);
  const transfer = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  const T = toEventSelector(transfer[0]);
  const moves = async (tx: Hex) =>
    (await pub.getTransactionReceipt({ hash: tx })).logs
      .filter((l) => getAddress(l.address) === USDC && l.topics[0] === T)
      .map((l) => decodeEventLog({ abi: transfer, data: l.data, topics: l.topics }))
      .map((e) => ({ from: getAddress(e.args.from), to: getAddress(e.args.to), value: e.args.value.toString() }));
  const price = BigInt(d.price);
  const bad: string[] = [];
  const info: string[] = [];
  const { escrowStore } = await import("../src/serve.js");
  let storeRecords: ReturnType<ReturnType<typeof escrowStore>["records"]> = [];
  try {
    storeRecords = escrowStore(net).records();
  } catch (e) {
    bad.push(`seller store unreadable: ${(e as Error).message}`);
  }
  const epochs = [];
  for (const [e, rec] of Object.entries(st.epochs)) {
    const [final_, liable, decided] = (await pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "outcome", args: [BigInt(e)] } as never)) as readonly [boolean, bigint, bigint];
    const disputes = [];
    for (const x of rec.disputes) {
      const [courtID, arbitrated, period, coreRuled] = await pub.readContract({ address: KLEROS_CORE, abi: coreAbi, functionName: "disputes", args: [BigInt(x.disputeId)] });
      const [, slot, , ruled, ruling] = (await pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "disputes", args: [BigInt(x.disputeId)] } as never)) as readonly [bigint, number, boolean, boolean, number];
      const [, , overridden] = (await pub.readContract({ address: KLEROS_CORE, abi: coreAppealAbi, functionName: "currentRuling", args: [BigInt(x.disputeId)] })) as readonly [bigint, boolean, boolean];
      if (getAddress(arbitrated) !== d.vault || courtID !== 8n) bad.push(`dispute ${x.disputeId}: court ${courtID}, arbitrable ${arbitrated}`);
      disputes.push({ disputeId: x.disputeId, slot, saleIndex: x.saleIndex, ruled, ruling: ruled ? ruling : null, corePeriod: period, coreRuled, overridden: x.ruledBy === "fork-simulated" ? false : overridden, appealDefence: x.appealDefence ?? [], fileTx: x.fileTx, evidenceTx: x.evidenceTx ?? null, ruledBy: x.ruledBy ?? null, page: net.isFork ? null : `https://v2-testnet.kleros.builders/#/cases/${x.disputeId}/overview` });
    }
    bad.push(...appealChecks(disputes));
    // Audit round 2: every vault sale of the epoch must be covered by a seller-store record.
    const sales = (await pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "salesPage", args: [BigInt(e), 0n, 10_000n] } as never)) as readonly SaleView[];
    const idx = indexEpoch(storeRecords, d.vault, BigInt(e), sales);
    // r8: a later epoch holding only an outsider's direct payments is noted, not failed (liveChecks.outsiderEpochNote).
    const outsider = outsiderEpochNote(e, sales.length, idx.missing);
    if (outsider) info.push(outsider);
    else bad.push(...coverageChecks(e, sales.length, idx.missing));
    epochs.push({ epoch: e, final: final_, liable: liable.toString(), decided: decided.toString(), sales: sales.length, uncoveredSales: idx.missing, disputes, appealAlerts: rec.appealAlerts ?? [], txs: rec.txs });
  }
  const reclaimedLogs = new Set<string>();
  {
    const latest = await pub.getBlockNumber({ cacheTime: 0 });
    for (let b = BigInt(d.deployBlock); b <= latest; b += 100_000n) {
      const to = b + 99_999n > latest ? latest : b + 99_999n;
      const logs = await pub.getContractEvents({ address: ESCROW, abi: escrowAbi, eventName: "PaymentReclaimed", fromBlock: b, toBlock: to });
      for (const l of logs) reclaimedLogs.add((l.args.paymentInfoHash as string).toLowerCase());
    }
  }
  const payments = [];
  for (const p of Object.values(st.payments)) {
    const ps = await pub.readContract({ address: ESCROW, abi: escrowAbi, functionName: "paymentState", args: [p.hash] });
    const refund = p.settleTx ? ((await moves(p.settleTx)).find((m) => m.from === d.tokenStore && m.to === p.payer) ?? null) : null;
    const reclaimed = reclaimedLogs.has(p.hash.toLowerCase());
    bad.push(...paymentChecks({ hash: p.hash, state: p.state, captured: p.captured, voided: p.voided, voidOk: p.voidOk, settleTx: p.settleTx, capturable: ps[1], refundTransfer: refund?.value ?? null, reclaimed }, price));
    payments.push({ payer: p.payer, paymentHash: p.hash, epoch: p.epoch, state: p.state, captured: p.captured ?? null, voided: p.voided ?? null, capturable: ps[1].toString(), authorizeTx: p.authorizeTx, settleTx: p.settleTx ?? null, refundTransfer: refund, reclaimedByBuyer: reclaimed });
  }
  const held = payments.filter((p) => p.state === "Held");
  const balances = {
    tokenStoreUsdc: (await usdcOf(d.tokenStore)).toString(),
    sellerPayoutUsdc: (await usdcOf(d.seller)).toString(),
    vaultUsdc: (await usdcOf(d.vault)).toString(),
    operatorUsdc: (await usdcOf(d.operator)).toString(),
    vaultEth: (await pub.getBalance({ address: d.vault })).toString(),
    feePool: ((await pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "feePool" } as never)) as bigint).toString(),
  };
  // Audit round 2: deltas, not absolute balances (anyone can send dust to these addresses, nobody can take it out).
  const heldSum = held.reduce((s, p) => s + BigInt(p.capturable), 0n);
  const bc = balanceChecks({ tokenStore: BigInt(balances.tokenStoreUsdc), held: heldSum, vault: BigInt(balances.vaultUsdc), operator: BigInt(balances.operatorUsdc) });
  bad.push(...bc.bad);
  info.push(...bc.info);
  const gas = gasRows(net);
  const byKey: Record<string, string> = {};
  for (const g of gas) byKey[g.from] = (BigInt(byKey[g.from] ?? 0) + BigInt(g.costWei)).toString();
  const out = {
    v: 1,
    rail: "escrow",
    network: net.name,
    generatedAt: new Date().toISOString(),
    credits: "Kleros x402 escrow deployment and auth-capture patch by Diogo (kleros-x402); escrow contracts: Coinbase commerce-payments v1.1 (AuthCaptureEscrow, ERC3009PaymentCollector)",
    deployment: d,
    epochs,
    payments,
    unsettled: held.length,
    balances,
    gasCostWeiByKey: byKey,
    checks: bad,
    notes: info,
  };
  writeJson(reportPath(net), out);
  if (!net.isFork) writeJson(join(ESCROW_PKG_DIR, "data", `escrow-report-${net.name}.json`), out);
  for (const e of epochs) log(`epoch ${e.epoch}: ${e.final ? `final, r = ${e.liable}/${e.decided}` : "not final"}; disputes ${e.disputes.map((x) => `#${x.disputeId}=${x.ruling ?? "-"}`).join(" ") || "-"}`);
  log(`payments ${payments.length} (${held.length} held); TokenStore ${fmtUsdc(BigInt(balances.tokenStoreUsdc))}, payout ${fmtUsdc(BigInt(balances.sellerPayoutUsdc))}, vault ETH ${formatEther(BigInt(balances.vaultEth))} (feePool ${formatEther(BigInt(balances.feePool))})`);
  for (const n of info) log(`note: ${n}`);
  log(`report ${reportPath(net)}`);
  if (bad.length) {
    console.error(`CHECKS FAILED:\n  ${bad.join("\n  ")}`);
    process.exit(1);
  }
  log("all checks passed");
}

// ---------------------------------------------------------------- withdraw-fees (owner = keeper 9100)
async function withdrawFees() {
  mustMaySend("withdraw-fees");
  const d = loadDeployment(net);
  const k = await escrowKeys(net);
  const to = getAddress(arg("to") ?? (await deployer()).address);
  const fee = (await pub.readContract({ address: d.vault, abi: vaultAbi, functionName: "feePool" } as never)) as bigint;
  if (fee === 0n) return log("fee pool is empty");
  await send(k.keeper, { address: d.vault, abi: vaultAbi, functionName: "withdrawFees", args: [to, fee] }, "fees", `withdrawFees ${formatEther(fee)} ETH to ${to}`);
}

const cmds: Record<string, () => Promise<void>> = { preflight, fund, "add-consumer": addConsumer, buy, report, "withdraw-fees": withdrawFees };
if (!cmd || !cmds[cmd]) {
  console.error(`usage: tsx scripts/live.ts <${Object.keys(cmds).join("|")}> --live|--fork`);
  process.exit(2);
}
if (!existsSync(join(ESCROW_PKG_DIR, "abi", "BellwetherEscrowVault.json"))) throw new Error("missing ABI");
await cmds[cmd]();
process.exit(process.exitCode ?? 0);
