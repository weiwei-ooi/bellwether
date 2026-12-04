// FAST-FORWARD demo (NOT Kleros), one command, end to end, resumable:
//   deploy (once) -> fee pool -> 6 x402 sales (EIP-3009 -> settleX402, the ops settle path) -> signed-response
//   root -> pins -> close -> VRF -> sample -> disclose -> fileDisputes on MockArbitrator -> Case file evidence
//   (EvidenceModule) -> Claude juror rules each dispute (giveRuling) -> finalize -> distribute -> release.
// Each run is one vault epoch; state in packages/ffwd/state/<network>.json, rulings in data/ffwd-rulings*.json.
//
//   tsx scripts/demo.ts [--network fork|arbitrumSepolia] [--rpc http://127.0.0.1:8553]
//        [--no-pin]                  stub CIDs (fork only)
//        [--juror inline|external]   inline (default): this process runs the Claude juror; external: wait for scripts/juror.ts
//        [--wait-vrf <s>]            real network: max wait for requestRandomness + fulfilment (default 1800)
//        [--word <uint>]             fork only: the VRF word the impersonated coordinator delivers
//        [--evidence own|kleros]     case files go to FfwdEvidenceModule (default) or the shared Kleros EvidenceModule
//        [--until <step>]            stop after: sales|close|vrf|sample|disclose|file|evidence|rulings
import { decodeEventLog, keccak256, parseAbiItem, recoverAddress, toEventSelector, toHex, type Hex } from "viem";
import { arg, flag, type ClassName } from "../../ops/lib/config.js";
import { asImpersonated, clients, fmtEth, fmtUsdc, increaseTime, installArbSysStub, send, sendBatch, sendValue, sleep, usdcAbi, vaultAbi, evidenceAbi } from "../../ops/lib/chain.js";
import { caseFileEvidence, proofOf, responseBytes, signReceipt, type ClassState, type Filed } from "../../ops/lib/flow.js";
import { account } from "../../ops/lib/keys.js";
import { pin } from "../../ops/lib/pin.js";
import { ensureDeployed, ensureFeePool } from "../lib/deploy.js";
import { jurorTick } from "../lib/juror.js";
import { evidenceTarget, FFWD_CFG, ffwdNetwork, LABEL, loadState, MOCK, PRICE, rulingsPath, saveState, txLink, type EpochRun } from "../lib/net.js";
import { ffwdBuyer, ffwdContext } from "../lib/sales.js";
import { filedToAdd, needsFiledSync } from "../lib/filed.js";
import { checkRun, freshEpochStep, vrfStep, type SaleRef } from "../lib/runs.js";

const net = ffwdNetwork();
const { pub } = clients(net);
const deployer = account("DEPLOYER_PK");
const facilitator = account("FACILITATOR_PK");
const until = arg("until");
const GAS_FLOOR = 200_000_000_000_000n; // 0.0002 ETH: one ffwd epoch needs ~0.00005 ETH per sender at 0.02 gwei
const GAS_TOPUP = 500_000_000_000_000n; // 0.0005 ETH
const t0 = Date.now();
const say = (m: string) => console.log(`[${LABEL} +${Math.round((Date.now() - t0) / 1000)}s] ${m}`);
if (flag("no-pin") && !net.isFork) throw new Error("--no-pin is fork-only");

console.log(`\n=== Bellwether ${LABEL} demo on ${net.name} ===\nArbitrator: MockArbitrator ruled by a Claude juror bot. Real cases stay on Kleros court 8.\n`);
const d = await ensureDeployed(net);
await ensureFeePool(net, d);
// Gas money for the two non-deployer senders (seller A: commit, close, 4 discloses; facilitator: 6 settles).
for (const [who, a] of [["seller", account(FFWD_CFG.sellerKey).address], ["facilitator", facilitator.address]] as const) {
  const bal = await pub.getBalance({ address: a });
  if (bal < GAS_FLOOR) await sendValue(net, deployer, a, GAS_TOPUP - bal, "ffwd-fees", `ffwd gas top-up ${who} to ${fmtEth(GAS_TOPUP)}`);
}
const vault = d.vault!.address;
const V = { address: vault, abi: vaultAbi } as const;
const read = <T>(functionName: string, args: unknown[] = []) => pub.readContract({ ...V, functionName, args } as never) as Promise<T>;
type Ep = { status: number; openedAt: bigint; requestedAt: bigint; closedAt: bigint; holdbackEnd: bigint; sampledAt: bigint; responseRoot: Hex; revenue: bigint; vrfRequestId: bigint; wordSet: boolean; claimant: Hex; liable: number; decided: number; paidOut: bigint; released: boolean };
const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"];

