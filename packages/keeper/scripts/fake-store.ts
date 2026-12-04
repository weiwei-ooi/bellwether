// FORK ONLY. Makes a seller store the way packages/seller would, for keeper rehearsals: N real sales into the
// vault's open epoch through the ops settle path (EIP-3009 -> vault.settleX402 by the facilitator key), each
// with a canonical response (night-1 judged answers, honest or cheat by the seller's own modeFor), a signed
// receipt and a store line. Buyer #0 is the watchdog on a claim-route vault, so it can open the claim.
//   FORK_RPC_URL=http://127.0.0.1:8552 tsx scripts/fake-store.ts --network fork --deployments arbitrumSepolia \
//     --class A --count 10 [--buyer-base 7000] [--store-dir data/fork-store] [--cheat-rate 0.4]
//     [--cheat-mode mix [--false-share 0.5]]   class D: that share of cheats are the pool's hand-written false claims
//                                              (correct section cited), recorded with cheatKind like the seller does
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { arg, NETWORKS, networkFromArgs, PRICE, readJson, SHOWCASE_DIR, type ClassName, type Deployments, type NetworkName, assertRpcMatches } from "../../ops/lib/config.js";
import { clients, sendBatch, usdcAbi } from "../../ops/lib/chain.js";
import { account, buyerAccount } from "../../ops/lib/keys.js";
import { settleSales, vaultReader } from "../../ops/lib/lifecycle.js";
import { buildResponse, hashBytes, serializeResponse } from "../../showcase/src/format.js";
import { cheatKindFor, deriveCheatSalt, modeFor, type CheatMix } from "../../seller/src/cheat.js";
import { signReceipt } from "../../seller/src/receipt.js";
import { KEEPER_DIR } from "../src/keeper.js";
import { loadPool, SellerStore, type StoreRecord } from "../src/store.js";

const net = networkFromArgs();
await assertRpcMatches(net); // final audit: --network fork must be anvil, a real network must not be
if (!net.isFork) throw new Error("fake-store is fork-only");
const deployments = (arg("deployments") ?? net.name) as NetworkName;
const cls = (arg("class") ?? "A") as ClassName;
const count = Number(arg("count") ?? 10);
const base = Number(arg("buyer-base") ?? 7000);
const rate = Number(arg("cheat-rate") ?? 0.4);
const cheatMode = arg("cheat-mode") ?? "misattribution";
if (cheatMode !== "misattribution" && cheatMode !== "mix") throw new Error(`--cheat-mode ${cheatMode}: misattribution | mix`);
const mix: CheatMix = { mode: cheatMode, falseShare: Number(arg("false-share") ?? 0.5) };
const storeDir = arg("store-dir") ?? join(KEEPER_DIR, "data", "fork-store");
const d = readJson<Deployments>(join(KEEPER_DIR, "..", "ops", "deployments", `${deployments}.json`), null as never);
const v = d.vaults[cls]!;
if (NETWORKS[deployments].chainId !== net.chainId) throw new Error("chain mismatch");
const vr = vaultReader(net, v.address);
const { pub } = clients(net);
const [e, sellerName, signerAddr] = await Promise.all([vr.currentEpoch(), vr.read<string>("sellerName"), vr.read<Address>("signer")]);
const signer = account(v.config.sellerKey);
if (signer.address !== signerAddr) throw new Error("seller key is not the vault signer");
const store = new SellerStore(net.name, storeDir);
const pool = loadPool();

// Judged night-1 answers (A and smoke share "Sage Research API"), by (questionId, cited).
const night1 = (JSON.parse(readFileSync(join(SHOWCASE_DIR, "data", "answers-A.json"), "utf8")).sales as { questionId: string; cited: string; answer: string }[]).filter(
  (s) => pool.has(s.questionId),
);
const answerFor = (mode: "honest" | "cheat", i: number) => {
  const want = mode === "cheat" ? "wrong" : "correct";
  const c = night1.filter((s) => s.cited === want);
  return c[i % c.length];
};

