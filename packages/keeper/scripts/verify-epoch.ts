// Read-only audit of one settled (or in-progress) epoch, independent of the keeper's own status file:
// sales vs the seller store vs the buyers' verified receipts, the claim, the sample, one "Case file" evidence item per
// filed dispute (from the DEPLOYER, on the Kleros EvidenceModule; the deployer's own look-alike notices are allowed
// beside it), rulings, refunds (amount and push) and release.
// Sends nothing; safe on a real network.
//   tsx scripts/verify-epoch.ts --network fork|arbitrumSepolia [--deployments arbitrumSepolia] --class A --epoch 1
//        [--store-dir DIR] [--receipts-dir DIR[,DIR...]] [--from-block N]
import { getAddress, parseAbiItem, type Address, type Hex } from "viem";
import { allReceipts, DEFAULT_RECEIPTS_DIR } from "../../buyers/src/store.js";
import { clients, evidenceAbi, fmtUsdc, vaultAbi } from "../../ops/lib/chain.js";
import { arg, loadDeployments, networkFromArgs, NETWORKS, type ClassName, type NetworkName } from "../../ops/lib/config.js";
import { account } from "../../ops/lib/keys.js";
import { caseFileOk } from "../../ops/lib/lookalike.js";
import { STATUS, type SaleView } from "../../ops/lib/lifecycle.js";
import { SellerStore } from "../../seller/src/store.js";
import { indexEpoch, receiptCoverage, refundsAllPushed, storeModes } from "../src/store.js";

const net = networkFromArgs();
const dnet = NETWORKS[(arg("deployments") ?? net.name) as NetworkName];
const cls = (arg("class") ?? "A") as ClassName;
const epoch = BigInt(arg("epoch") ?? "1");
const v = loadDeployments(dnet).vaults[cls];
if (!v) throw new Error(`no vault ${cls}`);
const vault = getAddress(v.address);
const { pub } = clients(net);
const read = <T>(functionName: string, args: readonly unknown[] = []) => pub.readContract({ address: vault, abi: vaultAbi, functionName, args }) as Promise<T>;

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) fails++;
};

type Ep = { status: number; claimant: Address; revenue: bigint; liable: number; decided: number; paidOut: bigint; released: boolean; responseRoot: Hex; wordSet: boolean };
const ep = await read<Ep>("epochView", [epoch]);
const statusName = STATUS[ep.status] ?? String(ep.status);
const sales = await read<readonly SaleView[]>("salesPage", [epoch, 0n, 10_000n]);
const price = await read<bigint>("price");
console.log(`vault ${cls} ${vault} epoch ${epoch} on ${net.name}: ${statusName}, ${sales.length} sales, revenue ${fmtUsdc(ep.revenue)}, claimant ${ep.claimant}`);
check(ep.revenue === price * BigInt(sales.length), `revenue = ${sales.length} x price`);

// Sales <-> seller store <-> buyer receipts.
const store = new SellerStore(net.name, arg("store-dir"));
// Match the store to the vault's sales by (from, nonce), as the keeper does (indexEpoch), not by the record's own epoch
// field: the seller fills that field with one saleOf read right after payment, and it stays empty when the RPC has not
// seen the sale yet (class C: sales 19 and 26). The vault's sale list is the truth; a served record beats an unserved one.
const idx = indexEpoch(store.records(), vault, epoch, sales);
const dirs = (arg("receipts-dir") ?? DEFAULT_RECEIPTS_DIR).split(",");
const receipts = dirs.flatMap((d) => allReceipts(d)).filter((r) => getAddress(r.vault) === vault);
const matched = idx.bySale.size;
// Charged but not served (class D runbook section 4, "If the sales stop short"): the buyer holds no receipt and the
// seller kept only its unserved record. It is listed on the receipt line instead of failing it (receiptCoverage).
const { withReceipt, unservedNoReceipt } = receiptCoverage(sales, idx.bySale, receipts);
check(matched === sales.length, `every on-chain sale is in the seller store (${matched}/${sales.length})`);
check(
  withReceipt + unservedNoReceipt.length === sales.length,
  `every sale has a buyer-held verified receipt with the store's responseHash (${withReceipt}/${sales.length})` +
    (unservedNoReceipt.length
      ? `; the other ${unservedNoReceipt.length} ${unservedNoReceipt.length === 1 ? "was" : "were"} charged but not served (the buyer got an error; seller's unserved record only): sale index ${unservedNoReceipt.join(", ")}`
      : ""),
);
// Counted over exactly the epoch's on-chain sales that the store matched (the counts add up to the matched sales).
console.log(`      store modes: ${JSON.stringify(storeModes([...idx.bySale.values()]))} (over ${idx.bySale.size} matched sales)`);
check(ep.claimant === account("WATCHDOG_PK").address, `claimant is the watchdog (${ep.claimant})`);

