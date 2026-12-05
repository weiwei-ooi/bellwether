// Fallback for class D and the escrow run (class D runbook, section 5): if the outside Kleros testnet bot does not draw
// jurors, anyone may run the two public Kleros steps it runs (SortitionModule.passPhase, KlerosCore.draw), paying only
// gas. Read-only unless --send. Each --send run does the next step only, so run it again until it says "done":
//   staking -> generating (asks Kleros's own random-number source), generating -> drawing (once that number has arrived),
//   draw jurors for the listed cases, drawing -> staking. DEPLOYER pays the gas.
//   BELLWETHER_LIVE=1 tsx scripts/self-draw.ts --network arbitrumSepolia --dispute 245,246,247           check
//   BELLWETHER_LIVE=1 tsx scripts/self-draw.ts --network arbitrumSepolia --dispute 245,246,247 --send    next step
// It helps only when the drawing bot is down. The jurors drawn still have to vote.
import { parseAbi, type Address } from "viem";
import { arg, assertRpcMatches, flag, networkFromArgs } from "../lib/config.js";
import { clients, coreAbi, revertReason, send } from "../lib/chain.js";
import { account } from "../lib/keys.js";

const smAbi = parseAbi([
  "function phase() view returns (uint8)",
  "function disputesWithoutJurors() view returns (uint256)",
  "function lastPhaseChange() view returns (uint256)",
  "function minStakingTime() view returns (uint256)",
  "function passPhase()",
]);
const drawAbi = parseAbi(["function sortitionModule() view returns (address)", "function draw(uint256 disputeID, uint256 iterations) returns (uint256)"]);

const net = networkFromArgs();
await assertRpcMatches(net);
const ids = (arg("dispute") ?? "").split(",").filter(Boolean).map((s) => BigInt(s));
if (!ids.length) throw new Error("--dispute <id,id,...> is required");
const { pub } = clients(net);
const sm = (await pub.readContract({ address: net.klerosCore, abi: drawAbi, functionName: "sortitionModule" })) as Address;
const read = (functionName: "phase" | "disputesWithoutJurors" | "lastPhaseChange" | "minStakingTime") =>
  pub.readContract({ address: sm, abi: smAbi, functionName }) as Promise<number | bigint>;
const PHASES = ["staking", "generating", "drawing"];
const PERIODS = ["evidence", "commit", "vote", "appeal", "execution"];

/** Seats already filled in the case's current round: draw(id, 0) draws nothing and returns that count. Evidence period only. */
async function seats(id: bigint): Promise<string> {
  try {
    const { result } = await pub.simulateContract({ address: net.klerosCore, abi: drawAbi, functionName: "draw", args: [id, 0n], account: sm });
    return `${result} juror seat(s) filled`;
  } catch {
    return "seats not readable";
  }
}
async function showCases() {
  for (const id of ids) {
    const d = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "disputes", args: [id] });
    console.log(`  case ${id}: ${PERIODS[d[2]] ?? d[2]}${d[2] === 0 ? `, ${await seats(id)}` : ""}`);
  }
}

const phase = Number(await read("phase"));
const waiting = BigInt(await read("disputesWithoutJurors"));
console.log(`Kleros draw phase: ${PHASES[phase] ?? phase}; cases still waiting for jurors (all courts, not only ours): ${waiting}`);
await showCases();
const go = flag("send");
const me = go ? account("DEPLOYER_PK") : undefined;
const passPhase = (label: string) => send(net, me!, { address: sm, abi: smAbi, functionName: "passPhase" }, "self-draw", label);

if (phase === 0) {
  const since = (await pub.getBlock()).timestamp - BigInt(await read("lastPhaseChange"));
  const min = BigInt(await read("minStakingTime"));
  if (waiting === 0n) console.log("done: no case is waiting for jurors. Send nothing.");
  else if (since < min) console.log(`next: wait ${min - since} s, then run again (Kleros's minimum staking time)`);
  else if (!go) console.log("next: passPhase (staking -> generating). Add --send to do it.");
  else {
    await passPhase("passPhase staking -> generating");
    console.log("Run again in about 5 min, once Kleros's random number has arrived.");
  }
} else if (phase === 1) {
  try {
    await pub.simulateContract({ address: sm, abi: smAbi, functionName: "passPhase", account: me?.address ?? sm });
  } catch (e) {
    console.log(`next: wait. The random number has not arrived yet (${revertReason(e)}). If this lasts over 30 min, Kleros's random-number source is down too: stop and tell Wei Wei.`);
    process.exit(0);
  }
  if (!go) console.log("next: passPhase (generating -> drawing). Add --send to do it.");
  else {
    await passPhase("passPhase generating -> drawing");
    console.log("Run again now to draw the jurors.");
  }
} else if (phase === 2) {
  if (!go) console.log("next: draw jurors for each listed case still in evidence, then passPhase (drawing -> staking). Add --send to do it.");
  else {
    for (const id of ids) {
      const d = await pub.readContract({ address: net.klerosCore, abi: coreAbi, functionName: "disputes", args: [id] });
      if (d[2] !== 0) continue;
      // Stops by itself once every seat is filled; 20 tries leaves room for draws the dispute kit rejects.
      await send(net, me!, { address: net.klerosCore, abi: drawAbi, functionName: "draw", args: [id, 20n] }, "self-draw", `draw(${id}, 20)`);
    }
    console.log("After drawing:");
    await showCases();
    const left = BigInt(await read("disputesWithoutJurors"));
    if (left === 0n) {
      await passPhase("passPhase drawing -> staking");
      console.log("done: jurors drawn. The keeper moves the cases on by itself.");
    } else
      console.log(
        `${left} case(s) in Kleros still lack jurors (they may be other people's cases). If every listed case above shows all its seats filled (3 in court 8), ` +
          "our part is done: the keeper moves our cases on by itself. Otherwise run again once; if the seats still do not fill, stop and tell Wei Wei.",
      );
  }
}
