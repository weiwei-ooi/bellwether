// ENS sync (docs/spec/ens-layer.md §4), part of the keeper. For each seller name it recomputes the record from
// the vault(s) on Arbitrum Sepolia (reads only), reads the live record through the Universal Resolver, and
// calls BellwetherENSWriter.writeRecord only when a value differs. Idempotent: `updated` is the timestamp of the
// newest Arbitrum log the record reflects, so an unchanged vault produces byte-identical values.
//
//   tsx scripts/sync.ts --network fork|sepolia --once|--loop [--interval 60] [--dry-run]
//
// --network fork   : Sepolia fork at ENS_FORK_RPC_URL (default http://127.0.0.1:8571), state/fork.json.
// --network sepolia: real Sepolia, state/sepolia.json. The keeper key signs; run by the conductor only. Needs BELLWETHER_LIVE=1 unless --dry-run.
// Writer and per-seller resolvers come from packages/ens/state/<network>.json (written by scripts/setup.ts;
// ENS_STATE_FILE overrides the path).
// Status: data/ens-status.json (sepolia) or data/ens-status.fork.json (fork); ENS_STATUS_FILE overrides.
// Vaults are read from ARB_SEPOLIA_RPC_URL (default the public Arbitrum Sepolia RPC; an anvil fork for rehearsals).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWalletClient, getAddress, http, keccak256, encodeAbiParameters, type Abi, type Address, type Hex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { account } from "@bellwether/ops/lib/keys.js";
import { ARB_RPC, arbClient, ensClient, FORK_RPC, SEPOLIA_RPC, type EnsNetwork } from "../src/clients.js";
import { dnsEncodeName, universalResolverReader, type EnsReader } from "../src/resolve.js";
import {
  ARB_SEPOLIA_CHAIN_ID,
  ARB_SEPOLIA_COIN_TYPE,
  computeRecord,
  readVault,
  recordJson,
  TEXT_KEYS,
  toTextRecords,
  toWriterRecord,
  type SellerRecord,
  type TextKey,
} from "../src/record.js";
import { loadSellers } from "../src/sellers.js";

const ENS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const PARENT = process.env.ENS_PARENT_NAME ?? "bellwether.eth";

// ---------------------------------------------------------------- args

const argv = process.argv.slice(2);
const arg = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (n: string) => argv.includes(`--${n}`);
const network = (arg("network") ?? "fork") as EnsNetwork;
if (network !== "fork" && network !== "sepolia") throw new Error(`--network fork|sepolia (got ${network})`);
const loop = flag("loop");
if (loop === flag("once")) throw new Error("pass exactly one of --once or --loop");
const intervalMs = Number(arg("interval") ?? 60) * 1000;
const dryRun = flag("dry-run");

// ---------------------------------------------------------------- state written by setup.ts

type EnsState = { network: string; chainId: number; writer?: Address; resolvers: Partial<Record<string, Address>> };
const statePath = process.env.ENS_STATE_FILE ?? join(ENS_DIR, "state", `${network}.json`);
function loadState(): EnsState {
  if (!existsSync(statePath)) return { network, chainId: sepolia.id, resolvers: {} };
  return JSON.parse(readFileSync(statePath, "utf8"));
}

/** Writer ABI: the pinned copy in packages/ens/abi (setup.ts deploys from it), else the forge artifact. */
function writerAbi(): Abi {
  for (const p of [
    join(ENS_DIR, "abi", "BellwetherENSWriter.json"),
    join(ENS_DIR, "..", "contracts", "out", "BellwetherENSWriter.sol", "BellwetherENSWriter.json"),
  ])
    if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8")).abi as Abi;
  throw new Error("BellwetherENSWriter ABI not found (packages/ens/abi or packages/contracts/out)");
}