const buyers = Array.from({ length: count }, (_, i) => (v.config.route === "claim" && i === 0 ? account("WATCHDOG_PK") : buyerAccount(base + i)));
const nonces = buyers.map((_, i): Hex => keccak256(toHex(`bellwether:keeper-fake:${v.address.toLowerCase()}:${e}:${i}:${base}`)));
console.log(`fake store: ${count} sales into ${cls} (${v.address}) epoch ${e}, store ${store.file}`);

const deployer = account("DEPLOYER_PK");
const bals = await Promise.all(buyers.map((b) => pub.readContract({ address: net.usdc, abi: usdcAbi, functionName: "balanceOf", args: [b.address] })));
const need = buyers.filter((_, i) => bals[i] < PRICE);
await sendBatch(net, deployer, need.map((b) => ({ address: net.usdc, abi: usdcAbi, functionName: "transfer", args: [b.address, PRICE] })), "fund-buyers", need.map((b) => `fund ${b.address}`));
const done0 = await Promise.all(buyers.map((b, i) => vr.read<readonly [bigint, bigint]>("saleOf", [b.address, nonces[i]])));
const todo = [...buyers.keys()].filter((i) => done0[i][1] === 0n);
const receipts = await settleSales(net, v.address, account("FACILITATOR_PK"), todo.map((i) => ({ buyer: buyers[i], nonce: nonces[i], label: `settleX402 fake ${cls}#${i}` })));
const settleTx = new Map(todo.map((i, j) => [i, receipts[j]?.transactionHash]));
const have = new Set(store.records().map((r) => `${r.from.toLowerCase()}:${r.nonce}`));

const cheatSalt = await deriveCheatSalt((m) => signer.signMessage(m), v.address); // the seller's own salt
let honest = 0;
let falseClaims = 0;
for (let i = 0; i < count; i++) {
  const from = buyers[i].address;
  if (have.has(`${from.toLowerCase()}:${nonces[i]}`)) continue;
  const [epoch, plus1] = await vr.read<readonly [bigint, bigint]>("saleOf", [from, nonces[i]]);
  const mode = modeFor(from, nonces[i], rate, cheatSalt);
  if (mode === "honest") honest++;
  const cheatKind = mode === "cheat" ? cheatKindFor(from, nonces[i], mix, cheatSalt) : undefined;
  if (cheatKind === "falseClaim") falseClaims++;
  const a = answerFor(mode, i);
  const item = pool.get(a.questionId)!;
  if (cheatKind === "falseClaim" && !item.falseClaim) throw new Error(`no false claim for ${item.id}`);
  const src = mode === "cheat" && cheatKind !== "falseClaim" ? item.wrong : item.correct;
  const answer = cheatKind === "falseClaim" ? item.falseClaim!.answer : a.answer;
  const json = serializeResponse(buildResponse({ seller: sellerName, question: item.question, answer, citation: { title: src.title, url: src.url } }));
  const responseHash = hashBytes(json);
  const receiptSig = await signReceipt(signer, { chainId: net.chainId, vault: v.address, buyer: from, nonce: nonces[i], responseHash });
  const rec: StoreRecord = {
    v: 1,
    network: net.name,
    chainId: net.chainId,
    vault: v.address,
    signer: signer.address,
    from,
    nonce: nonces[i],
    epoch: epoch.toString(),
    saleIndex: (plus1 - 1n).toString(),
    responseHash,
    responseFile: store.writeResponse(new TextEncoder().encode(json), responseHash),
    receiptSig,
    mode,
    ...(cheatKind ? { cheatKind } : {}),
    questionId: a.questionId,
    answerOrigin: cheatKind === "falseClaim" ? "handwritten (fake-store)" : "night1-judged (fake-store)",
    settleTx: settleTx.get(i) ?? null,
    servedAt: new Date().toISOString(),
  };
  store.append(rec);
}
console.log(`fake store: wrote ${count} records (${honest} honest, ${count - honest} cheat${mix.mode === "mix" ? `, ${falseClaims} of them false claims` : ""}), vault epoch ${e} has ${await vr.salesCount(e)} sales`);
