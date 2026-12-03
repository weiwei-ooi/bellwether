// FORK ONLY. Full keeper state machine on an anvil fork of Arbitrum Sepolia with the real deployments:
//   fake seller store (10 x402-path sales into vault A's open epoch) -> keeper commits + closes -> watchdog
//   claim -> keeper: VRF (simulated coordinator), sample, disclose, file, Case files -> simulated KlerosCore
//   rulings with one refusal -> replaceRefused (fee pool topped up from the deployer) + spare Case file ->
//   finalize -> distribute -> release. Night-1 epochs are followed (and, with --refuse, a night-1 spare too).
//   anvil --port 8552 --fork-url https://sepolia-rollup.arbitrum.io/rpc --base-fee 20000000 --gas-price 20000000 --no-priority-fee
//   FORK_RPC_URL=http://127.0.0.1:8552 tsx scripts/fork-e2e.ts
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Address } from "viem";
import { NETWORKS, readJson } from "../../ops/lib/config.js";
import { arbitrationCost, vaultReader } from "../../ops/lib/lifecycle.js";
import { anvil, clients, increaseTime, send, usdcAbi, vaultAbi } from "../../ops/lib/chain.js";
import { account } from "../../ops/lib/keys.js";
import { KEEPER_DIR } from "../src/keeper.js";
import type { KeeperStatus } from "../src/status.js";

const net = NETWORKS.fork;
if (!net.rpcUrl.includes("127.0.0.1") && !net.rpcUrl.includes("localhost")) throw new Error("fork-e2e needs a local anvil (FORK_RPC_URL)");
const { pub } = clients(net);
const D = readJson<{ vaults: Record<string, { address: Address }> }>(join(KEEPER_DIR, "..", "ops", "deployments", "arbitrumSepolia.json"), null as never);
const A = D.vaults.A.address;
const vr = vaultReader(net, A);
const dataDir = join(KEEPER_DIR, "data", "fork-e2e");
const storeDir = join(dataDir, "store");
if (process.argv.includes("--fresh")) rmSync(dataDir, { recursive: true, force: true });
const statusFile = join(dataDir, "keeper-status-fork-arbitrumSepolia.json");
const status = () => readJson<KeeperStatus>(statusFile, null as never);
const epochOf = (s: KeeperStatus, cls: string, e: string) => s.vaults.find((v) => v.cls === cls)!.epochs.find((x) => x.epoch === e)!;
let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) failures++;
};
const tsx = (script: string, args: string[]) => {
  const out = execFileSync("npx", ["tsx", script, "--network", "fork", "--deployments", "arbitrumSepolia", ...args], {
    cwd: KEEPER_DIR,
    env: { ...process.env, FORK_RPC_URL: net.rpcUrl },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 900_000,
  });
  for (const l of out.split("\n")) if (l.trim()) console.log(`   | ${l}`);
  return out;
};
const keeper = (extra: string[] = []) => tsx("src/main.ts", ["--once", "--no-pin", "--store-dir", storeDir, "--data-dir", dataDir, "--min-sales", "A:10", ...extra]);

// 0. the epoch under test: vault A's open epoch
const E = await vr.currentEpoch();
check((await vr.epoch(E)).status === 1, `vault A epoch ${E} is Open`);
console.log(`\n--- 1. fake seller store: 10 sales into A epoch ${E}`);
tsx("scripts/fake-store.ts", ["--class", "A", "--count", "10", "--store-dir", storeDir]);
check((await vr.salesCount(E)) === 10n, "10 sales on chain");

console.log("\n--- 2. keeper: commit root + close (epoch is past its epochDuration)");
keeper();
let ep = await vr.epoch(E);
check(ep.status === 2, "epoch Closed");
check(ep.responseRoot !== `0x${"0".repeat(64)}`, `root committed ${ep.responseRoot}`);

