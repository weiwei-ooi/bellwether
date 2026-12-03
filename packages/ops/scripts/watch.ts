// Watches filed cases and finishes each epoch. Every action is permissionless and simulated first.
//   Kleros side: executeRuling when a dispute sits in the execution period unruled; passPeriod when a
//                period's time is up and the core accepts it (simulation succeeds).
//   Vault side:  replaceRefused for a ruling-0 slot (tops up the fee pool by the missing cost, capped), then
//                the case-file evidence for the new dispute; finalize; distribute in batches of 50; release.
//   tsx scripts/watch.ts --network fork|arbitrumSepolia [--class smoke|A|B] [--loop <seconds>]
//   Fork only: --simulate-rulings  impersonate KlerosCore and call vault.rule() with the intended label
//              (cheat -> 1 "not as promised", honest -> 2), --refuse <disputeId,...> rules those 0 first.
import { arg, CLASS_CONFIG, CLASSES, flag, loadDeployments, networkFromArgs, readJson, statePath, type ClassName } from "../lib/config.js";
import { clients, fmtEth, fmtUsdc, sleep, usdcAbi, vaultAbi } from "../lib/chain.js";
import { distributeAll, finalizeEpoch, followDispute, PERIODS, progressCourt, releaseEpoch, STATUS } from "../lib/lifecycle.js";
import { context, saveState, submitEvidence, syncFiled, writeShowcase, type ClassState } from "../lib/flow.js";
import { account } from "../lib/keys.js";

const net = networkFromArgs();
const { pub } = clients(net);
const d = loadDeployments(net);
const deployer = account("DEPLOYER_PK");
const only = arg("class") as ClassName | undefined;
const refuse = new Set((arg("refuse") ?? "").split(",").filter(Boolean));
/** Max ETH one spare's fee-pool top-up may take from the deployer (--max-topup <wei>, default 0.005 ETH). */
const TOPUP_CAP = BigInt(arg("max-topup") ?? 5_000_000_000_000_000n);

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
    for (const f of s.filed) {
      const id = BigInt(f.disputeId);
      const simulate =
        net.isFork && flag("simulate-rulings") ? { ruling: refuse.has(f.disputeId) && !s.steps[`refused-${f.disputeId}`] ? 0n : f.cheat ? 1n : 2n } : undefined;
      const r = await followDispute(net, deployer, ctx.vault, id, simulate);
      if (r.vaultRuled) f.ruling = r.vaultRuling;
      if (r.action?.name === "simulated" && r.vaultRuling === 0) s.steps[`refused-${f.disputeId}`] = true;
      console.log(
        `  dispute ${id} (slot ${f.slot}, ${f.cheat ? "cheat" : "honest"}): core ${PERIODS[r.period]}${r.coreRuled ? " ruled" : ""}, current ruling ${r.currentRuling}` +
          `${r.period < 4 ? `, period ends in ${r.left}s` : ""}; vault ${r.vaultRuled ? `ruling ${r.vaultRuling}` : "unruled"}` +
          `${r.action?.note ? ` (${r.action.name} ${r.action.note})` : ""}`,
      );
    }
    saveState(net, s);

    // ---- Vault side
    ep = await read("epochView", [e]);
    if (ep.status === 3) {
      const p = await progressCourt(net, deployer, ctx.vault, e, TOPUP_CAP, c);
      if (p.kind === "replaced") {
        console.log(`  slot ${p.slot}: ruling 0 -> replaceRefused with spare slot ${p.spare}${p.topUp ? ` (fee pool topped up ${fmtEth(p.topUp)})` : ""}`);
        await syncFiled(net, s, ctx, p.receipt.transactionHash);
        for (const f of s.filed) await submitEvidence(net, s, f, ctx);
      } else if (p.kind === "ready") {
        await finalizeEpoch(net, deployer, ctx.vault, e, c);
        ep = await read("epochView", [e]);
        console.log(`  finalized: liable ${ep.liable} / decided ${ep.decided}`);
      }
    }
    if (ep.status === 4) {
      s.refunds ??= [];
      for (const r of await distributeAll(net, deployer, ctx.vault, e, c)) s.refunds.push({ tx: r.transactionHash, count: r.logs.length });
      saveState(net, s);
      ep = await read("epochView", [e]);
    }
    if (ep.status === 5 && !ep.released) {
      const r = await releaseEpoch(net, deployer, ctx.vault, e, c);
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
