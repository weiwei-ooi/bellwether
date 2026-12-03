// Watches filed cases and finishes each epoch. Every action is permissionless and simulated first.
//   Kleros side: executeRuling when a dispute sits in the execution period unruled; passPeriod when a
//                period's time is up and the core accepts it (simulation succeeds).
//   Vault side:  replaceRefused for a ruling-0 slot (tops up the fee pool by the missing cost), then
//                the case-file evidence for the new dispute; finalize; distribute in batches of 50; release.
//   tsx scripts/watch.ts --network fork|arbitrumSepolia [--class smoke|A|B] [--loop <seconds>]
//   Fork only: --simulate-rulings  impersonate KlerosCore and call vault.rule() with the intended label
//              (cheat -> 1 "not as promised", honest -> 2), --refuse <disputeId,...> rules those 0 first.
import { arg, CLASS_CONFIG, CLASSES, flag, loadDeployments, networkFromArgs, readJson, statePath, type ClassName } from "../lib/config.js";
import { asImpersonated, clients, coreAbi, fmtEth, fmtUsdc, revertReason, send, sleep, usdcAbi, vaultAbi } from "../lib/chain.js";
import { context, saveState, submitEvidence, syncFiled, writeShowcase, type ClassState } from "../lib/flow.js";
import { account } from "../lib/keys.js";

const net = networkFromArgs();
const { pub } = clients(net);
const d = loadDeployments(net);
const deployer = account("DEPLOYER_PK");
const only = arg("class") as ClassName | undefined;
const refuse = new Set((arg("refuse") ?? "").split(",").filter(Boolean));
const PERIODS = ["evidence", "commit", "vote", "appeal", "execution"];
const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"];