console.log("\n--- 3. watchdog claim (the watchdog agent's job; done here by hand) + COMMIT_GRACE");
const watchdog = account("WATCHDOG_PK");
await anvil(pub as never, "anvil_setBalance", [watchdog.address, "0xDE0B6B3A7640000"]);
const cost = await arbitrationCost(net);
const [k] = [await vr.read<number>("k")];
await send(net, watchdog, { address: A, abi: vaultAbi, functionName: "openClaim", args: [E], value: BigInt(Math.min(Number(k), 10)) * cost }, "fork-only", "fork: watchdog openClaim");
keeper(); // must wait: COMMIT_GRACE
check(/COMMIT_GRACE/.test(epochOf(status(), "A", E.toString()).next ?? ""), `keeper waits for COMMIT_GRACE: ${epochOf(status(), "A", E.toString()).next}`);
await increaseTime(net, Number(await vr.read<bigint>("COMMIT_GRACE")));

console.log("\n--- 4. keeper: VRF (simulated), sample, disclose, file, Case files");
keeper(["--simulate-vrf"]);
let s = epochOf(status(), "A", E.toString());
check(s.status === "InCourt", `InCourt (${s.status})`);
check(s.disputes.length === 5, `5 disputes filed (${s.disputes.map((d) => d.disputeId).join(",")})`);
check(s.disputes.every((d) => !!d.evidenceTx && d.evidenceName?.startsWith("Case file: sale ")), "every dispute has its Case file evidence");
const slots = await vr.slots(E);
check(slots.every((x) => x.disclosed), `all ${slots.length} drawn slots disclosed (primary + spares)`);

console.log("\n--- 5. rulings: first keeper dispute refused (0) once, plus night-1 dispute 227");
const refused = s.disputes[0].disputeId;
keeper(["--simulate-rulings", "--refuse", `${refused},227`]);
for (let i = 0; i < 3; i++) {
  s = epochOf(status(), "A", E.toString());
  if (s.status === "Settled" && s.released) break;
  keeper(["--simulate-rulings"]);
}
s = epochOf(status(), "A", E.toString());
check(s.disputes.length === 6, `spare filed after the refusal (${s.disputes.length} disputes)`);
check(s.disputes.every((d) => !!d.evidenceTx), "spare got its Case file");
check(BigInt(s.feeTopUpWei) > 0n, `fee pool topped up from the deployer for the spare (${s.feeTopUpWei} wei)`);
check(s.status === "Settled" && s.released, `epoch Settled and released (${s.status}, released ${s.released})`);
ep = await vr.epoch(E);
const active = s.disputes.filter((d) => d.ruling !== 0);
const liable = active.filter((d) => d.mode === "cheat").length;
check(ep.liable === liable && ep.decided === active.length, `harm rate ${ep.liable}/${ep.decided} == cheats among decided slots ${liable}/${active.length}`);
check(ep.paidOut === (20_000n * BigInt(ep.liable) * 10n) / BigInt(ep.decided) || ep.paidOut === 10n * ((20_000n * BigInt(ep.liable)) / BigInt(ep.decided)), `refunds paid ${ep.paidOut} base units`);
const sellerAddr = await vr.read<Address>("seller");
console.log(`   seller USDC now ${await pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [sellerAddr] })}`);

console.log("\n--- 6. night-1 epochs followed to the end (never re-filed)");
const st = status();
for (const cls of ["smoke", "A", "B"]) {
  const n1 = epochOf(st, cls, "0");
  check(n1.origin === "night1", `${cls} epoch 0 is night-1`);
  check(n1.status === "Settled" && (n1.released || n1.revenueUsdc === n1.refunds.paidOutUsdc), `${cls} epoch 0 Settled + released or fully refunded (${n1.status}, released ${n1.released}), harm ${n1.harmRate.liable}/${n1.harmRate.decided}`);
  check(!n1.txs.some((t) => /^(commit|close|file|disclose)/.test(t.step)), `${cls} epoch 0: no commit/close/disclose/file by the keeper`);
}
const a0 = epochOf(st, "A", "0");
check(a0.disputes.length === 6 && a0.disputes.every((d) => !!d.evidenceTx), `A night-1 spare after refusing 227 has its Case file (${a0.disputes.length} disputes)`);

console.log("\n--- 7. idempotent: one more tick sends nothing");
const before = st.vaults.flatMap((v) => v.epochs.flatMap((e) => e.txs)).length;
keeper(["--simulate-rulings", "--simulate-vrf"]);
const after = status().vaults.flatMap((v) => v.epochs.flatMap((e) => e.txs)).length;
check(before === after, `no new transactions (${before} -> ${after})`);

console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILURE(S)`}; status: ${statusFile}`);
process.exit(failures ? 1 : 0);