const statusPath = process.env.ENS_STATUS_FILE ?? join(ENS_DIR, "data", network === "sepolia" ? "ens-status.json" : "ens-status.fork.json");
function writeStatus(data: unknown) {
  mkdirSync(dirname(statusPath), { recursive: true });
  writeFileSync(`${statusPath}.tmp`, `${JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
  renameSync(`${statusPath}.tmp`, statusPath);
}

// ---------------------------------------------------------------- one pass

type SellerStatus = {
  name: string;
  resolver: Address | null;
  vaults: Address[];
  record: ReturnType<typeof recordJson>;
  desired: Record<TextKey, string>;
  live: Record<string, string | null>;
  changed: string[];
  action: "unchanged" | "written" | "would-write" | "skipped" | "error";
  tx?: Hex;
  error?: string;
};

async function readLive(reader: EnsReader, name: string) {
  const out: Record<string, string | null> = {};
  await Promise.all(TEXT_KEYS.map(async (k) => (out[k] = await reader.text(name, k))));
  const a = await reader.addr(name, ARB_SEPOLIA_COIN_TYPE);
  out[`addr:${ARB_SEPOLIA_COIN_TYPE}`] = a ? getAddress(a) : null;
  return out;
}

async function syncOnce(ens: PublicClient, arb: PublicClient) {
  const state = loadState();
  const abi = writerAbi();
  const reader = universalResolverReader(ens);
  const arbBlock = await arb.getBlockNumber();
  const out: SellerStatus[] = [];

  for (const s of loadSellers()) {
    const name = `${s.label}.${PARENT}`;
    const resolver = (state.resolvers[s.label] as Address | undefined) ?? null;
    const st: Partial<SellerStatus> = { name, resolver, vaults: s.vaults.map((v) => v.address) };
    try {
      const snaps = [];
      for (const v of s.vaults)
        snaps.push(await readVault(arb, v.address, { fromBlock: v.block, blockNumber: arbBlock, deployTx: v.deployTx, deployBlock: v.block }));
      const rec: SellerRecord = computeRecord(snaps);
      const asOf = rec.asOfBlock ?? arbBlock;
      const updated = new Date(Number((await arb.getBlock({ blockNumber: asOf })).timestamp) * 1000);
      const wr = toWriterRecord(rec, updated);
      let desired = toTextRecords(rec, updated);
      if (state.writer) {
        // The writer formats the text on chain: diff against exactly what it would write.
        const onchain = (await ens.readContract({ address: state.writer, abi, functionName: "formatRecord", args: [wr] })) as string[];
        const fromChain = Object.fromEntries(TEXT_KEYS.map((k, i) => [k, onchain[i]])) as Record<TextKey, string>;
        const mismatch = TEXT_KEYS.filter((k) => fromChain[k] !== desired[k]);
        if (mismatch.length) console.warn(`  ! ${name}: TS mirror differs from writer.formatRecord on ${mismatch.join(", ")} (using the writer's)`);
        desired = fromChain;
      }
      const live = await readLive(reader, name);
      const changed: string[] = TEXT_KEYS.filter((k) => live[k] !== (desired[k] === "" ? null : desired[k]));
      const addrKey = `addr:${ARB_SEPOLIA_COIN_TYPE}`;
      if (live[addrKey] !== getAddress(rec.vaultAddress)) changed.push(addrKey);
      Object.assign(st, { record: recordJson(rec), desired, live, changed });

      if (changed.length === 0) st.action = "unchanged";
      else if (!state.writer || !resolver) {
        st.action = "skipped";
        st.error = `no ${!state.writer ? "writer" : "resolver"} in ${statePath}`;
      } else if (dryRun) st.action = "would-write";
      else {
        // Monotonic counters are enforced on chain; check first so a regression is reported, not just reverted.
        const dns = dnsEncodeName(name);
        const prev = (await ens.readContract({ address: state.writer, abi, functionName: "counters", args: [resolver, dns] })) as any;
        const down = (["epochsRuled", "casesRuled", "salesCovered", "refundedMicroUSDC", "liable", "decided", "failsafeEpochs"] as const).filter(
          (k) => BigInt(prev[k]) > (wr[k] as bigint),
        );
        if (down.length) throw new Error(`counters would decrease (${down.join(", ")}): refusing to write`);
        // The payee is pinned by the writer's owner (setVault), never by the keeper (review F3).
        const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [resolver, dns]));
        const pinned = (await ens.readContract({ address: state.writer, abi, functionName: "vaultOf", args: [slot] })) as Address;
        if (getAddress(pinned) !== getAddress(wr.vault))
          throw new Error(`current vault ${wr.vault} is not the pinned payee ${pinned}: the writer owner must call setVault first`);
        const keeper = account("ENS_KEEPER_PK");
        const wallet = createWalletClient({ chain: sepolia, transport: http(network === "fork" ? FORK_RPC : SEPOLIA_RPC), account: keeper });
        const { request } = await ens.simulateContract({ address: state.writer, abi, functionName: "writeRecord", args: [resolver, dns, wr], account: keeper });
        const tx = await wallet.writeContract(request);
        const r = await ens.waitForTransactionReceipt({ hash: tx, timeout: 300_000 });
        if (r.status !== "success") throw new Error(`writeRecord ${tx} reverted`);
        st.action = "written";
        st.tx = tx;
        console.log(`  ✓ ${name}: wrote ${changed.length} change(s), gas ${r.gasUsed}  ${tx}`);
      }
    } catch (e) {
      st.action = "error";
      st.error = (e as Error).message.split("\n")[0];
    }
    out.push(st as SellerStatus);
    const rc = st.record;
    console.log(
      `${new Date().toISOString()} ${network} ${name}: ${st.action}` +
        (rc ? ` harm ${rc.harmRate} [${rc.ci95}] cases ${rc.casesRuled} epochs ${rc.epochsRuled} refunded ${rc.refundedUsdc}` : "") +
        (st.changed?.length ? ` changed: ${st.changed.join(", ")}` : "") +
        (st.error ? ` (${st.error})` : ""),
    );
  }
  writeStatus({ network, parent: PARENT, writer: state.writer ?? null, arbBlock, syncedAt: new Date().toISOString(), dryRun, sellers: out });
  return out;
}

