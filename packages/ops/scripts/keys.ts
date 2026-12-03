// Creates the Bellwether testnet keys file once (never overwrites) and prints ADDRESSES only.
//   tsx scripts/keys.ts [--network fork|arbitrumSepolia]   (with --network also prints ETH/USDC balances)
import { arg, networkFromArgs } from "../lib/config.js";
import { clients, fmtEth, fmtUsdc, usdcAbi } from "../lib/chain.js";
import { addressBook, ensureExtraKeys, ensureKeysFile, KEYS_FILE } from "../lib/keys.js";

const created = ensureKeysFile();
console.log(created ? `created ${KEYS_FILE} (mode 600)` : `using existing ${KEYS_FILE}`);
const added = ensureExtraKeys();
if (added.length) console.log(`appended ${added.join(", ")} to ${KEYS_FILE}`);
const book = addressBook();
const net = arg("network") ? networkFromArgs() : undefined;
for (const [name, addr] of Object.entries(book)) {
  if (!net) {
    console.log(`${name.padEnd(14)} ${addr}`);
    continue;
  }
  const { pub } = clients(net);
  const [eth, usdc] = await Promise.all([
    pub.getBalance({ address: addr }),
    pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [addr] }),
  ]);
  console.log(`${name.padEnd(14)} ${addr}  ${fmtEth(eth)}  ${fmtUsdc(usdc)}`);
}