// ------------------------------------------------------------------ pick the epoch
const st = loadState(net);
// Final audit: the demo's own (buyer, nonce) pairs for an epoch; anything else in the epoch is a foreign sale.
const oursIn = (ep: bigint): SaleRef[] => {
  const c = ffwdContext(net, vault, ep);
  return c.buyers.map((b, i) => ({ buyer: b, nonce: c.nonces[i] }));
};
const pageOf = (ep: bigint) => read<readonly SaleRef[]>("salesPage", [ep, 0n, 100n]);
let run: EpochRun | undefined = st.runs.find((r) => r.vault.toLowerCase() === vault.toLowerCase() && !r.steps.done && !r.steps.abandoned);
if (run) {
  // Final audit: a run whose epoch another party spoiled (a foreign sale, or a close before our sales) is abandoned,
  // not retried forever.
  const re = BigInt(run.epoch);
  const chk = checkRun((await read<Ep>("epochView", [re])).status, await pageOf(re), oursIn(re));
  if (!chk.usable) {
    say(`run on epoch ${run.epoch} abandoned: ${chk.reason}; starting a fresh epoch`);
    run.steps.abandoned = chk.reason;
    saveState(net, st);
    run = undefined;
  }
}
if (!run) {
  // Final audit: start on a fresh epoch. An epoch past its epochDuration can be closed by anyone mid-run, and one
  // holding foreign sales can never carry the demo: close it first (an empty epoch closes Settled).
  for (let i = 0; ; i++) {
    const cur = await read<bigint>("currentEpoch");
    const [ce, cnt, dur, blk] = await Promise.all([read<Ep>("epochView", [cur]), read<bigint>("salesCount", [cur]), read<bigint>("epochDuration"), pub.getBlock()]);
    const step = freshEpochStep({ status: ce.status, sales: Number(cnt), openedAt: ce.openedAt, epochDuration: dur, now: blk.timestamp, k: FFWD_CFG.k });
    if (step.do === "use") {
      run = { vault, epoch: cur.toString(), steps: {}, filed: [] };
      break;
    }
    if (step.do === "wait" || i >= 2) throw new Error(`cannot start a demo run on epoch ${cur}: ${"why" in step ? step.why : "still not fresh"}; rerun later`);
    say(`0. closeEpoch ${cur} first: ${step.why}`);
    await send(net, step.by === "seller" ? account(FFWD_CFG.sellerKey) : deployer, { ...V, functionName: "closeEpoch" }, "ffwd-close", `ffwd closeEpoch ${cur} (stale or foreign)`);
  }
  st.runs.push(run);
  saveState(net, st);
}
const R = run;
const e = BigInt(R.epoch);
const epoch = () => read<Ep>("epochView", [e]);
const ctx = ffwdContext(net, vault, e);
const n = ctx.sales.length;
const done = (step: string) => {
  saveState(net, st);
  if (until === step) {
    say(`stopping after ${step} (--until); rerun to resume`);
    process.exit(0);
  }
};
say(`vault ${vault} "${ctx.cfg.sellerName}", epoch ${R.epoch} (${STATUS[(await epoch()).status]}), ${n} sales, seller ${ctx.seller.address}`);
ctx.sales.forEach((s) => responseBytes(s)); // every response file hashes to its responseHash

