// Runs one showcase class end to end up to "cases filed and evidence submitted". Every step checks
// chain state first, so the script is idempotent and resumes from packages/ops/state/<network>-<class>.json.
//
//   tsx scripts/run-class.ts --network fork|arbitrumSepolia --class smoke|A|B
//        [--no-pin] [--real-pin <showcaseIndex>]   stub CIDs (rehearsal), optionally one real pin
//        [--word <uint>]                           fork only: the VRF word the impersonated coordinator delivers
//        [--wait-vrf <seconds>]                    real network: how long to poll for the VRF fulfilment (default 900)
//        [--until <step>]                          stop after: fund|settle|commit|pin|close|claim|vrf|sample|disclose|file|evidence
import { decodeEventLog, keccak256, parseAbiItem, toEventSelector, toHex, type Hex } from "viem";
import { arg, classFromArgs, flag, loadDeployments, networkFromArgs, PRICE } from "../lib/config.js";
import { asImpersonated, clients, installArbSysStub, coreAbi, disputeRequestAbi, fmtEth, increaseTime, send, sendBatch, sleep, usdcAbi, vaultAbi } from "../lib/chain.js";
import { checkCaseFiles, context, loadState, proofOf, responseBytes, saveState, signReceipt, submitEvidence, syncFiled, writeShowcase } from "../lib/flow.js";
import { account } from "../lib/keys.js";
import { pin, pool } from "../lib/pin.js";
import { verifyIpfs } from "../../showcase/src/ipfs.js";

const net = networkFromArgs();
const cfg = classFromArgs();
const d = loadDeployments(net);
const ctx = context(net, d, cfg);
const { pub } = clients(net);
const deployer = account("DEPLOYER_PK");
const facilitator = account("FACILITATOR_PK");
const s = loadState(net, cfg.name, ctx.vault);
const until = arg("until");
const n = ctx.sales.length;
const V = { address: ctx.vault, abi: vaultAbi } as const;
const read = <T>(functionName: string, args: unknown[] = []) => pub.readContract({ ...V, functionName, args } as never) as Promise<T>;
const done = (step: string) => {
  saveState(net, s);
  if (until === step) {
    console.log(`stopping after ${step} (--until)`);
    process.exit(0);
  }
};
type Ep = { status: number; closedAt: bigint; responseRoot: Hex; revenue: bigint; vrfRequestId: bigint; wordSet: boolean; claimant: Hex; sampledAt: bigint; holdbackEnd: bigint };
const ZERO = "0x0000000000000000000000000000000000000000";
const epoch = async () => read<Ep>("epochView", [BigInt(s.epoch)]);
const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"];

console.log(`== ${cfg.name} "${cfg.sellerName}" on ${net.name}: vault ${ctx.vault}, ${n} sales, seller ${ctx.seller.address}`);
if (!d.templateId) throw new Error("run template.ts first");
if ((await read<bigint>("templateId")) !== BigInt(d.templateId)) throw new Error("vault templateId != registered template; run template.ts");
if (s.epoch === "") {
  s.epoch = (await read<bigint>("currentEpoch")).toString();
  saveState(net, s);
}
console.log(`epoch ${s.epoch}: ${STATUS[(await epoch()).status]}`);

// Every response file must hash to the recorded responseHash (fails fast before any money moves).
ctx.sales.forEach((sale) => responseBytes(sale));
// ...and every sale's "Case file" evidence must build (seller name, citation == pinned excerpt).
checkCaseFiles(ctx);

// ------------------------------------------------------------------ 1. fund buyers (USDC only, no ETH)
const saleIdx = async (i: number) =>
  (await pub.readContract({ ...V, functionName: "saleOf", args: [ctx.buyers[i], ctx.nonces[i]] } as never)) as readonly [bigint, bigint];