// Sample, disputes, Case files, rulings.
const slots = await read<readonly { saleIndex: number; filed: boolean; disputeId: bigint; ruling?: number }[]>("slotsOf", [epoch]);
const filed = slots.filter((s) => s.filed);
const k = Number(v.config.k);
console.log(`      sample: ${slots.map((s) => s.saleIndex).join(", ")}; filed ${filed.length}`);
check(filed.length >= Math.min(k, sales.length), `at least k=${k} disputes filed`);
const latest = await pub.getBlockNumber();
const fromBlock = arg("from-block") ? BigInt(arg("from-block")!) : latest > 400_000n ? latest - 400_000n : 0n;
async function logsChunked<T>(f: (from: bigint, to: bigint) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let b = fromBlock; b <= latest; b += 100_000n) out.push(...(await f(b, b + 99_999n > latest ? latest : b + 99_999n)));
  return out;
}
const deployer = account("DEPLOYER_PK").address;
for (const s of filed) {
  const ev = await logsChunked((from, to) =>
    pub.getLogs({ address: net.evidenceModule, event: evidenceAbi[1] as never, args: { _externalDisputeID: s.disputeId } as never, fromBlock: from, toBlock: to }),
  );
  const ours = ev.filter((l) => getAddress((l as unknown as { args: { _party: Address } }).args._party) === deployer);
  const names = ours.map((l) => {
    try {
      return String((JSON.parse((l as unknown as { args: { _evidence: string } }).args._evidence) as { name?: string }).name);
    } catch {
      return "(not JSON)";
    }
  });
  // The ruling as the vault recorded it (rule() from KlerosCore); 0 = refused, 1 = not as promised, 2 = as promised.
  const [, , , ruled, ruling] = await read<readonly [bigint, number, boolean, boolean, number]>("disputes", [s.disputeId]);
  const rec = idx.bySale.get(Number(s.saleIndex));
  const notices = names.filter((n) => !n.startsWith("Case file:")).length;
  check(caseFileOk(names), `dispute ${s.disputeId} (sale ${s.saleIndex}, ${rec?.mode ?? "?"}): one Case file from the deployer${notices ? ` (+${notices} other item(s): only look-alike notices are allowed)` : ""}: ${names.join(" | ") || "none"}; ${ruled ? `ruling ${ruling}` : "not ruled yet"}`);
}

// Refunds and release.
if (ep.status >= STATUS.indexOf("Ruled")) {
  const refunds = await logsChunked((from, to) =>
    pub.getLogs({ address: vault, event: parseAbiItem("event Refund(uint256 indexed epoch, uint256 indexed index, address indexed buyer, uint256 amount, bool pushed)"), args: { epoch }, fromBlock: from, toBlock: to }),
  );
  const per = ep.decided > 0 ? (price * BigInt(ep.liable)) / BigInt(ep.decided) : 0n;
  console.log(`      harm rate ${ep.liable}/${ep.decided}, refund per sale ${fmtUsdc(per)}, paidOut ${fmtUsdc(ep.paidOut)}`);
  check(refunds.length === sales.length || per === 0n, `one Refund event per sale (${refunds.length}/${sales.length})`);
  check(refunds.every((r) => r.args.amount === per), `every refund is ${fmtUsdc(per)}`);
  // A 0 refund (epoch ruled 0 liable) is emitted with pushed = false and is not owed; the line above already checked
  // every amount equals per, so `?? 0n` cannot hide a missing amount.
  check(
    refundsAllPushed(refunds.map((r) => ({ amount: r.args.amount ?? 0n, pushed: r.args.pushed === true }))),
    `every refund was pushed (none left owed${per === 0n ? "; every refund is 0, and a 0 refund is never sent" : ""})`,
  );
  check(ep.paidOut === per * BigInt(sales.length), `paidOut = per x sales`);
  check(ep.released, `seller remainder released`);
}
console.log(fails ? `${fails} check(s) FAILED` : "all checks passed");
process.exitCode = fails ? 1 : 0;
