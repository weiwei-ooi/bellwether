// Writes public/ground-truth.json: the planted honest/cheat label of each sampled sale, for epochs that are
// RULED ON CHAIN ONLY. A label must never be published while its case is still in court (jurors could read it),
// so every epoch is checked live on Arbitrum Sepolia right before it is included:
//   - epochView(epoch).status is Ruled or Settled, and
//   - every labelled dispute is the one the vault filed for that slot and sale (slotsOf), and is ruled.
// If the chain cannot be read, nothing is included (the file is written with no epochs).
//
// Sources: packages/ops/state/arbitrumSepolia-<class>.json (`filed[].cheat`, written by run-class.ts) and, as a
// cross-check, the "intended" column of docs/showcase.md. A dispute where the two disagree is left out.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, fallback, getAddress, http, type Address } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { vaultAbi } from "../src/lib/abi";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(WEB, "..", "..");
const STATE_DIR = join(REPO, "packages", "ops", "state");
const SHOWCASE = join(REPO, "docs", "showcase.md");
const OUT = join(WEB, "public", "ground-truth.json");

type Filed = { slot: number; saleIndex: number; disputeId: string; cheat: boolean };
type ClassState = { network: string; cls: string; vault: string; epoch: string; filed?: Filed[] };

const STATUS = ["None", "Open", "Closed", "InCourt", "Ruled", "Settled"];

function showcaseLabels(): Map<string, "honest" | "cheat"> {
  const m = new Map<string, "honest" | "cheat">();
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

async function main() {
  const client = createPublicClient({
    chain: arbitrumSepolia,
    transport: fallback([http(process.env.ARB_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc"), http("https://arbitrum-sepolia-rpc.publicnode.com")]),
  });
  const fromDoc = showcaseLabels();
  const files = readdirSync(STATE_DIR).filter((f) => /^arbitrumSepolia-[A-Za-z0-9]+\.json$/.test(f) && !f.endsWith("-gas.json"));
  const epochs = [];
  let block: bigint | null = null;
  try {
    block = await client.getBlockNumber();
  } catch (e) {
    console.warn(`ground-truth: chain unreachable (${(e as Error).message.split("\n")[0]}); publishing NO labels`);
  }
  for (const f of block === null ? [] : files) {
    const st = JSON.parse(readFileSync(join(STATE_DIR, f), "utf8")) as ClassState;
    if (st.network !== "arbitrumSepolia" || !st.filed?.length) continue;
    const vault = getAddress(st.vault) as Address;
    const n = BigInt(st.epoch);
    try {
      const [ep, slots] = await Promise.all([
        client.readContract({ address: vault, abi: vaultAbi, functionName: "epochView", args: [n], blockNumber: block! }),
        client.readContract({ address: vault, abi: vaultAbi, functionName: "slotsOf", args: [n], blockNumber: block! }),
      ]);
      const status = STATUS[Number((ep as any).status)];
      if (status !== "Ruled" && status !== "Settled") {
        console.log(`ground-truth: ${st.cls} epoch ${st.epoch} is ${status}: labels withheld`);
        continue;
      }
      const cases = [];
      for (const d of st.filed) {
        const s = (slots as readonly any[])[d.slot];
        if (!s || !s.filed || s.disputeId.toString() !== d.disputeId || Number(s.saleIndex) !== d.saleIndex) {
          console.warn(`ground-truth: ${st.cls} dispute ${d.disputeId} does not match slot ${d.slot} on chain; skipped`);
          continue;
        }
        const r = (await client.readContract({ address: vault, abi: vaultAbi, functionName: "disputes", args: [BigInt(d.disputeId)], blockNumber: block! })) as readonly any[];
        if (!r[3]) {
          console.warn(`ground-truth: dispute ${d.disputeId} not ruled yet; skipped`);
          continue;
        }
        const label = d.cheat ? "cheat" : "honest";
        const doc = fromDoc.get(d.disputeId);
        if (doc && doc !== label) {
          console.warn(`ground-truth: dispute ${d.disputeId}: state says ${label}, showcase.md says ${doc}; skipped`);
          continue;
        }
        cases.push({ disputeId: d.disputeId, slot: d.slot, saleIndex: d.saleIndex, label });
      }
      if (cases.length) epochs.push({ cls: st.cls, vault, epoch: Number(st.epoch), statusAtBuild: status, cases });
      console.log(`ground-truth: ${st.cls} epoch ${st.epoch} (${status}): ${cases.length} labels`);
    } catch (e) {
      console.warn(`ground-truth: could not verify ${st.cls} epoch ${st.epoch} (${(e as Error).message.split("\n")[0]}); withheld`);
    }
  }
  const out = {
    schema: "bellwether.ground-truth.v1",
    note: "Planted honest/cheat labels of sampled sales, published only for epochs ruled on chain (checked at build). The page re-checks the epoch is ruled before showing any label.",
    generatedAt: new Date().toISOString(),
    checkedAtBlock: block?.toString() ?? null,
    epochs,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