const settled: boolean[] = [];
for (let i = 0; i < n; i += 25) {
  const part = await Promise.all(Array.from({ length: Math.min(25, n - i) }, (_, j) => saleIdx(i + j)));
  part.forEach(([, plus1]) => settled.push(plus1 !== 0n));
}
if ((await epoch()).status === 1) {
  const need: number[] = [];
  const bals = await Promise.all(ctx.buyers.map((b) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [b] })));
  bals.forEach((b, i) => {
    if (!settled[i] && b < PRICE) need.push(i);
  });
  const have = await pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [deployer.address] });
  console.log(`1. fund buyers: ${need.length} need ${PRICE} base units each (deployer has ${have})`);
  if (BigInt(need.length) * PRICE > have) throw new Error("deployer lacks USDC");
  await sendBatch(
    net,
    deployer,
    need.map((i) => ({ address: net.usdc, abi: usdcAbi, functionName: "transfer", args: [ctx.buyers[i], PRICE] })),
    "fund-buyers",
    need.map((i) => `fund buyer ${cfg.name}#${i}`),
  );
}
done("fund");

// ------------------------------------------------------------------ 2. x402 settlement (EIP-3009 -> settleX402)
if ((await epoch()).status === 1) {
  const todo = [...Array(n).keys()].filter((i) => !settled[i]);
  console.log(`2. settle: ${todo.length} sales via facilitator ${facilitator.address}`);
  const [name, version] = await Promise.all([
    pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "name" }),
    pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "version" }),
  ]);
  const block = await pub.getBlock();
  const validAfter = 0n;
  const validBefore = block.timestamp + 3600n; // x402 exact: maxTimeoutSeconds window
  const { buyerOf } = await import("../lib/flow.js");
  const calls = await Promise.all(
    todo.map(async (i) => {
      const buyer = buyerOf(cfg, i);
      // The typed data x402's `exact` EVM scheme signs (@x402/evm: TransferWithAuthorization, USDC domain).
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
        message: { from: buyer.address, to: ctx.vault, value: PRICE, validAfter, validBefore, nonce: ctx.nonces[i] },
      });
      return { ...V, functionName: "settleX402", args: [buyer.address, PRICE, validAfter, validBefore, ctx.nonces[i], signature] };
    }),
  );
  await sendBatch(net, facilitator, calls, "settle", todo.map((i) => `settleX402 ${cfg.name}#${i}`));
}
// Sale order check: showcase sale i must be vault sale i (consecutive facilitator nonces keep the order).
{
  const page = await read<readonly { buyer: Hex; nonce: Hex }[]>("salesPage", [BigInt(s.epoch), 0n, 10_000n]);
  if (page.length !== n) throw new Error(`vault has ${page.length} sales in epoch ${s.epoch}, expected ${n}`);
  page.forEach((p, i) => {
    if (p.buyer.toLowerCase() !== ctx.buyers[i].toLowerCase() || p.nonce !== ctx.nonces[i])
      console.warn(`  note: vault sale ${i} is showcase sale ${ctx.byBuyer.get(p.buyer.toLowerCase())} (mapping by buyer, still fine)`);
  });
  console.log(`2. ${n} sales recorded, revenue ${(await epoch()).revenue}`);
}
done("settle");

// ------------------------------------------------------------------ 3. signed receipts + Merkle root
{
  const want = ctx.tree.root as Hex;
  // The vault's own digest must equal what we sign (domain and type string).
  const sig0 = await signReceipt(ctx, 0);
  const { recoverAddress } = await import("viem");
  const digest = await read<Hex>("receiptDigest", [ctx.buyers[0], ctx.nonces[0], ctx.sales[0].responseHash]);
  if ((await recoverAddress({ hash: digest, signature: sig0 })) !== ctx.seller.address) throw new Error("receipt digest mismatch with the vault");
  const ep = await epoch();
  if (ep.responseRoot !== want) {
    // commitResponses(epochId, root): allowed while Open, or Closed and within COMMIT_GRACE of closedAt (w1 F2).
    if (ep.status !== 1) {
      const grace = await read<bigint>("COMMIT_GRACE");
      const now = (await pub.getBlock()).timestamp;
      if (ep.status !== 2 || now >= ep.closedAt + grace) throw new Error(`epoch closed with root ${ep.responseRoot}, expected ${want}, commit grace over`);
    }
    console.log(`3. commitResponses(${s.epoch}, ${want})`);
    const r = await send(net, ctx.seller, { ...V, functionName: "commitResponses", args: [BigInt(s.epoch), want] }, "commit", `commitResponses ${cfg.name}`);
    s.steps.commit = r.transactionHash;
  } else console.log(`3. root ${want} committed`);
}
done("commit");

