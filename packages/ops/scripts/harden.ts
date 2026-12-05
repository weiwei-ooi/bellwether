// Final audit: harden the live deployment before class D, and restore it afterwards (lib/harden.ts says why).
//   tsx scripts/harden.ts --network fork|arbitrumSepolia [--class A]             dry run: prints the state and plan
//   tsx scripts/harden.ts --network arbitrumSepolia --send [--close-empty-epoch [--close-stale-with-sales]]
//       removeConsumer(smoke, B, ffwd) on the shared VRF subscription, withdrawFees(smoke, B) to the deployer,
//       and with --close-empty-epoch: close vault A's stale epoch while it still has 0 sales (class D then runs on
//       the next epoch, which only the seller can close for epochDuration)
//   tsx scripts/harden.ts --network arbitrumSepolia --send --restore             after class D's word: addConsumer back
//   fork only: --deployments arbitrumSepolia (rehearse against the live deployments), --impersonate  send as the deployer through anvil_impersonateAccount (no key needed)
import { getAddress, type Account, type Address } from "viem";
import { arg, assertRpcMatches, flag, loadDeployments, networkFromArgs, NETWORKS, type ClassName, type NetworkName } from "../lib/config.js";
import { clients, fmtEth, send, vaultAbi, vrfAbi } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { closeEmptyEpochPrecheck, closeEmptyEpochResult, notRetired, planHardening, type HardenState } from "../lib/harden.js";
import { getSubscription } from "../lib/vrf.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OPS_DIR } from "../lib/config.js";

const net = networkFromArgs();
await assertRpcMatches(net);
const doSend = flag("send");
const restore = flag("restore");
const impersonate = flag("impersonate");
if (impersonate && !net.isFork) throw new Error("--impersonate is fork-only");
const classVault = (arg("class") ?? "A") as ClassName;
const { pub } = clients(net);
const depName = (arg("deployments") ?? net.name) as NetworkName;
if (!net.isFork && depName !== net.name) throw new Error("a real network uses its own deployments");
const d = loadDeployments(NETWORKS[depName]);
const subId = BigInt(d.vrfSubId ?? "0");
if (!subId) throw new Error("no vrfSubId in the deployments");

const vaults: { name: string; address: Address }[] = [];
for (const [name, v] of Object.entries(d.vaults)) if (v) vaults.push({ name, address: getAddress(v.address) });
try {
  const ff = JSON.parse(readFileSync(join(OPS_DIR, "..", "ffwd", "deployments", `${depName}.json`), "utf8"));
  if (ff.vault?.address) vaults.push({ name: "ffwd", address: getAddress(ff.vault.address) });
} catch {
  /* no ffwd deployment */
}

const deployerAddr: Address = impersonate ? (getAddress(arg("deployer") ?? "0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9")) : account("DEPLOYER_PK").address;
const sender: Account = impersonate ? ({ address: deployerAddr, type: "json-rpc" } as Account) : account("DEPLOYER_PK");
if (impersonate) await pub.request({ method: "anvil_impersonateAccount" as never, params: [deployerAddr] as never });

async function readState(): Promise<HardenState> {
  const sub = await getSubscription(net, subId);
  const pending = (await pub.readContract({ address: net.vrfCoordinator, abi: vrfAbi, functionName: "pendingRequestExists", args: [subId] })) as boolean;
  const read = (address: Address, functionName: string, args: unknown[] = []) => pub.readContract({ address, abi: vaultAbi, functionName, args } as never) as Promise<any>;
  const vs = await Promise.all(
    vaults.map(async (v) => ({ ...v, feePool: (await read(v.address, "feePool")) as bigint, courtPending: BigInt(await read(v.address, "courtPending")), owner: getAddress(await read(v.address, "owner")) })),
  );
  const cv = vaults.find((v) => v.name === classVault);
  if (!cv) throw new Error(`no vault ${classVault}`);
  const e = (await read(cv.address, "currentEpoch")) as bigint;
  const [ep, sales, dur, block] = await Promise.all([read(cv.address, "epochView", [e]), read(cv.address, "salesCount", [e]), read(cv.address, "epochDuration"), pub.getBlock()]);
  return {
    subOwner: getAddress(sub.owner),
    deployer: deployerAddr,
    pendingRequest: pending,
    consumers: sub.consumers,
    vaults: vs,
    classVault,
    current: { epoch: e, sales: sales as bigint, status: Number(ep.status), openedAt: BigInt(ep.openedAt), epochDuration: BigInt(dur), now: block.timestamp },
  };
}

function print(s: HardenState, title: string) {
  console.log(`${title} (${net.name}, block time ${s.current.now})`);
  console.log(`  VRF sub ${subId.toString().slice(0, 12)}…: owner ${s.subOwner}, pendingRequestExists ${s.pendingRequest}`);
  for (const v of s.vaults)
    console.log(`  ${v.name.padEnd(5)} ${v.address} consumer ${s.consumers.some((c) => c.toLowerCase() === v.address.toLowerCase()) ? "yes" : "no "}  feePool ${fmtEth(v.feePool)}  courtPending ${v.courtPending}`);
  const c = s.current;
  console.log(`  ${classVault} current epoch ${c.epoch}: status ${c.status}, ${c.sales} sales, opened ${c.now - c.openedAt}s ago (epochDuration ${c.epochDuration}s)`);
}

