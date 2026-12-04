// Audit round 2 (lib/appeal.ts says why): appeal-override check for Bellwether disputes. Read-only by default: prints
// each dispute's period, the jurors' current ruling, the fully funded appeal choices, and whether the ruling is an
// override (only one side funded). The keepers defend automatically (followDispute); this is the conductor's check
// and manual fallback.
//   tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute 240,241,242,243,244            check
//   tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute 240 --send                      fund the defence now (DEPLOYER)
//   tsx scripts/appeal-guard.ts --network arbitrumSepolia --dispute 240 --withdraw                  after the appeal: take back the deployer's contributions
// Exit code 2 when any ruling is an override (publish nothing for that epoch).
import { arg, assertRpcMatches, flag, networkFromArgs } from "../lib/config.js";
import { clients, revertReason, send } from "../lib/chain.js";
import { account } from "../lib/keys.js";
import { DEFAULT_DEFENCE_CAP_WEI, disputeKitAbi, planAppealDefence, readAppealState } from "../lib/appeal.js";

const net = networkFromArgs();
await assertRpcMatches(net);
const ids = (arg("dispute") ?? "").split(",").filter(Boolean).map((s) => BigInt(s));
if (!ids.length) throw new Error("--dispute <id,id,...> is required");
const cap = BigInt(arg("cap-wei") ?? DEFAULT_DEFENCE_CAP_WEI.toString());
const { pub } = clients(net);
const PERIODS = ["evidence", "commit", "vote", "appeal", "execution"];
let overridden = 0;
for (const id of ids) {
  const a = await readAppealState(pub as never, net.klerosCore, id);
  const plan = planAppealDefence(a, cap);
  if (plan.contaminated || (a.overridden && a.coreRuled)) overridden++;
  console.log(
    `dispute ${id}: ${PERIODS[a.period] ?? a.period}${a.coreRuled ? " (ruled)" : ""}, round ${a.rounds}, ruling ${a.ruling}${a.tied ? " (tied)" : ""}${a.overridden ? " OVERRIDDEN" : ""}` +
      `${a.period === 3 ? `, funded [${a.funded.join(",")}], appeal ends ${a.appealEnd} (now ${a.now}), appealCost ${a.appealCost}` : ""}`,
  );
  if (plan.alert) console.log(`  ALERT ${plan.alert}`);
  if (plan.fund) {
    console.log(`  DEFENCE NEEDED: fund choice ${plan.fund.choice} with ${plan.fund.value} wei (${plan.fund.why})`);
    if (flag("send")) await send(net, account("DEPLOYER_PK"), { address: a.disputeKit, abi: disputeKitAbi, functionName: "fundAppeal", args: [id, plan.fund.choice], value: plan.fund.value }, "appeal-defence", `fundAppeal(${id}, ${plan.fund.choice}) defence`);
    else console.log("  dry run: add --send (the keeper also does this on its next tick)");
  }
  if (flag("withdraw") && a.coreRuled) {
    const me = account("DEPLOYER_PK");
    for (let round = 0n; round < a.rounds; round++)
      for (const choice of [1n, 2n]) {
        const call = { address: a.disputeKit, abi: disputeKitAbi, functionName: "withdrawFeesAndRewards", args: [id, me.address, round, choice] } as const;
        try {
          const { result } = await pub.simulateContract({ ...call, account: me } as never);
          if (!result) continue;
          await send(net, me, call as never, "appeal-defence", `withdrawFeesAndRewards(${id}, round ${round}, choice ${choice}) ${result} wei`);
        } catch (e) {
          console.log(`  withdraw round ${round} choice ${choice}: nothing (${revertReason(e)})`);
        }
      }
  }
}
if (overridden) {
  console.log(`${overridden} ruling(s) decided by single-sided appeal funding: CONTAMINATED, do not publish r-hat or sync ENS without Wei Wei`);
  process.exit(2);
}