// ------------------------------------------------------------------ 4. pin responses
{
  const stub = flag("no-pin");
  const realOne = arg("real-pin");
  const todo = [...Array(n).keys()].filter((i) => {
    const p = s.pins[i];
    const wantReal = !stub || String(i) === realOne;
    return !p || (wantReal && p.stub);
  });
  console.log(`4. pin: ${todo.length} response files (${stub ? `stub CIDs${realOne ? `, real pin for sale ${realOne}` : ""}` : "Kleros pinning, parallelism 4"})`);
  let k = 0;
  await pool(todo, 4, async (i) => {
    const sale = ctx.sales[i];
    const wantStub = stub && String(i) !== realOne;
    const p = await pin(responseBytes(sale), `bellwether-${cfg.name}-sale-${String(i).padStart(3, "0")}.json`, { stub: wantStub, verify: !wantStub && String(i) === realOne });
    s.pins[i] = { cid: p.cid, stub: p.stub };
    if (!p.stub) console.log(`  pinned sale ${i}: /ipfs/${p.cid}${p.verified ? " (gateway read-back verified)" : ""}`);
    if (++k % 20 === 0) saveState(net, s);
  });
}
done("pin");

// ------------------------------------------------------------------ 5. close
if ((await epoch()).status === 1) {
  console.log("5. closeEpoch");
  const r = await send(net, ctx.seller, { ...V, functionName: "closeEpoch" }, "close", `closeEpoch ${cfg.name}`);
  s.steps.close = r.transactionHash;
}
done("close");

// ------------------------------------------------------------------ 6. class A: watchdog claim
if (cfg.route === "claim") {
  const ep = await epoch();
  if (ep.claimant === ZERO) {
    if (ep.wordSet) throw new Error("word already set: openClaim would revert TooLate (w1 F1)");
    const watchdog = account("WATCHDOG_PK");
    const cost = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "arbitrationCost", args: [net.arbitratorExtraData] });
    const bond = BigInt(cfg.k) * cost;
    console.log(`6. openClaim by watchdog ${watchdog.address}, bond ${fmtEth(bond)}`);
    const r = await send(net, watchdog, { ...V, functionName: "openClaim", args: [BigInt(s.epoch)], value: bond }, "claim", `openClaim ${cfg.name}`);
    s.steps.claim = r.transactionHash;
  } else console.log(`6. claim open by ${ep.claimant}`);
}
done("claim");