const state = await readState();
print(state, "before");
const plan = planHardening(state, { restore, closeEmptyEpoch: flag("close-empty-epoch"), closeStaleWithSales: flag("close-stale-with-sales") });
for (const n of plan.notes) console.log(`  note: ${n}`);
if (plan.refuse) throw new Error(`refusing: ${plan.refuse}`);
if (plan.actions.length === 0) console.log("  plan: nothing to send");
for (const a of plan.actions) console.log(`  plan: ${a.do} ${a.vault} ${a.address}${a.do === "withdrawFees" ? ` ${fmtEth(a.amount)}` : ""}${a.do === "closeEmptyEpoch" ? ` epoch ${a.epoch}${a.sales ? ` WITH its ${a.sales} outsider sale(s) (--close-stale-with-sales)` : ""}` : ""}`);
if (!doSend) {
  console.log("dry run: nothing sent (add --send)");
  process.exit(0);
}
const failures: string[] = [];
if (plan.blocked) failures.push(`closeEpoch ${classVault}: ${plan.blocked}`);
for (const a of plan.actions) {
  if (a.do === "removeConsumer" || a.do === "addConsumer")
    await send(net, sender, { address: net.vrfCoordinator, abi: vrfAbi, functionName: a.do, args: [subId, a.address] }, "harden", `${a.do} ${a.vault}`);
  else if (a.do === "withdrawFees") await send(net, sender, { address: a.address, abi: vaultAbi, functionName: "withdrawFees", args: [deployerAddr, a.amount] }, "harden", `withdrawFees ${a.vault} ${fmtEth(a.amount)}`);
  else {
    // Audit round 2: closeEpoch() closes whatever epoch is current and does not check sales. Re-read right before
    // sending (the plan's read is seconds old), and check the result: the epoch must end Settled and empty.
    const read = (functionName: string, args: unknown[] = []) => pub.readContract({ address: a.address, abi: vaultAbi, functionName, args } as never) as Promise<any>;
    const cur = (await read("currentEpoch")) as bigint;
    const [epNow, salesNow] = await Promise.all([read("epochView", [a.epoch]), read("salesCount", [a.epoch])]);
    const refuse = closeEmptyEpochPrecheck(a.epoch, { currentEpoch: cur, sales: salesNow as bigint, status: Number(epNow.status) }, a.sales);
    if (refuse) {
      failures.push(`closeEpoch ${a.vault}: ${refuse}`);
      console.log(`  REFUSED closeEpoch ${a.vault}: ${refuse}`);
      continue;
    }
    await send(net, sender, { address: a.address, abi: vaultAbi, functionName: "closeEpoch" }, "harden", `closeEpoch ${a.vault} epoch ${a.epoch} (${a.sales ? `${a.sales} outsider sale(s)` : "empty"}, re-checked just before sending)`);
    const [epAfter, salesAfter] = await Promise.all([read("epochView", [a.epoch]), read("salesCount", [a.epoch])]);
    const bad = closeEmptyEpochResult(a.epoch, { status: Number(epAfter.status), sales: salesAfter as bigint }, a.sales);
    if (bad) {
      failures.push(`closeEpoch ${a.vault}: ${bad}`);
      console.log(`  !!! ${bad}`);
    } else
      console.log(
        a.sales
          ? `  ${a.vault} epoch ${a.epoch}: Closed with its ${a.sales} outsider sale(s) (checked after the close); class D must not use it`
          : `  ${a.vault} epoch ${a.epoch}: Settled, 0 sales (checked after the close)`,
      );
  }
}
const after = await readState();
print(after, "after");
if (!restore) {
  const left = after.vaults.filter((v) => v.name !== classVault && after.consumers.some((c) => c.toLowerCase() === v.address.toLowerCase()));
  if (left.length) throw new Error(`still consumers: ${left.map((v) => v.name).join(", ")}`);
  // r8: an audited word delivered before harden keeps courtPending > 0: withdrawFees reverts and anyone can still draw and file.
  for (const v of notRetired(after))
    console.log(
      `  NOT RETIRED: ${v.name} has courtPending ${v.courtPending} (an epoch already audited or claimed): a court case can still be filed on it. Class D on ${classVault} is not affected. Do not mark ${v.name} retired (runbook section 6); tell Wei Wei`,
    );
  if (flag("close-empty-epoch") && after.current.epoch !== state.current.epoch)
    console.log(
      `  class D now runs on ${classVault} epoch ${after.current.epoch}: use ${after.current.epoch} wherever the runbook says 3 (salesCount, verify-epoch --epoch, a watchdog re-run's --epoch). The keeper command takes no epoch flag; it already has --close-early (runbook 3b and 3b')`,
    );
  if (flag("close-empty-epoch") && after.current.epoch !== state.current.epoch && after.current.sales > 0n)
    console.log(`  WARNING: ${classVault} epoch ${after.current.epoch} already holds ${after.current.sales} sale(s) that are not class D's: the keeper will hold it as foreign sales; check with verify-epoch and ask Wei Wei`);
}
if (failures.length) {
  console.log(`FAILED (${failures.length}):`);
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