// ---------------------------------------------------------------- main

if (network === "sepolia" && !dryRun && process.env.BELLWETHER_LIVE !== "1") {
  console.error("refusing to write real Sepolia ENS records without BELLWETHER_LIVE=1. Nothing was sent. (--dry-run sends nothing and needs no flag.)");
  process.exit(2);
}
if (network === "sepolia" && !dryRun) console.log("NOTE: --network sepolia without --dry-run sends real transactions from the keeper key.");
const ens = ensClient(network);
const arb = arbClient();
await checkRpcs(ens, arb);

/** Both RPCs are what --network says (review F6). On --network sepolia a local or dev-chain Arbitrum RPC would
 *  mirror fork rulings into real ENS, permanently (the counters only go up), so it is refused. */
async function checkRpcs(ens: PublicClient, arb: PublicClient) {
  const devNode = /anvil|hardhat|ganache/i;
  const [ensVer, arbVer, ensId, arbId] = await Promise.all([
    ens.request({ method: "web3_clientVersion" as never }).catch(() => "unknown") as Promise<string>,
    arb.request({ method: "web3_clientVersion" as never }).catch(() => "unknown") as Promise<string>,
    ens.getChainId(),
    arb.getChainId(),
  ]);
  if (arbId !== ARB_SEPOLIA_CHAIN_ID) throw new Error(`refusing: ARB_SEPOLIA_RPC_URL ${ARB_RPC} is chain ${arbId}, not ${ARB_SEPOLIA_CHAIN_ID}`);
  if (ensId !== sepolia.id) throw new Error(`refusing: the ENS RPC is chain ${ensId}, not Sepolia ${sepolia.id}`);
  if (network === "fork") {
    // the fork must be anvil (never sign on a real chain by a mistyped ENS_FORK_RPC_URL)
    if (!/anvil/i.test(ensVer)) throw new Error(`refusing: --network fork but ${FORK_RPC} is not anvil (${ensVer})`);
    return;
  }
  if (devNode.test(ensVer)) throw new Error(`refusing: --network sepolia but the ENS RPC is a dev node (${ensVer})`);
  if (devNode.test(arbVer)) throw new Error(`refusing: --network sepolia but ARB_SEPOLIA_RPC_URL ${ARB_RPC} is a dev node (${arbVer})`);
  const host = new URL(ARB_RPC).hostname;
  if (/^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$)/.test(host))
    throw new Error(`refusing: --network sepolia but ARB_SEPOLIA_RPC_URL points to ${host}`);
}
console.log(`ens ${network === "fork" ? FORK_RPC : SEPOLIA_RPC} (state ${statePath}); vaults read from ${ARB_RPC}`);
if (!loop) {
  const res = await syncOnce(ens, arb);
  console.log(`status -> ${statusPath}`);
  process.exit(res.some((r) => r.action === "error") ? 1 : 0);
}
for (;;) {
  try {
    await syncOnce(ens, arb);
  } catch (e) {
    console.error(`sync pass failed: ${(e as Error).message.split("\n")[0]}`);
  }
  await new Promise((r) => setTimeout(r, intervalMs));
}