// ------------------------------------------------------------------ 7. VRF
{
  let ep = await epoch();
  const waitLimit = Date.now() + Number(arg("wait-vrf") ?? 900) * 1000;
  if (!ep.wordSet && ep.vrfRequestId === 0n) {
    // w1 F1/F2: requestRandomness needs now >= closedAt + COMMIT_GRACE, and also now >= holdbackEnd when
    // the epoch has no claim (the sample stays unknown while claims are open).
    const grace = await read<bigint>("COMMIT_GRACE");
    let notBefore = ep.closedAt + grace;
    if (ep.claimant === ZERO && ep.holdbackEnd > notBefore) notBefore = ep.holdbackEnd;
    const now = (await pub.getBlock()).timestamp;
    if (now < notBefore) {
      const wait = Number(notBefore - now);
      if (net.isFork) {
        console.log(`7. fork: advancing time ${wait}s to ${ep.claimant === ZERO ? "holdbackEnd" : "closedAt + COMMIT_GRACE"}`);
        await increaseTime(net, wait);
      } else {
        if (Date.now() + (wait + 15) * 1000 > waitLimit)
          throw new Error(`7. requestRandomness allowed from ${new Date(Number(notBefore) * 1000).toISOString()} (in ${wait}s); rerun then (the script resumes here)`);
        process.stdout.write(`7. waiting ${wait}s until requestRandomness is allowed`);
        while ((await pub.getBlock()).timestamp < notBefore) {
          process.stdout.write(".");
          await sleep(10_000);
        }
        console.log("");
      }
    }
    console.log("7. requestRandomness");
    await installArbSysStub(net);
    const r = await send(net, deployer, { ...V, functionName: "requestRandomness", args: [BigInt(s.epoch)] }, "vrf-request", `requestRandomness ${cfg.name}`);
    s.steps.vrfRequest = r.transactionHash;
    saveState(net, s);
    ep = await epoch();
  }
  if (!ep.wordSet) {
    if (net.isFork) {
      const word = BigInt(arg("word") ?? keccak256(toHex(`bellwether-fork-${cfg.name}`)));
      console.log(`7. fork: coordinator delivers word ${word} for request ${ep.vrfRequestId}`);
      await asImpersonated(net, net.vrfCoordinator, (acct) =>
        send(net, acct, { ...V, functionName: "rawFulfillRandomWords", args: [ep.vrfRequestId, [word]] }, "fork-only", "fork: rawFulfillRandomWords"),
      );
    } else {
      const limit = waitLimit;
      process.stdout.write(`7. waiting for VRF fulfilment of request ${ep.vrfRequestId}`);
      while (!(await epoch()).wordSet) {
        if (Date.now() > limit) throw new Error("\nVRF not fulfilled yet; rerun later (the script resumes here)");
        process.stdout.write(".");
        await sleep(10_000);
      }
      console.log("");
    }
    ep = await epoch();
  }
  console.log(`7. word set; audited = ${await read<boolean>("isAudited", [BigInt(s.epoch)])}`);
}
done("vrf");

// ------------------------------------------------------------------ 8. sample
{
  const ep = await epoch();
  if (ep.sampledAt === 0n) {
    console.log("8. drawSample");
    const r = await send(net, deployer, { ...V, functionName: "drawSample", args: [BigInt(s.epoch)] }, "sample", `drawSample ${cfg.name}`);
    s.steps.sample = r.transactionHash;
  }
  const slots = await read<readonly { saleIndex: number }[]>("slotsOf", [BigInt(s.epoch)]);
  s.sample = slots.map((x) => x.saleIndex);
  const court = await read<readonly [number, number, number]>("courts", [BigInt(s.epoch)]);
  console.log(`8. sample (vault sale indices): primary [${s.sample.slice(0, court[0])}] spares [${s.sample.slice(court[0])}]`);
}
done("sample");

// ------------------------------------------------------------------ 9. disclose every drawn slot (primary + spares)
{
  const slots = await read<readonly { saleIndex: number; disclosed: boolean; filed: boolean }[]>("slotsOf", [BigInt(s.epoch)]);
  const page = await read<readonly { buyer: Hex; nonce: Hex }[]>("salesPage", [BigInt(s.epoch), 0n, 10_000n]);
  for (let slot = 0; slot < slots.length; slot++) {
    const sl = slots[slot];
    if (sl.disclosed || sl.filed) continue;
    const i = ctx.byBuyer.get(page[sl.saleIndex].buyer.toLowerCase())!;
    const sale = ctx.sales[i];
    const pinned = s.pins[i];
    if (!pinned) throw new Error(`sale ${i} not pinned`);
    if (pinned.stub && !net.isFork) throw new Error(`sale ${i} has a stub CID on a real network`);
    if (!pinned.stub) {
      // The juror must be able to open the file: read it back through cdn.kleros.link (mismatch = hard stop).
      const v = await verifyIpfs(`/ipfs/${pinned.cid}`, new TextEncoder().encode(responseBytes(sale)), 5);
      if (!v.verified) console.warn(`   WARNING: /ipfs/${pinned.cid} not readable through the gateway yet (${v.verifyNote}); disclosing anyway`);
    }
    const sig = await signReceipt(ctx, i);
    console.log(`9. disclose slot ${slot}: sale ${sl.saleIndex} (showcase ${i}, ${sale.questionId}), /ipfs/${pinned.cid}${pinned.stub ? " [stub]" : ""}`);
    // w1 F1: disclose is seller- or signer-only (the seller account holds gas ETH, see fund-fees.ts).
    await send(net, ctx.seller, { ...V, functionName: "disclose", args: [BigInt(s.epoch), BigInt(slot), sale.responseHash, pinned.cid, sig, proofOf(ctx, i)] }, "disclose", `disclose ${cfg.name} slot ${slot}`);
  }
}
done("disclose");