// ------------------------------------------------------------------ 1. sales: fund buyers, x402 settle
if ((await epoch()).status === 1) {
  const recorded = await Promise.all(ctx.buyers.map((b, i) => read<readonly [bigint, bigint]>("saleOf", [b, ctx.nonces[i]])));
  const todo = [...Array(n).keys()].filter((i) => recorded[i][1] === 0n);
  const bals = await Promise.all(ctx.buyers.map((b) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [b] })));
  const fund = todo.filter((i) => bals[i] < PRICE);
  if (fund.length) {
    say(`1. funding ${fund.length} buyers with ${fmtUsdc(PRICE)} each (USDC only)`);
    await sendBatch(net, deployer, fund.map((i) => ({ address: net.usdc, abi: usdcAbi, functionName: "transfer", args: [ctx.buyers[i], PRICE] })), "ffwd-fund", fund.map((i) => `ffwd fund buyer #${i}`));
  }
  if (todo.length) {
    say(`1. ${todo.length} x402 payments: buyer signs EIP-3009 TransferWithAuthorization to the vault, facilitator calls settleX402`);
    const [name, version] = await Promise.all([
      pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "name" }),
      pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "version" }),
    ]);
    const validBefore = (await pub.getBlock()).timestamp + 3600n;
    const calls = await Promise.all(
      todo.map(async (i) => {
        const buyer = ffwdBuyer(i);
        const signature = await buyer.signTypedData!({
          domain: { name, version, chainId: net.chainId, verifyingContract: net.usdc },
          types: {
            TransferWithAuthorization: [
              { name: "from", type: "address" },
              { name: "to", type: "address" },
              { name: "value", type: "uint256" },
              { name: "validAfter", type: "uint256" },
              { name: "validBefore", type: "uint256" },
              { name: "nonce", type: "bytes32" },
            ],
          },
          primaryType: "TransferWithAuthorization",
          message: { from: buyer.address, to: vault, value: PRICE, validAfter: 0n, validBefore, nonce: ctx.nonces[i] },
        });
        return { ...V, functionName: "settleX402", args: [buyer.address, PRICE, 0n, validBefore, ctx.nonces[i], signature] };
      }),
    );
    await sendBatch(net, facilitator, calls, "ffwd-settle", todo.map((i) => `ffwd settleX402 #${i}`));
  }
}
{
  const page = await pageOf(e);
  // Final audit: match by (buyer, nonce), as the keeper does; a foreign sale abandons this run instead of wedging it.
  const chk = checkRun((await epoch()).status, page, oursIn(e));
  if (!chk.usable) {
    R.steps.abandoned = chk.reason;
    saveState(net, st);
    throw new Error(`run on epoch ${R.epoch} abandoned: ${chk.reason}; rerun to start a fresh epoch`);
  }
  if (page.length !== n) throw new Error(`vault epoch ${R.epoch} has ${page.length} sales, expected ${n}`);
  say(`1. ${n} sales recorded, revenue ${fmtUsdc((await epoch()).revenue)}`);
}

// ------------------------------------------------------------------ 2. signed responses: root + pins
{
  const want = ctx.tree.root as Hex;
  const digest = await read<Hex>("receiptDigest", [ctx.buyers[0], ctx.nonces[0], ctx.sales[0].responseHash]);
  if ((await recoverAddress({ hash: digest, signature: await signReceipt(ctx, 0) })) !== ctx.seller.address) throw new Error("receipt digest mismatch");
  const ep = await epoch();
  if (ep.responseRoot !== want) {
    say(`2. commitResponses(${R.epoch}, ${want}) by the seller`);
    await send(net, ctx.seller, { ...V, functionName: "commitResponses", args: [e, want] }, "ffwd-commit", "ffwd commitResponses");
  }
  const stub = net.isFork && flag("no-pin");
  for (const s of ctx.sales) {
    const have = st.pins[s.responseHash];
    if (have && (stub || !have.stub)) continue;
    const p = await pin(responseBytes(s), `bellwether-ffwd-${s.responseHash.slice(2, 10)}.json`, { stub, verify: false });
    st.pins[s.responseHash] = { cid: p.cid, stub: p.stub };
    say(`2. pinned sale ${s.index}: /ipfs/${p.cid}${p.stub ? " [stub]" : ""}`);
  }
  saveState(net, st);
}
done("sales");

