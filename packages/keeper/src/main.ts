// tsx src/main.ts --network fork|arbitrumSepolia [--deployments arbitrumSepolia] (--once | --loop <seconds>)
//   [--class A[,B]]            only these vaults
//   [--store-dir <dir>]        seller store directory (default packages/seller/data, or SELLER_DATA_DIR)
//   [--data-dir <dir>]         keeper state + status directory (default packages/keeper/data)
//   [--min-sales A:60,B:5]     keep an Open epoch open until it has that many sales (an epoch past its
//                              epochDuration closes at its first sale otherwise)
//   [--close-early]            close as soon as the seller may (n >= k) instead of after epochDuration
//   [--commit-lead <s>]        commit the root this long before the epoch is due (default 300)
//   [--max-topup <wei>]        fee-pool top-up cap per epoch (default 0.005 ETH)
//   [--max-spend <wei>]        fee-pool top-up cap across ALL epochs of this state file (default 0.01 ETH)
//   [--min-deployer-balance <wei>]  no VRF request, filing or top-up below this deployer balance (default 0.002 ETH)
//   [--file-foreign]           also pay VRF + court fees for a Closed epoch with no seller-store record (off)
//   [--allow-foreign]          close an Open epoch even if some of its sales are in no seller-store record (off:
//                              such sales cannot be disclosed and are ruled liable if sampled; final audit)
//   A real network needs --class (F2) and the pinned night-1 ops state (W2-R5); BELLWETHER_STATE_DIR is refused.
//   fork only: [--no-pin] stub CIDs, [--simulate-vrf] play the VRF coordinator,
//              [--simulate-rulings] KlerosCore rules (cheat 1, honest 2), [--refuse <disputeId,...>] rule 0 first.
import { join } from "node:path";
import { arg, flag, networkFromArgs, NETWORKS, readJson, statePath, type ClassName, type NetworkName, assertRpcMatches } from "../../ops/lib/config.js";
import type { ClassState } from "../../ops/lib/flow.js";
import { assertLiveNight1, assertLiveScope } from "./night1.js";
import { sleep } from "../../ops/lib/chain.js";
import { Keeper, KEEPER_DIR } from "./keeper.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
const once = flag("once");
const loop = Number(arg("loop") ?? 0);
if (!once && !loop) throw new Error("--once or --loop <seconds>");
const deployments = (arg("deployments") ?? net.name) as NetworkName;
const only = arg("class") ? (arg("class")!.split(",") as ClassName[]) : undefined;
if (!net.isFork) {
  assertLiveScope(net.isFork, only);
  assertLiveNight1(deployments, process.env, (cls) => readJson<ClassState | null>(statePath(NETWORKS[deployments], cls), null));
}
const k = new Keeper({
  net,
  deployments,
  storeDir: arg("store-dir"),
  dataDir: arg("data-dir") ?? join(KEEPER_DIR, "data"),
  only,
  simulateVrf: flag("simulate-vrf"),
  simulateRulings: flag("simulate-rulings"),
  refuse: new Set((arg("refuse") ?? "").split(",").filter(Boolean)),
  stubPins: flag("no-pin"),
  topUpCap: BigInt(arg("max-topup") ?? 5_000_000_000_000_000n),
  spendCap: BigInt(arg("max-spend") ?? 10_000_000_000_000_000n),
  minDeployerBalance: BigInt(arg("min-deployer-balance") ?? 2_000_000_000_000_000n),
  fileForeign: flag("file-foreign"),
  allowForeign: flag("allow-foreign"),
  closeEarly: flag("close-early"),
  minSales: Object.fromEntries(
    (arg("min-sales") ?? "")
      .split(",")
      .filter(Boolean)
      .map((x) => x.split(":"))
      .map(([c, n]) => [c, Number(n)]),
  ),
  commitLead: BigInt(arg("commit-lead") ?? 300),
});
console.log(`keeper on ${net.name} (deployments ${k.o.deployments}), store ${k.store.file}, status ${k.statusPath}`);
for (;;) {
  const t0 = Date.now();
  try {
    const s = await k.tick();
    for (const v of s.vaults)
      for (const e of v.epochs) console.log(`  ${v.cls} epoch ${e.epoch} [${e.origin}] ${e.status}: ${e.next ?? ""}${e.lastError ? ` | error: ${e.lastError}` : ""}${e.appealAlerts?.length ? ` | APPEAL: ${e.appealAlerts.join(" ; ")}` : ""}`);
  } catch (err) {
    console.log(`tick failed: ${(err as Error).message}`);
  }
  if (once) break;
  await sleep(Math.max(0, loop * 1000 - (Date.now() - t0)));
}
