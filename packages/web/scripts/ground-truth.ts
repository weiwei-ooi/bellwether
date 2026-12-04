// Writes public/ground-truth.json: the planted honest/cheat label of each sampled sale, for epochs that are
// RULED ON CHAIN ONLY. A label must never be published while its case is still in court (jurors could read it),
// so every epoch is checked live on Arbitrum Sepolia, at one block, right before it is included:
//   - epochView(epoch).status is Ruled or Settled, and
//   - every labelled dispute is the one the vault filed for that slot and sale (slotsOf), and is ruled.
// If the chain cannot be read, nothing is included (the file is written with no epochs).
//
// Sources (see scripts/ground-truth-lib.ts): packages/ops/state/arbitrumSepolia-<class>.json for the night-1
// classes (cross-checked with docs/showcase.md), and packages/keeper/data/keeper-status.json for the classes the
// keeper runs (class C = vault A epoch 1, `disputes[].mode`; class D also `disputes[].cheatKind`, published with
// its label under the same gates).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, fallback, getAddress, http, type Address } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { vaultAbi } from "../src/lib/abi";
import { fromKeeperStatus, fromOpsState, mergeCandidates, verifyOnChain, type Candidate, type ChainReader, type Label } from "./ground-truth-lib";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(WEB, "..", "..");
const STATE_DIR = join(REPO, "packages", "ops", "state");
const KEEPER_STATUS = join(REPO, "packages", "keeper", "data", "keeper-status.json");
const SHOWCASE = join(REPO, "docs", "showcase.md");
const OUT = join(WEB, "public", "ground-truth.json");

const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"];

function showcaseLabels(): Map<string, Label> {
  const m = new Map<string, Label>();
  try {
    for (const line of readFileSync(SHOWCASE, "utf8").split("\n")) {
      const cells = line.split("|").map((c) => c.trim());
      // | class | dispute | slot | vault sale | showcase sale | intended | ruling | ...
      if (cells.length > 7 && /^\d+$/.test(cells[2]) && (cells[6] === "honest" || cells[6] === "cheat")) m.set(cells[2], cells[6]);
    }
  } catch {
    /* no showcase file: the state files alone decide */
  }
  return m;
}

function candidates(): Candidate[] {
  const warn = (m: string) => console.warn(`ground-truth: ${m}`);
  const doc = showcaseLabels();
  const list: Candidate[] = [];
  const files = existsSync(STATE_DIR) ? readdirSync(STATE_DIR).filter((f) => /^arbitrumSepolia-[A-Za-z0-9]+\.json$/.test(f) && !f.endsWith("-gas.json")) : [];
  for (const f of files) {
    try {
      const c = fromOpsState(JSON.parse(readFileSync(join(STATE_DIR, f), "utf8")), doc, warn);
      if (c) list.push(c);
    } catch (e) {
      warn(`${f}: ${(e as Error).message}`);
    }
  }
  if (existsSync(KEEPER_STATUS)) {
    try {
      list.push(...fromKeeperStatus(JSON.parse(readFileSync(KEEPER_STATUS, "utf8"))));
    } catch (e) {
      warn(`keeper-status.json: ${(e as Error).message}`);
    }
  }
  return mergeCandidates(list, warn);
}

async function main() {
  const client = createPublicClient({
    chain: arbitrumSepolia,
    transport: fallback([http(process.env.ARB_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc"), http("https://arbitrum-sepolia-rpc.publicnode.com")]),
  });
  let block: bigint | null = null;
  try {
    block = await client.getBlockNumber();
  } catch (e) {
    console.warn(`ground-truth: chain unreachable (${(e as Error).message.split("\n")[0]}); publishing NO labels`);
  }
  const reader: ChainReader = {
    async status(vault, epoch) {
      const ep = await client.readContract({ address: getAddress(vault) as Address, abi: vaultAbi, functionName: "epochView", args: [BigInt(epoch)], blockNumber: block! });
      return STATUS[Number((ep as any).status)] ?? "None";
    },
    async slots(vault, epoch) {
      const s = await client.readContract({ address: getAddress(vault) as Address, abi: vaultAbi, functionName: "slotsOf", args: [BigInt(epoch)], blockNumber: block! });
      return (s as readonly any[]).map((x) => ({ filed: Boolean(x.filed), disputeId: x.disputeId.toString(), saleIndex: Number(x.saleIndex) }));
    },
    async disputeRuled(vault, id) {
      const r = (await client.readContract({ address: getAddress(vault) as Address, abi: vaultAbi, functionName: "disputes", args: [BigInt(id)], blockNumber: block! })) as readonly any[];
      return Boolean(r[3]);
    },
  };
  const epochs = block === null ? [] : await verifyOnChain(candidates(), reader, (m) => console.log(`ground-truth: ${m}`));
  const out = {
    schema: "bellwether.ground-truth.v1",
    note: "Planted honest/cheat labels of sampled sales (and, for class D cheats, the kind: misattribution = true claim citing the wrong section, falseClaim = right section cited for a claim it contradicts), published only for epochs ruled on chain (checked at build). The page re-checks the epoch is ruled before showing any label.",
    generatedAt: new Date().toISOString(),
    checkedAtBlock: block?.toString() ?? null,
    epochs: epochs.map((e) => ({ ...e, vault: getAddress(e.vault) })),
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