// ------------------------------------------------------------------ 3. close
if ((await epoch()).status === 1) {
  say("3. closeEpoch by the seller (n >= k)");
  const r = await send(net, ctx.seller, { ...V, functionName: "closeEpoch" }, "ffwd-close", "ffwd closeEpoch");
  R.steps.close = r.transactionHash;
}
done("close");

// ------------------------------------------------------------------ 4. VRF (auditBps 10000: every epoch is audited)
{
  let ep = await epoch();
  const limit = Date.now() + Number(arg("wait-vrf") ?? 1800) * 1000;
  // Final audit: a lost fulfilment. Re-request after VRF_RETRY_AFTER; at holdbackEnd + VRF_TIMEOUT expire the epoch
  // (full refund), finish it, and leave the next run free to start on a fresh epoch.
  const [retryAfter, vrfTimeout] = await Promise.all([read<bigint>("VRF_RETRY_AFTER"), read<bigint>("VRF_TIMEOUT")]);
  const vstep = async () => vrfStep({ ...ep, now: (await pub.getBlock()).timestamp, retryAfter, vrfTimeout });
  if (!net.isFork && !ep.wordSet) {
    const s0 = await vstep();
    if (s0 === "expire") {
      say("4. no VRF word by holdbackEnd + VRF_TIMEOUT: expire (every buyer refunded in full)");
      R.steps.expire = (await send(net, deployer, { ...V, functionName: "expire", args: [e] }, "ffwd-payout", "ffwd expire")).transactionHash;
      for (ep = await epoch(); ep.status === 4; ep = await epoch())
        R.steps.distribute = (await send(net, deployer, { ...V, functionName: "distribute", args: [e, 50n] }, "ffwd-payout", "ffwd distribute")).transactionHash;
      if (ep.status === 5 && !ep.released) R.steps.release = (await send(net, deployer, { ...V, functionName: "release", args: [e] }, "ffwd-payout", "ffwd release")).transactionHash;
      R.summary = { label: LABEL, outcome: "expired: no VRF word, refunded in full", paidOutToBuyers: fmtUsdc((await epoch()).paidOut) };
      R.steps.done = true;
      saveState(net, st);
      say("4. epoch expired and settled; rerun to start a fresh demo epoch");
      process.exit(0);
    }
    if (s0 === "rerequest") {
      say(`4. VRF request ${ep.vrfRequestId} is older than VRF_RETRY_AFTER: requesting again`);
      await installArbSysStub(net);
      R.steps.vrfRequest = (await send(net, deployer, { ...V, functionName: "requestRandomness", args: [e] }, "ffwd-vrf", "ffwd requestRandomness (retry)")).transactionHash;
      saveState(net, st);
      ep = await epoch();
    }
  }
  if (!ep.wordSet && ep.vrfRequestId === 0n) {
    const grace = await read<bigint>("COMMIT_GRACE");
    const notBefore = ep.closedAt + grace > ep.holdbackEnd ? ep.closedAt + grace : ep.holdbackEnd;
    const now = (await pub.getBlock()).timestamp;
    if (now < notBefore) {
      const wait = Number(notBefore - now);
      if (net.isFork) {
        say(`4. fork: advancing time ${wait}s (closedAt + COMMIT_GRACE / holdbackEnd)`);
        await increaseTime(net, wait);
      } else {
        if (Date.now() + wait * 1000 > limit) throw new Error(`requestRandomness allowed in ${wait}s; rerun then (resumes here)`);
        say(`4. waiting ${wait}s: the vault keeps the sample unknown for COMMIT_GRACE (10 min) after close`);
        while ((await pub.getBlock()).timestamp < notBefore) {
          await sleep(15_000);
          process.stdout.write(".");
        }
        console.log("");
      }
    }
    await installArbSysStub(net);
    say("4. requestRandomness (Chainlink VRF v2.5, our subscription)");
    const r = await send(net, deployer, { ...V, functionName: "requestRandomness", args: [e] }, "ffwd-vrf", "ffwd requestRandomness");
    R.steps.vrfRequest = r.transactionHash;
    saveState(net, st);
    ep = await epoch();
  }
  if (!ep.wordSet) {
    if (net.isFork) {
      const word = BigInt(arg("word") ?? keccak256(toHex(`bellwether-ffwd-fork-${R.epoch}`)));
      say(`4. fork: impersonated coordinator delivers word for request ${ep.vrfRequestId}`);
      await asImpersonated(net, net.vrfCoordinator, (acct) =>
        send(net, acct, { ...V, functionName: "rawFulfillRandomWords", args: [ep.vrfRequestId, [word]] }, "fork-only", "fork: rawFulfillRandomWords"),
      );
    } else {
      say(`4. waiting for the VRF fulfilment of request ${ep.vrfRequestId}`);
      while (!(await epoch()).wordSet) {
        if (Date.now() > limit) {
          const e2 = await epoch();
          throw new Error(`VRF not fulfilled yet; rerun later (resumes here). A new request is allowed after ${e2.requestedAt + retryAfter}, expire() after ${e2.holdbackEnd + vrfTimeout} (unix time)`);
        }
        await sleep(5_000);
        process.stdout.write(".");
      }
      console.log("");
    }
  }
  say(`4. word set; audited = ${await read<boolean>("isAudited", [e])}`);
}
done("vrf");

