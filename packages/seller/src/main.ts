// tsx src/main.ts [--network fork|arbitrumSepolia] [--deployments arbitrumSepolia] [--class A] [--port 4021]
//                 [--host 127.0.0.1] [--facilitator http://127.0.0.1:4022] [--seed-cache]
// CHEAT_RATE (default 0.4, the disclosed demo setting); CHEAT_MODE=mix with CHEAT_FALSE_SHARE (default 0.5) makes
// that share of cheats hand-written false claims citing the right section (class D); default: all misattributions. The signer key is the vault class's sellerKey
// (packages/ops/lib/keys.ts); it must equal vault.signer() on chain.
import { join } from "node:path";
import { getAddress, type Address, type Hex } from "viem";
import { clients, vaultAbi } from "../../ops/lib/chain.js";
import { arg, flag, loadDeployments, networkFromArgs, NETWORKS, type ClassName, type NetworkName, assertRpcMatches } from "../../ops/lib/config.js";
import { account } from "../../ops/lib/keys.js";
import { AnswerBook } from "./answers.js";
import { createSellerApp } from "./app.js";
import { cheatMixFromEnv, cheatRateFromEnv, cheatSaltCommitment, deriveCheatSalt } from "./cheat.js";
import { loadPool } from "./pool.js";
import { DATA_DIR, SellerStore } from "./store.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
const deployments = (arg("deployments") ?? net.name) as NetworkName;
const cls = (arg("class") ?? "A") as ClassName;
const port = Number(arg("port") ?? process.env.SELLER_PORT ?? 4021);
const host = arg("host") ?? process.env.SELLER_HOST ?? "127.0.0.1";
const facilitatorUrl = arg("facilitator") ?? process.env.FACILITATOR_URL ?? "http://127.0.0.1:4022";

const d = loadDeployments(NETWORKS[deployments]);
const v = d.vaults[cls];
if (!v) throw new Error(`vault ${cls} not in deployments/${deployments}.json`);
const vault = getAddress(v.address);
const { pub } = clients(net);
const read = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: vault, abi: vaultAbi, functionName, args }) as Promise<T>;

const signer = account(v.config.sellerKey);
const [onchainSigner, sellerName, price, chainId] = await Promise.all([read<Address>("signer"), read<string>("sellerName"), read<bigint>("price"), pub.getChainId()]);
if (getAddress(onchainSigner) !== signer.address) throw new Error(`key ${v.config.sellerKey} is ${signer.address}, vault signer is ${onchainSigner}`);
if (price !== 20_000n) throw new Error(`vault price ${price} != 20000 ($0.02)`);
if (chainId !== net.chainId) throw new Error(`RPC chain ${chainId} != ${net.chainId}`);

const answers = new AnswerBook(join(DATA_DIR, "answer-cache.json"), sellerName);
if (flag("seed-cache")) console.log(`seeded ${answers.seedFromShowcase()} judged night-1 answers into the cache`);
const store = new SellerStore(net.name);
const cheatRate = cheatRateFromEnv();
const cheatMix = cheatMixFromEnv();
const cheatSalt = await deriveCheatSalt((m) => signer.signMessage(m), vault); // secret: never printed

const app = createSellerApp({
  network: net.name,
  chainId,
  vault,
  sellerName,
  signer: { address: signer.address, signTypedData: (td) => signer.signTypedData(td) },
  facilitatorUrl,
  pool: loadPool(),
  answers,
  store,
  cheatRate,
  cheatMix,
  cheatSalt,
  saleOf: async (from: Address, nonce: Hex) => {
    const [epoch, indexPlus1] = await read<readonly [bigint, bigint]>("saleOf", [from, nonce]);
    return indexPlus1 === 0n ? null : { epoch, index: indexPlus1 - 1n };
  },
});
app.listen(port, host, () => {
  console.log(`${sellerName} on http://${host}:${port} (network ${net.name}, vault ${cls} ${vault})`);
  console.log(`  signer ${signer.address}, facilitator ${facilitatorUrl}, CHEAT_RATE ${cheatRate}, cheats ${cheatMix.mode === "mix" ? `mixed (${cheatMix.falseShare} false claims)` : "misattributions"} (salt commitment ${cheatSaltCommitment(cheatSalt)}), cached answers ${answers.size()}`);
  console.log(`  store ${store.file}`);
});