async function tick(): Promise<boolean> {
  let allDone = true;
  for (const c of CLASSES) {
    if (only && c !== only) continue;
    const s = readJson<ClassState | null>(statePath(net, c), null);
    if (!s || !s.filed.length) continue;
    const ctx = context(net, d, CLASS_CONFIG[c]);
    const V = { address: ctx.vault, abi: vaultAbi } as const;
    const read = <T>(functionName: string, args: unknown[] = []) => pub.readContract({ ...V, functionName, args } as never) as Promise<T>;
    const e = BigInt(s.epoch);
    let ep = await read<{ status: number; liable: number; decided: number; paidOut: bigint; revenue: bigint; released: boolean }>("epochView", [e]);
    console.log(`== ${c}: epoch ${s.epoch} ${STATUS[ep.status]}`);
    // Every filed dispute (primary or spare) gets its one "Case file" evidence item (idempotent catch-up).
    for (const f of s.filed) await submitEvidence(net, s, f, ctx);

    // ---- Kleros side
    const now = (await pub.getBlock()).timestamp;
    for (const f of s.filed) {
      const id = BigInt(f.disputeId);
      const [court, , period, ruled, lastChange] = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "disputes", args: [id] });
      const [cur] = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "currentRuling", args: [id] });
      const v = await read<readonly [bigint, number, boolean, boolean, number]>("disputes", [id]);
      const vaultRuled = v[3];
      if (vaultRuled) f.ruling = v[4];
      const times = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "getTimesPerPeriod", args: [court] });
      const left = period < 4 ? Number(lastChange + times[period] - now) : 0;
      console.log(
        `  dispute ${id} (slot ${f.slot}, ${f.cheat ? "cheat" : "honest"}): core ${PERIODS[period]}${ruled ? " ruled" : ""}, current ruling ${cur}` +
          `${period < 4 ? `, period ends in ${left}s` : ""}; vault ${vaultRuled ? `ruling ${v[4]}` : "unruled"}`,
      );
      if (vaultRuled) continue;
      if (net.isFork && flag("simulate-rulings")) {
        const ruling = refuse.has(f.disputeId) && !s.steps[`refused-${f.disputeId}`] ? 0n : f.cheat ? 1n : 2n;
        await asImpersonated(net, net.klerosCore, (core) =>
          send(net, core, { ...V, functionName: "rule", args: [id, ruling] }, "fork-only", `fork: KlerosCore rule(${id}, ${ruling})`),
        );
        if (ruling === 0n) s.steps[`refused-${f.disputeId}`] = true;
        f.ruling = Number(ruling);
        continue;
      }
      const tryCall = async (functionName: "executeRuling" | "passPeriod") => {
        try {
          await pub.simulateContract({ address: net.klerosCore, abi: coreAbi, functionName, args: [id], account: deployer });
        } catch (err) {
          console.log(`    ${functionName}(${id}) not possible yet: ${revertReason(err)}`);
          return;
        }
        await send(net, deployer, { address: net.klerosCore, abi: coreAbi, functionName, args: [id] }, "watch", `${functionName}(${id})`);
      };
      if (period === 4 && !ruled) await tryCall("executeRuling");
      else if (period < 4 && left <= 0) await tryCall("passPeriod");
    }
    saveState(net, s);

    // ---- Vault side
    ep = await read("epochView", [e]);
    if (ep.status === 3) {
      const [primary, m, nextSpare] = await read<readonly [number, number, number]>("courts", [e]);
      const slots = await read<readonly { disputeId: bigint; replacedByPlus1: number; filed: boolean }[]>("slotsOf", [e]);
      let ready = true;
      for (let p = 0; p < primary; p++) {
        let a = p;
        while (slots[a].replacedByPlus1 !== 0) a = slots[a].replacedByPlus1 - 1;
        const dv = await read<readonly [bigint, number, boolean, boolean, number]>("disputes", [slots[a].disputeId]);
        if (!dv[3]) {
          ready = false;
          continue;
        }
        if (dv[4] === 0 && nextSpare < m) {
          const cost = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "arbitrationCost", args: [net.arbitratorExtraData] });
          const pool = await read<bigint>("feePool");
          if (pool < cost)
            await send(net, deployer, { ...V, functionName: "fundFees", value: cost - pool }, "replace", `fundFees ${c} (spare)`);
          console.log(`  slot ${p}: ruling 0 -> replaceRefused with spare slot ${nextSpare}`);
          const r = await send(net, deployer, { ...V, functionName: "replaceRefused", args: [e, BigInt(p)] }, "replace", `replaceRefused ${c} slot ${p}`);
          await syncFiled(net, s, ctx, r.transactionHash);
          for (const f of s.filed) await submitEvidence(net, s, f, ctx);
          ready = false;
          break; // re-read state next tick
        }
      }
      if (ready) {
        await send(net, deployer, { ...V, functionName: "finalize", args: [e] }, "payout", `finalize ${c}`);
        ep = await read("epochView", [e]);
        console.log(`  finalized: liable ${ep.liable} / decided ${ep.decided}`);
      }
    }
    if (ep.status === 4) {
      s.refunds ??= [];
      while ((await read<{ status: number }>("epochView", [e])).status === 4) {
        const r = await send(net, deployer, { ...V, functionName: "distribute", args: [e, 50n] }, "payout", `distribute ${c}`);
        s.refunds.push({ tx: r.transactionHash, count: r.logs.length });
        saveState(net, s);
      }
      ep = await read("epochView", [e]);
    }
    if (ep.status === 5 && !ep.released) {
      const r = await send(net, deployer, { ...V, functionName: "release", args: [e] }, "payout", `release ${c}`);
      s.steps.release = r.transactionHash;
      ep = await read("epochView", [e]);
    }
    if (ep.status === 5) {
      const [buyerBals, sellerBal, vaultBal] = await Promise.all([
        Promise.all(ctx.buyers.map((b) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [b] }))),
        pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [ctx.seller.address] }),
        pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [ctx.vault] }),
      ]);
      const refunded = buyerBals.reduce((a, b) => a + b, 0n);
      const owed = await read<bigint>("totalOwed");
      const summary = {
        harmRate: `${ep.liable}/${ep.decided}`,
        revenue: fmtUsdc(ep.revenue),
        paidOutToBuyers: fmtUsdc(ep.paidOut),
        buyersNowHold: fmtUsdc(refunded),
        perBuyerRefund: fmtUsdc((20_000n * BigInt(ep.liable)) / BigInt(ep.decided)),
        sellerHolds: fmtUsdc(sellerBal),
        vaultHolds: fmtUsdc(vaultBal),
        owed: fmtUsdc(owed),
        refundTxs: (s.refunds ?? []).map((r) => r.tx),
        releaseTx: s.steps.release,
        feePoolLeft: fmtEth(await read<bigint>("feePool")),
      };
      s.checks = { ...(s.checks ?? {}), settled: summary };
      console.log(`  settled: ${JSON.stringify(summary, null, 1)}`);
      if (ep.paidOut + sellerBal !== ep.revenue && owed === 0n) console.warn("  WARNING: paidOut + seller != revenue");
    } else allDone = false;
    saveState(net, s);
  }
  writeShowcase(net);
  return allDone;
}

const loop = Number(arg("loop") ?? 0);
for (;;) {
  const done = await tick();
  if (done || !loop) break;
  await sleep(loop * 1000);
}