// ------------------------------------------------------------------ 5. sample
{
  if ((await epoch()).sampledAt === 0n) {
    const r = await send(net, deployer, { ...V, functionName: "drawSample", args: [e] }, "ffwd-sample", "ffwd drawSample");
    R.steps.sample = r.transactionHash;
  }
  const slots = await read<readonly { saleIndex: number }[]>("slotsOf", [e]);
  R.sample = slots.map((x) => Number(x.saleIndex));
  const [primary] = await read<readonly [number, number, number]>("courts", [e]);
  say(`5. sample (sale indices): primary [${R.sample.slice(0, primary)}], spare [${R.sample.slice(primary)}]`);
}
done("sample");

// ------------------------------------------------------------------ 6. disclose every drawn slot
{
  const slots = await read<readonly { saleIndex: number; disclosed: boolean; filed: boolean }[]>("slotsOf", [e]);
  const page = await read<readonly { buyer: Hex }[]>("salesPage", [e, 0n, 100n]);
  for (let slot = 0; slot < slots.length; slot++) {
    const sl = slots[slot];
    if (sl.disclosed || sl.filed) continue;
    const i = ctx.byBuyer.get(page[Number(sl.saleIndex)].buyer.toLowerCase())!;
    const sale = ctx.sales[i];
    const cid = st.pins[sale.responseHash].cid;
    say(`6. disclose slot ${slot}: sale ${sl.saleIndex} (${sale.questionId}), /ipfs/${cid}`);
    await send(net, ctx.seller, { ...V, functionName: "disclose", args: [e, BigInt(slot), sale.responseHash, cid, await signReceipt(ctx, i), proofOf(ctx, i)] }, "ffwd-disclose", `ffwd disclose slot ${slot}`);
  }
}
done("disclose");

