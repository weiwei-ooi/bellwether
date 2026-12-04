// Starts the escrow facilitator (4031) and/or the escrow seller (4032) for a deployment.
//   tsx src/serve.ts --fork|--live [--only facilitator|seller]
// The seller's answers: on a fork a deterministic offline generator (no LLM call, no API key); live the same
// Haiku generator as the exact-rail seller, with its own cache file in the escrow state directory.
import type { Server } from "node:http";
import { join } from "node:path";
import { getAddress, type Account, type Address, type Hex } from "viem";
import { AnswerBook, haikuGenerator, type Generator } from "../../seller/src/answers.js";
import { cheatMixFromEnv, cheatRateFromEnv, deriveCheatSalt } from "../../seller/src/cheat.js";
import { loadPool, type PoolItem } from "../../seller/src/pool.js";
import { SellerStore } from "../../seller/src/store.js";
import { vaultAbi } from "./abi.js";
import { clients } from "./chain.js";
import { arg, KEY_INDEX, loadDeployment, netFromArgs, PORTS, sellerDataDir, type EscrowDeployment, type EscrowNet } from "./config.js";
import { createEscrowFacilitator } from "./facilitator.js";
import { escrowAccount, type EscrowAccount } from "./keys.js";
import { createEscrowSellerApp } from "./seller.js";

/** Fork-only offline answers: a fixed sentence about the question's correct source (the cited section, honest or
 *  cheat, is chosen by composeResponse from the pool, exactly as on the exact rail). */
export const offlineGenerator: Generator = async (item: PoolItem) => ({
  answer: `Per the cited source, ${item.standard} addresses this question: ${item.question.replace(/\?$/, "")}. See the cited section for the exact requirement.`,
  model: "offline (fork rehearsal)",
});

export const escrowStore = (net: EscrowNet) => new SellerStore(`escrow-${net.name}`, sellerDataDir(net));

function listen(app: { listen: (port: number, host: string, cb: () => void) => Server }, port: number, host = "127.0.0.1"): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.on("error", reject);
  });
}

export async function startFacilitator(net: EscrowNet, d: EscrowDeployment, relayer: Account, port = PORTS.facilitator, log?: (m: string) => void) {
  const { app } = createEscrowFacilitator({ rpcUrl: net.rpcUrl, relayer, operator: d.operator, seller: d.seller, log });
  return listen(app as never, port);
}

export async function startSeller(
  net: EscrowNet,
  d: EscrowDeployment,
  signer: EscrowAccount,
  o: { port?: number; facilitatorUrl?: string; cheatRate?: number; generator?: Generator; log?: (m: string) => void } = {},
) {
  const { pub } = clients(net);
  const read = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: d.vault, abi: vaultAbi, functionName, args } as never) as Promise<T>;
  const [onchainSigner, sellerName, price] = await Promise.all([read<Address>("signer"), read<string>("sellerName"), read<bigint>("price")]);
  if (getAddress(onchainSigner) !== signer.address) throw new Error(`escrow signer key is ${signer.address}, vault signer is ${onchainSigner}`);
  if (price.toString() !== d.price) throw new Error(`vault price ${price} != deployment ${d.price}`);
  const store = escrowStore(net);
  const answers = new AnswerBook(join(sellerDataDir(net), "answer-cache.json"), sellerName, o.generator ?? (net.isFork ? offlineGenerator : haikuGenerator));
  const cheatSalt = await deriveCheatSalt((m) => signer.signMessage!(m), d.vault); // secret: never printed
  const app = createEscrowSellerApp({
    network: `escrow-${net.name}`,
    chainId: net.chainId,
    vault: d.vault,
    operator: d.operator,
    payTo: d.seller,
    price,
    minHold: BigInt(d.minHold),
    sellerName,
    signer: { address: signer.address, signTypedData: (td) => signer.signTypedData!(td as never) },
    facilitatorUrl: o.facilitatorUrl ?? `http://127.0.0.1:${PORTS.facilitator}`,
    pool: loadPool(),
    answers,
    store,
    cheatRate: o.cheatRate ?? cheatRateFromEnv(),
    cheatMix: cheatMixFromEnv(),
    cheatSalt,
    saleOf: async (from: Address, h: Hex) => {
      const [epoch, indexPlus1] = await read<readonly [bigint, bigint]>("saleOf", [from, h]);
      return indexPlus1 === 0n ? null : { epoch, index: indexPlus1 - 1n };
    },
    log: o.log,
  });
  const server = await listen(app as never, o.port ?? PORTS.seller);
  return { server, store, sellerName };
}

export async function main(argv = process.argv) {
  const net = netFromArgs(argv);
  const d = loadDeployment(net);
  const only = arg("only", argv);
  if (!only || only === "facilitator") {
    const relayer = await escrowAccount(net, KEY_INDEX.relayer);
    await startFacilitator(net, d, relayer);
    console.log(`[escrow-facilitator] ${net.name} on :${PORTS.facilitator}, relayer ${relayer.address}, operator ${d.operator}`);
  }
  if (!only || only === "seller") {
    const signer = await escrowAccount(net, KEY_INDEX.signer);
    const s = await startSeller(net, d, signer);
    console.log(`[escrow-seller] ${s.sellerName} on :${PORTS.seller} (vault ${d.vault}, operator ${d.operator}, payout ${d.seller}), store ${s.store.file}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) void main();