// ------------------------------------------------------------------ 10. file disputes
{
  const ep = await epoch();
  if (ep.status === 2) {
    const cost = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "arbitrationCost", args: [net.arbitratorExtraData] });
    const [poolBefore, coreBefore] = await Promise.all([read<bigint>("feePool"), pub.getBalance({ address: net.klerosCore })]);
    console.log(`10. fileDisputes (cost ${fmtEth(cost)} each, fee pool ${fmtEth(poolBefore)})`);
    const r = await send(net, deployer, { ...V, functionName: "fileDisputes", args: [BigInt(s.epoch)] }, "file", `fileDisputes ${cfg.name}`);
    s.steps.file = r.transactionHash;
    await syncFiled(net, s, ctx, r.transactionHash);
    // The case file goes in right away: the juror may vote early in the evidence period.
    for (const f of s.filed) await submitEvidence(net, s, f, ctx);
    // Checks: 5-arg DisputeRequest with externalID == disputeID and our templateId; exact cost paid.
    const topic0 = toEventSelector(parseAbiItem("event DisputeRequest(address indexed _arbitrator, uint256 indexed _arbitratorDisputeID, uint256 _externalDisputeID, uint256 _templateId, string _templateUri)"));
    const reqs = r.logs
      .filter((l) => l.address.toLowerCase() === ctx.vault.toLowerCase() && l.topics[0] === topic0)
      .map((l) => decodeEventLog({ abi: disputeRequestAbi, data: l.data, topics: l.topics }).args);
    const primaries = s.filed.filter((f) => f.primary);
    const [poolAfter, coreAfter] = await Promise.all([read<bigint>("feePool"), pub.getBalance({ address: net.klerosCore })]);
    const checks = {
      topic0,
      disputeRequests: reqs.map((a) => ({ arbitrator: a._arbitrator, disputeID: a._arbitratorDisputeID.toString(), externalID: a._externalDisputeID.toString(), templateId: a._templateId.toString(), templateUri: a._templateUri })),
      allExternalEqualsDispute: reqs.length === primaries.length && reqs.every((a) => a._externalDisputeID === a._arbitratorDisputeID),
      allTemplateIdOk: reqs.every((a) => a._templateId === BigInt(d.templateId!)),
      arbitratorOk: reqs.every((a) => a._arbitrator.toLowerCase() === net.klerosCore.toLowerCase()),
      feePoolDelta: (poolBefore - poolAfter).toString(),
      coreBalanceDelta: (coreAfter - coreBefore).toString(),
      expected: (cost * BigInt(primaries.length)).toString(),
      exactCostPaid: poolBefore - poolAfter === cost * BigInt(primaries.length),
    };
    s.checks = { ...(s.checks ?? {}), file: checks };
    console.log(`10. checks: ${JSON.stringify(checks, null, 1)}`);
    if (!checks.allExternalEqualsDispute || !checks.allTemplateIdOk || !checks.arbitratorOk || !checks.exactCostPaid) throw new Error("filing checks failed");
  }
  for (const f of s.filed) console.log(`   dispute ${f.disputeId}: slot ${f.slot}, sale ${f.saleIndex}, ${net.courtUi(f.disputeId)}`);
}
done("file");

// ------------------------------------------------------------------ 11. evidence
for (const f of s.filed) await submitEvidence(net, s, f, ctx);
console.log(`11. case file evidence submitted for ${s.filed.filter((f) => f.evidenceTx).length}/${s.filed.length} disputes`);
console.log(`showcase table: ${writeShowcase(net)}`);
done("evidence");