// ------------------------------------------------------------------ 7. file disputes on MockArbitrator
const syncFiled = async (fileTxOf: (slot: number) => Hex) => {
  const slots = await read<readonly { saleIndex: number; filed: boolean; disputeId: bigint }[]>("slotsOf", [e]);
  const [primary] = await read<readonly [number, number, number]>("courts", [e]);
  const page = await read<readonly { buyer: Hex }[]>("salesPage", [e, 0n, 100n]);
  R.filed.push(...filedToAdd(slots, primary, page, ctx.byBuyer, R.filed, fileTxOf));
  saveState(net, st);
};
if ((await epoch()).status === 2) {
  say(`7. fileDisputes: ${ctx.cfg.k} disputes on MockArbitrator ${d.mockArbitrator!.address} (${LABEL}), cost 1 gwei each`);
  const pool0 = await read<bigint>("feePool");
  const r = await send(net, deployer, { ...V, functionName: "fileDisputes", args: [e] }, "ffwd-file", "ffwd fileDisputes");
  R.steps.file = r.transactionHash;
  await syncFiled(() => r.transactionHash);
  const topic0 = toEventSelector(parseAbiItem("event DisputeRequest(address indexed _arbitrator, uint256 indexed _arbitratorDisputeID, uint256 _externalDisputeID, uint256 _templateId, string _templateUri)"));
  const reqs = r.logs.filter((l) => l.address.toLowerCase() === vault.toLowerCase() && l.topics[0] === topic0);
  const paid = pool0 - (await read<bigint>("feePool"));
  if (reqs.length !== ctx.cfg.k || paid !== BigInt(ctx.cfg.k) * BigInt(d.mockArbitrator!.cost)) throw new Error(`filing checks failed: ${reqs.length} DisputeRequest, paid ${paid}`);
}
// N2-M3: resume. If fileDisputes was mined but the run died before the state was saved (receipt timeout, RPC
// error, kill), the epoch is InCourt with R.filed empty: rebuild it from the vault and its DisputeFiled logs.
{
  const slots = await read<readonly { saleIndex: number; filed: boolean; disputeId: bigint }[]>("slotsOf", [e]);
  if (needsFiledSync((await epoch()).status, slots, R.filed)) {
    let from = BigInt(d.vault!.block);
    if (typeof R.steps.sample === "string" && R.steps.sample.startsWith("0x")) from = (await pub.getTransactionReceipt({ hash: R.steps.sample as Hex })).blockNumber;
    const latest = await pub.getBlockNumber();
    const txs = new Map<number, Hex>();
    for (let b = from; b <= latest; b += 100_000n) {
      const to = b + 99_999n > latest ? latest : b + 99_999n;
      const logs = (await pub.getContractEvents({ address: vault, abi: vaultAbi, eventName: "DisputeFiled", args: { epoch: e }, fromBlock: b, toBlock: to })) as unknown as { args: { slot: bigint }; transactionHash: Hex }[];
      for (const l of logs) txs.set(Number(l.args.slot), l.transactionHash);
    }
    await syncFiled((slot) => {
      const tx = txs.get(slot);
      if (!tx) throw new Error(`no DisputeFiled log for epoch ${e} slot ${slot}`);
      return tx;
    });
    if (!R.steps.file) R.steps.file = R.filed[0]?.fileTx ?? "";
    saveState(net, st);
    say(`7. resumed: ${R.filed.length} filed dispute(s) recovered from the vault`);
  }
}
for (const f of R.filed) say(`7. dispute ${f.disputeId}: slot ${f.slot}, sale ${f.saleIndex} (${ctx.sales[f.showcaseIndex].questionId})`);
done("file");

// ------------------------------------------------------------------ 8. Case file evidence (same builder as the real court-8 cases)
const evModule = evidenceTarget(net, d);
for (const f of R.filed) {
  if (f.evidenceTx) continue;
  const adapter: ClassState = {
    network: net.name,
    cls: "ffwd" as ClassName,
    vault,
    epoch: R.epoch,
    steps: {},
    pins: Object.fromEntries(ctx.sales.map((s, i) => [i, st.pins[s.responseHash]])),
    filed: [],
  };
  const asFiled: Filed = { ...f, cheat: false, questionId: ctx.sales[f.showcaseIndex].questionId };
  const { name, json } = await caseFileEvidence(net, adapter, asFiled, ctx);
  const r = await send(net, deployer, { address: evModule, abi: evidenceAbi, functionName: "submitEvidence", args: [BigInt(f.disputeId), json] }, "ffwd-evidence", `ffwd submitEvidence #${f.disputeId}`);
  const ok = r.logs.some((l) => {
    try {
      const ev = decodeEventLog({ abi: evidenceAbi, data: l.data, topics: l.topics });
      return ev.eventName === "Evidence" && ev.args._externalDisputeID === BigInt(f.disputeId) && ev.args._evidence === json;
    } catch {
      return false;
    }
  });
  if (!ok) throw new Error(`no Evidence event for dispute ${f.disputeId}`);
  f.evidenceTx = r.transactionHash;
  f.evidenceName = name;
  saveState(net, st);
  say(`8. "${name}" submitted for dispute ${f.disputeId} to ${evModule === d.evidenceModule?.address ? "FfwdEvidenceModule" : "Kleros EvidenceModule"} (${txLink(net, r.transactionHash)})`);
}
done("evidence");

