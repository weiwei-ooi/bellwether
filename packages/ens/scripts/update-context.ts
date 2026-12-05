// Rewrites each seller's ENSIP-26 agent-context text record to the current wording (sellerAgentContext), signed
// with that seller's own key on its own PermissionedResolver (the only key allowed to set it). One tx per seller
// whose record differs; nothing else is touched. Approved by Wei Wei on 5 Dec 2026 (decisions log).
//
//   tsx scripts/update-context.ts --network sepolia            # dry run: prints current vs new, sends nothing
//   BELLWETHER_LIVE=1 tsx scripts/update-context.ts --network sepolia --send
import { type Account } from "viem";
import { account } from "../../ops/lib/keys.js";
import { arbVaults, clients, dnsEncode, loadState, networkFromArgs, resolverAbi, sellerAgentContext, SELLERS, fmtEth } from "../src/setup-lib.js";

const net = networkFromArgs();
const send = process.argv.includes("--send");
if (send && !net.isFork && process.env.BELLWETHER_LIVE !== "1") {
  console.error("refusing to send on a real network without BELLWETHER_LIVE=1. Nothing was sent.");
  process.exit(2);
}
const { pub, wallet } = clients(net);
const chainId = await pub.getChainId();
if (chainId !== 11155111) throw new Error(`expected Sepolia (11155111), got ${chainId}`);
const s = loadState(net);
const vaults = arbVaults();

for (const sl of SELLERS) {
  const resolver = s.resolvers[sl.id];
  if (!resolver) throw new Error(`no resolver for ${sl.id} in the ENS state file`);
  const want = sellerAgentContext(vaults[sl.vaultClass].config.sellerName, vaults[sl.vaultClass].config.auditBps);
  const have = await pub.getEnsText({ name: sl.name, key: "agent-context" });
  console.log(`\n${sl.name} (resolver ${resolver})\n  current: ${have}\n  new:     ${want}`);
  if (have === want) {
    console.log("  already current: nothing to send");
    continue;
  }
  const seller: Account = account(sl.sellerKey as never);
  console.log(`  signer ${seller.address}, balance ${fmtEth(await pub.getBalance({ address: seller.address }))}`);
  if (!send) {
    console.log("  dry run: add --send to write it");
    continue;
  }
  const hash = await wallet(seller).writeContract({
    address: resolver,
    abi: resolverAbi,
    functionName: "setText",
    args: [dnsEncode(sl.name), "agent-context", want],
  });
  console.log(`  tx ${hash}`);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 300_000 });
  if (r.status !== "success") throw new Error(`${sl.name}: setText reverted (${hash})`);
  const after = await pub.getEnsText({ name: sl.name, key: "agent-context" });
  console.log(after === want ? "  written and read back: ok" : "  WARNING: read-back differs (resolver cache?)");
}
