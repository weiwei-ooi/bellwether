// Watchdog CLI.
//   tsx scripts/run.ts --network fork|arbitrumSepolia --vault A --seller http://127.0.0.1:4021
//                      [--deployments arbitrumSepolia] [--receipts-dir DIR] [--epoch N] [--buy 5] [--max-bond-eth 0.01] [--no-pin] [--dry-run] [--poll 30]
//                      [--fork-close]   (fork rehearsal only: warp past epochDuration and close the epoch while waiting)
// The watchdog key is WATCHDOG_PK (packages/ops/lib/keys.ts); it needs USDC for --buy answers
// (packages/buyers scripts/fund.ts --watchdog N) and ETH for the bond + gas (packages/ops fund-fees).
import { parseEther, type Address } from "viem";
import { asImpersonated, increaseTime, send, vaultAbi } from "../../ops/lib/chain.js";
import { arg, flag, networkFromArgs, assertRpcMatches } from "../../ops/lib/config.js";
import { account } from "../../ops/lib/keys.js";
import { targetFromArgs } from "../../buyers/src/target.js";
import { liveMessagesApi } from "../src/agent.js";
import { runWatchdog } from "../src/run.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
const target = targetFromArgs(net);
const res = await runWatchdog({
  net,
  target,
  account: account("WATCHDOG_PK"),
  epoch: arg("epoch") !== undefined ? BigInt(arg("epoch")!) : undefined,
  buy: Number(arg("buy") ?? 5),
  receiptsDir: arg("receipts-dir") ?? process.env.WATCHDOG_RECEIPTS_DIR,
  api: liveMessagesApi(),
  maxBond: parseEther(arg("max-bond-eth") ?? "0.01"),
  pinStub: flag("no-pin") || net.isFork,
  dryRun: flag("dry-run"),
  pollMs: Number(arg("poll") ?? 30) * 1000,
  onWaiting:
    flag("fork-close") && net.isFork
      ? async () => {
          // Rehearsal stand-in for the keeper: anyone may close once epochDuration has passed.
          await increaseTime(net, 3601);
          const anyone = "0x00000000000000000000000000000000000c105e" as Address;
          await asImpersonated(net, anyone, (a) => send(net, a, { address: target.vault, abi: vaultAbi, functionName: "closeEpoch" }, "fork-close"));
        }
      : undefined,
});
console.log(JSON.stringify({ epoch: res.epoch, judgments: res.agent.judgments, claim: res.claim, note: res.note }, null, 2));