// ------------------------------------------------------------------ 9. Claude juror rules (giveRuling)
{
  const external = arg("juror") === "external";
  const firstSeen = new Map<string, number>();
  for (;;) {
    const ep = await epoch();
    if (ep.status !== 3) break;
    let open = 0;
    for (const f of R.filed) {
      const dv = await read<readonly [bigint, number, boolean, boolean, number]>("disputes", [BigInt(f.disputeId)]);
      if (dv[3]) f.ruling = Number(dv[4]);
      else open++;
    }
    saveState(net, st);
    if (open === 0) break;
    if (external) {
      say(`9. waiting for the juror bot (scripts/juror.ts) to rule ${open} dispute(s)`);
      await sleep(net.isFork ? 2_000 : 10_000);
      continue;
    }
    say(`9. Claude juror (${LABEL}) reading ${open} case file(s)`);
    const { open: still } = await jurorTick(net, d, { firstSeen, evidenceWaitMs: 60_000, log: (m) => console.log(m) });
    if (still) await sleep(net.isFork ? 1_000 : 5_000);
  }
  for (const f of R.filed) {
    const dv = await read<readonly [bigint, number, boolean, boolean, number]>("disputes", [BigInt(f.disputeId)]);
    if (dv[3]) f.ruling = Number(dv[4]);
  }
  saveState(net, st);
  say(`9. rulings: ${R.filed.map((f) => `#${f.disputeId}=${f.ruling}`).join(", ")} (justifications in ${rulingsPath(net)})`);
}
done("rulings");

// ------------------------------------------------------------------ 10. finalize, distribute, release
{
  let ep = await epoch();
  if (ep.status === 3) {
    await send(net, deployer, { ...V, functionName: "finalize", args: [e] }, "ffwd-payout", "ffwd finalize");
    ep = await epoch();
  }
  while (ep.status === 4) {
    const r = await send(net, deployer, { ...V, functionName: "distribute", args: [e, 50n] }, "ffwd-payout", "ffwd distribute");
    R.steps.distribute = r.transactionHash;
    ep = await epoch();
  }
  if (ep.status === 5 && !ep.released) {
    const r = await send(net, deployer, { ...V, functionName: "release", args: [e] }, "ffwd-payout", "ffwd release");
    R.steps.release = r.transactionHash;
    ep = await epoch();
  }
  const bals = await Promise.all(ctx.buyers.map((b) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [b] })));
  const each = (PRICE * BigInt(ep.liable)) / BigInt(ep.decided);
  R.summary = {
    label: LABEL,
    harmRate: `${ep.liable}/${ep.decided}`,
    revenue: fmtUsdc(ep.revenue),
    refundPerBuyer: fmtUsdc(each),
    paidOutToBuyers: fmtUsdc(ep.paidOut),
    sellerRemainder: fmtUsdc(ep.revenue - ep.paidOut),
    buyerBalances: bals.map((b) => fmtUsdc(b)),
    owed: fmtUsdc(await read<bigint>("totalOwed")),
    feePoolLeft: fmtEth(await read<bigint>("feePool")),
    mockDisputes: String(await pub.readContract({ address: d.mockArbitrator!.address, abi: MOCK.abi, functionName: "disputeCount" })),
    seconds: Math.round((Date.now() - t0) / 1000),
  };
  if (ep.status !== 5 || !ep.released) throw new Error(`epoch ended in ${STATUS[ep.status]}, released ${ep.released}`);
  if (ep.paidOut !== BigInt(n) * each) throw new Error("paidOut != n x refund");
  R.steps.done = true;
  saveState(net, st);
  say(`10. settled: ${JSON.stringify(R.summary, null, 1)}`);
  console.log(`\n=== ${LABEL} loop complete: ${ep.liable} of ${ep.decided} sampled sales ruled "not as promised", every buyer refunded ${fmtUsdc(each)} ===`);
}
