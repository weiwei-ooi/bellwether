// The Uniswap layer, read live: BellwetherRefundConverter's RefundConverted / ConversionFellBack events, joined to
// the vaults' own Refund events, Chainlink ETH/USD at each conversion's block, and our v4 pool from StateView.
// Chainlink at a conversion's block is never an eth_call at that past block (the primary RPC keeps no archive state):
// it is the price baked at build time (scripts/sync-data.ts, keyed by tx hash), or for a conversion newer than the
// build, the round in force at that block's time, found with latestRoundData + getRoundData on current state.
// A conversion is shown only when it belongs to a vault this site knows and matches a paid Refund exactly (same
// vault, epoch, sale index and buyer, and usdcIn equal to that refund): the converter accepts any vault address, so
// an event about anything else is never displayed. Read-only, like the rest of the site.
import { formatEther, getAddress, parseAbi, parseEventLogs, toFunctionSelector, type Address, type Hex, type Log } from "viem";
import { arbClient, blockTimes, getLogsChunked, latestBlock, vaultLogs, type TimelineStep } from "./chain";
import { cached, isArr, isNum, isObj } from "./cache";
import { CHAINLINK_ETH_USD, SITE, UNISWAP, V4_STATE_VIEW, WETH9, knownVault } from "./config";
import { chainlinkAbi, converterEventsAbi } from "./uniswapAbi";
import { answerToUsd, roundAtOrBefore, type BakedPrice, type Round } from "./chainlinkRounds";
import { isPaidRefund } from "./epochText";
import { formatUsdc } from "./stats";

export { chainlinkAbi, converterEventsAbi };
export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

const ZERO = "0x0000000000000000000000000000000000000000";
const LOG_TTL = 30_000;
const IMMUTABLE_TTL = 24 * 3600_000;

/** One converter event, decoded. */
export type ConverterLog = {
  kind: "converted" | "fell-back";
  vault: Address;
  epoch: number;
  buyer: Address;
  index: number;
  usdc: bigint;
  /** RefundConverted only: the asset actually paid (0x0 = native ETH, or WETH9). */
  assetOut: Address | null;
  amountOut: bigint;
  /** ConversionFellBack only: the revert data the swap failed with. */
  reason: Hex | null;
  txHash: Hex;
  block: bigint;
  logIndex: number;
};

/** A conversion joined to its refund, with the price it got. */
export type Conversion = ConverterLog & {
  asset: "ETH" | "WETH" | null;
  /** Chainlink ETH/USD at the conversion's block: baked at build time, else the round in force at its time (null if
   *  neither is known; always null for a fell-back order, which shows no price). */
  chainlink: number | null;
  /** USDC paid per ETH received (converted only). */
  effective: number | null;
  /** How much worse than Chainlink, in basis points (negative: better for the buyer). */
  bpsWorse: number | null;
  reasonName: string | null;
  /** Block time (unix s) of the conversion, when read. */
  time: number | null;
};

/** The refund a conversion must match: a paid Refund event of a vault. */
export type RefundRef = { vault: string; epoch: number; index: number; buyer: string; amount: bigint };

export const convKey = (vault: string, epoch: number, index: number) => `${vault.toLowerCase()}:${epoch}:${index}`;

// ---------------------------------------------------------------- pure (tested)

/** Errors a v4 swap through the converter can fall back with, by selector. Anything else shows its selector. */
const REASONS = ["PartialFill()", "Slippage(uint256,uint256)", "PriceLimitAlreadyExceeded(uint160,uint160)", "PriceLimitOutOfBounds(uint160)", "PoolNotInitialized()", "CurrencyNotSettled()", "Error(string)", "Panic(uint256)"];
const REASON_BY_SELECTOR = new Map(REASONS.map((r) => [toFunctionSelector(`function ${r}`), r.slice(0, r.indexOf("("))]));

export function reasonName(reason: Hex | null | undefined): string | null {
  if (!reason || reason.length < 10) return reason ? "unknown" : null;
  return REASON_BY_SELECTOR.get(reason.slice(0, 10).toLowerCase() as Hex) ?? reason.slice(0, 10);
}

/** Fallbacks we caused on purpose, to show the safety net: an order signed with a minimum ETH amount no swap could
 *  meet (docs/uniswap-demo.md, HD 3005 with --min-out-override 1e18). Any other fallback is shown as a real one. */
const TEST_FALLBACK_TXS = new Set(["0xae330ceebb0a6ff87e2128962d05696eacb8b2e0f8cf2ab119c45ff59a8a8298"]);
export const isFallbackTest = (c: { kind: string; txHash?: string }) => c.kind === "fell-back" && !!c.txHash && TEST_FALLBACK_TXS.has(c.txHash.toLowerCase());

/** "1 order fell back and kept USDC", saying which ones were our deliberate tests. "" when none fell back. `short`
 *  (the timeline step) names a test in a few words, since the card on the same page explains it in full. */
export function fellBackText(rows: { kind: string; txHash?: string }[], short = false): string {
  const fell = rows.filter((r) => r.kind === "fell-back");
  const test = fell.filter(isFallbackTest).length;
  const real = fell.length - test;
  return [
    test
      ? short
        ? `${test} order${test === 1 ? " was a deliberate safety-net test" : "s were deliberate safety-net tests"} and stayed in USDC`
        : `${test} order${test === 1 ? " was" : "s were"} sent on purpose with a minimum ETH amount no swap could meet, to test the safety net: the swap was refused and the buyer kept its USDC`
      : "",
    real ? `${real} order${real === 1 ? "" : "s"} fell back and kept USDC` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** USDC (6 decimals) paid per ETH (18 decimals) received. */
export function effectivePrice(usdcIn: bigint, weiOut: bigint): number | null {
  if (usdcIn <= 0n || weiOut <= 0n) return null;
  return Number(usdcIn) / 1e6 / (Number(weiOut) / 1e18);
}

/** How much less ETH the buyer got than Chainlink implies, in bps (rounded to 0.1; negative: more). The same
 *  convention as docs/uniswap-demo.md: 1 - chainlink / effective. */
export function bpsWorse(effective: number | null, chainlink: number | null): number | null {
  if (effective === null || chainlink === null || !(chainlink > 0) || !(effective > 0)) return null;
  return Math.round((1 - chainlink / effective) * 1e5) / 10;
}

/** Wei as ETH with about four significant digits and no exponent: 10008533109662 -> "0.00001001". */
export function formatEth(wei: bigint): string {
  if (wei === 0n) return "0";
  const x = Number(formatEther(wei));
  const digits = Math.min(18, Math.max(4, 3 - Math.floor(Math.log10(Math.abs(x)))));
  const f = x.toFixed(digits);
  // Keep four significant digits below 1 ETH ("0.00001000"); drop trailing zeros above it ("1.5", "1").
  return Math.abs(x) >= 1 ? f.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "") : f;
}

/** USDC per ETH from a v4 sqrtPriceX96 for a USDC(6)/WETH(18) pool with USDC as currency0. */
export function poolPrice(sqrtPriceX96: bigint): number | null {
  if (sqrtPriceX96 <= 0n) return null;
  const r = Number(sqrtPriceX96) / 2 ** 96;
  return 1e12 / (r * r);
}

export const usd = (x: number | null, digits = 2) => (x === null ? "—" : x.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));

/** Join converter events to the vaults' paid refunds. A row is kept only if its vault is known (`isKnown`), a paid
 *  Refund with the same vault, epoch, index and buyer exists, and the USDC it moved equals that refund. Per sale, a
 *  conversion wins over a fallback (a buyer can sign again after one), and the latest event of a kind wins. */
export function joinConversions(logs: ConverterLog[], refunds: RefundRef[], isKnown: (vault: string) => boolean): Map<string, ConverterLog> {
  const byKey = new Map(refunds.map((r) => [convKey(r.vault, r.epoch, r.index), r]));
  const out = new Map<string, ConverterLog>();
  const ordered = [...logs].sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1));
  for (const l of ordered) {
    if (!isKnown(l.vault)) continue;
    const k = convKey(l.vault, l.epoch, l.index);
    const r = byKey.get(k);
    if (!r || r.amount <= 0n || r.buyer.toLowerCase() !== l.buyer.toLowerCase() || l.usdc !== r.amount) continue;
    if (l.kind === "converted") {
      const a = l.assetOut?.toLowerCase();
      if (l.amountOut <= 0n || (a !== ZERO && a !== WETH9.toLowerCase())) continue;
    }
    const prev = out.get(k);
    if (prev?.kind === "converted" && l.kind === "fell-back") continue;
    out.set(k, l);
  }
  return out;
}

export function withPrice(l: ConverterLog, chainlink: number | null, time: number | null = null): Conversion {
  const conv = l.kind === "converted";
  const effective = conv ? effectivePrice(l.usdc, l.amountOut) : null;
  return {
    ...l,
    asset: conv ? (l.assetOut?.toLowerCase() === ZERO ? "ETH" : "WETH") : null,
    chainlink,
    effective,
    bpsWorse: bpsWorse(effective, chainlink),
    reasonName: conv ? null : reasonName(l.reason),
    time,
  };
}

/** The epoch timeline's "Converted (Uniswap v4)" step, inserted after "Distributed" (and after any later step that
 *  happened before it, such as "Released"), when any refund of the epoch was later taken in ETH (or tried and fell
 *  back). Its time is the first conversion's block time. */
export function withConversionStep(steps: TimelineStep[], conv: Conversion[]): TimelineStep[] {
  if (!conv.length) return steps;
  const rows = [...conv].sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1));
  const done = rows.filter((r) => r.kind === "converted");
  const fell = rows.length - done.length;
  const wallets = new Set(done.map((r) => r.buyer.toLowerCase())).size;
  const usdcIn = done.reduce((a, r) => a + r.usdc, 0n);
  const ethOut = done.reduce((a, r) => a + r.amountOut, 0n);
  const times = rows.map((r) => r.time).filter((t): t is number => t !== null);
  const detail =
    (done.length
      ? `${done.length} refund${done.length === 1 ? "" : "s"} (${wallets} wallet${wallets === 1 ? "" : "s"}) taken in ETH after the USDC refund: ${formatUsdc(usdcIn)} USDC to ${formatEth(ethOut)} ETH through the v4 pool; a relayer paid the gas`
      : "no refund was converted") + (fell ? `; ${fellBackText(rows, true)}` : "");
  // One link per transaction, labelled by everything it carried: a relayer batches many orders into one tx.
  const byTx = new Map<string, Conversion[]>();
  for (const r of rows) byTx.set(r.txHash, [...(byTx.get(r.txHash) ?? []), r]);
  const txs = [...byTx.values()].map((g) => ({ hash: g[0].txHash, block: g[0].block, label: convTxLabel(g) }));
  const step: TimelineStep = { key: "converted", label: "Converted (Uniswap v4)", state: "done", detail, time: times.length ? Math.min(...times) : null, txs };
  const d = steps.findIndex((s) => s.key === "distributed");
  let at = d === -1 ? steps.length : d + 1;
  // Keep the timeline in time order: a buyer may convert hours after the seller's remainder was released.
  if (step.time !== null) while (at < steps.length && steps[at].time !== null && (steps[at].time as number) <= step.time) at++;
  const out = [...steps];
  out.splice(at, 0, step);
  return out;
}

/** The label of one conversion transaction: "sale 1", "sale 6 fell back", or for a batch "9 refunds" /
 *  "8 refunds, 1 fell back" / "3 orders fell back". */
export function convTxLabel(g: (Pick<Conversion, "kind" | "index"> & { txHash?: string })[]): string {
  if (g.length === 1) return g[0].kind === "converted" ? `sale ${g[0].index + 1}` : `sale ${g[0].index + 1} ${isFallbackTest(g[0]) ? "fallback test" : "fell back"}`;
  const conv = g.filter((x) => x.kind === "converted").length;
  const fb = g.length - conv;
  const parts = [conv ? `${conv} refund${conv === 1 ? "" : "s"}` : "", fb ? `${fb} ${conv ? "" : fb === 1 ? "order " : "orders "}fell back` : ""];
  return parts.filter(Boolean).join(", ");
}

// ---------------------------------------------------------------- chain reads

const isLogs = (v: unknown) => isArr(v) && v.every((l) => isObj(l) && (l.kind === "converted" || l.kind === "fell-back") && typeof l.block === "bigint" && typeof l.usdc === "bigint");

/** Every RefundConverted / ConversionFellBack the converter ever emitted, oldest first. [] if the layer is not deployed. */
export async function converterLogs(): Promise<ConverterLog[]> {
  const u = UNISWAP;
  if (!u) return [];
  return cached(`uni:logs:${u.converter.toLowerCase()}`, { ttlMs: LOG_TTL, validate: isLogs }, async () => {
    const c = arbClient();
    const to = await latestBlock();
    const raw = await getLogsChunked((a, b) => c.getLogs({ address: u.converter, events: converterEventsAbi, fromBlock: a, toBlock: b }) as Promise<Log[]>, BigInt(u.converterBlock), to);
    return parseEventLogs({ abi: converterEventsAbi, logs: raw, strict: true })
      .filter((l) => l.address.toLowerCase() === u.converter.toLowerCase())
      .map((l): ConverterLog => {
        const a = l.args as Record<string, any>;
        const conv = l.eventName === "RefundConverted";
        return {
          kind: conv ? "converted" : "fell-back",
          vault: getAddress(a.vault),
          epoch: Number(a.epoch),
          buyer: getAddress(a.buyer),
          index: Number(a.saleIndex),
          usdc: (conv ? a.usdcIn : a.usdcReturned) as bigint,
          assetOut: conv ? getAddress(a.assetOut) : null,
          amountOut: conv ? (a.amountOut as bigint) : 0n,
          reason: conv ? null : (a.reason as Hex),
          txHash: l.transactionHash as Hex,
          block: l.blockNumber as bigint,
          logIndex: l.logIndex as number,
        };
      })
      .sort((x, y) => (x.block === y.block ? x.logIndex - y.logIndex : x.block < y.block ? -1 : 1));
  });
}

/** Chainlink ETH/USD now (latestRoundData on current state). null if it cannot be read. */
export async function chainlinkNow(): Promise<number | null> {
  try {
    return await cached("uni:cl:latest", { ttlMs: 20_000, validate: isNum }, async () => {
      const r = await arbClient().readContract({ address: CHAINLINK_ETH_USD, abi: chainlinkAbi, functionName: "latestRoundData" });
      return answerToUsd(r[1]);
    });
  } catch {
    return null;
  }
}

const toRound = (r: readonly [bigint, bigint, bigint, bigint, bigint]): Round => ({ roundId: r[0], answer: r[1], updatedAt: Number(r[3]) });

/** Chainlink ETH/USD in force at unix time `t` (the round with the latest updatedAt <= t), from current state only:
 *  latestRoundData, then getRoundData walking back. null if it cannot be read. */
export async function chainlinkAtTime(t: number): Promise<number | null> {
  try {
    return await cached(`uni:clt:${t}`, { ttlMs: IMMUTABLE_TTL, validate: isNum }, async () => {
      const c = arbClient();
      const latest = toRound(await c.readContract({ address: CHAINLINK_ETH_USD, abi: chainlinkAbi, functionName: "latestRoundData" }));
      const r = await roundAtOrBefore(latest, t, async (id) => {
        try {
          return toRound(await c.readContract({ address: CHAINLINK_ETH_USD, abi: chainlinkAbi, functionName: "getRoundData", args: [id] }));
        } catch {
          return null;
        }
      });
      if (!r) throw new Error("no Chainlink round at that time");
      return answerToUsd(r.answer);
    });
  } catch {
    return null;
  }
}

/** The build's baked price of a conversion tx (src/generated/site.json uniswap.prices), if any. */
export function bakedPrice(txHash: string, prices: Record<string, BakedPrice> | undefined = UNISWAP?.prices): BakedPrice | null {
  const p = prices?.[txHash.toLowerCase()];
  return p && typeof p.chainlink === "number" && p.chainlink > 0 ? p : null;
}

/** Each row's Chainlink price and block time: the baked ones first; the rest (conversions newer than the build) by
 *  block time and getRoundData. A fell-back row shows no price, so none is read for it. */
export async function priceConversions(rows: ConverterLog[], prices: Record<string, BakedPrice> | undefined = UNISWAP?.prices): Promise<Conversion[]> {
  const baked = new Map(rows.map((r) => [r.txHash.toLowerCase(), bakedPrice(r.txHash, prices)]));
  const needTime = [...new Set(rows.filter((r) => baked.get(r.txHash.toLowerCase())?.time == null).map((r) => r.block))];
  const times = needTime.length ? await blockTimes(needTime).catch(() => new Map<string, number>()) : new Map<string, number>();
  const timeOf = (r: ConverterLog) => baked.get(r.txHash.toLowerCase())?.time ?? times.get(r.block.toString()) ?? null;
  const live = [...new Set(rows.filter((r) => r.kind === "converted" && !baked.get(r.txHash.toLowerCase())).map(timeOf).filter((t): t is number => t !== null))];
  const liveAt = new Map(await Promise.all(live.map(async (t) => [t, await chainlinkAtTime(t)] as const)));
  return rows.map((r) => {
    const b = baked.get(r.txHash.toLowerCase());
    const time = timeOf(r);
    const cl = b ? b.chainlink : r.kind === "converted" && time !== null ? (liveAt.get(time) ?? null) : null;
    return withPrice(r, cl, time);
  });
}

const known = (v: string) => !!knownVault(v);

/** The conversions of one epoch's paid refunds, by sale index. */
export async function conversionsForEpoch(vault: Address, epoch: number, refunds: Map<number, { index: number; buyer: string; amount: bigint }>): Promise<Map<number, Conversion>> {
  if (!UNISWAP || !refunds.size) return new Map();
  const logs = (await converterLogs()).filter((l) => l.vault.toLowerCase() === vault.toLowerCase() && l.epoch === epoch);
  const joined = joinConversions(
    logs,
    [...refunds.values()].map((r) => ({ vault, epoch, index: r.index, buyer: r.buyer, amount: r.amount })),
    known,
  );
  const rows = await priceConversions([...joined.values()]);
  return new Map(rows.map((r) => [r.index, r]));
}

/** The conversions of one buyer's paid refunds (the /me page), keyed by convKey. */
export async function conversionsForBuyer(buyer: Address, refunds: RefundRef[]): Promise<Map<string, Conversion>> {
  if (!UNISWAP || !refunds.length) return new Map();
  const logs = (await converterLogs()).filter((l) => l.buyer.toLowerCase() === buyer.toLowerCase());
  const joined = joinConversions(logs, refunds, known);
  const rows = await priceConversions([...joined.values()]);
  return new Map(rows.map((r) => [convKey(r.vault, r.epoch, r.index), r]));
}

/** Every paid refund of the Kleros vaults this site was built with. */
export async function allPaidRefunds(): Promise<RefundRef[]> {
  const all = await Promise.all(SITE.vaults.map((v) => vaultLogs(v.address)));
  return all.flatMap((logs, i) =>
    logs
      .filter((l) => l.eventName === "Refund" && isPaidRefund({ amount: l.args.amount as bigint }))
      .map((l) => ({ vault: SITE.vaults[i].address, epoch: Number(l.args.epoch), index: Number(l.args.index), buyer: String(l.args.buyer), amount: l.args.amount as bigint })),
  );
}

export type PoolState = {
  sqrtPriceX96: bigint;
  tick: number;
  liquidity: bigint;
  price: number | null;
  chainlink: number | null;
  converted: number;
  fellBack: number;
  /** Of fellBack: our deliberate safety-net tests (isFallbackTest). */
  fellBackTest: number;
  /** Sum of ETH/WETH paid out, and USDC swapped in, over all shown conversions. */
  ethOut: bigint;
  usdcIn: bigint;
};

export type ConversionTotals = { converted: number; fellBack: number; fellBackTest: number; wallets: number; ethOut: bigint; usdcIn: bigint };

/** Every shown conversion of the Kleros vaults' paid refunds, summed (no StateView read: the home page's line). */
export async function conversionTotals(): Promise<ConversionTotals> {
  if (!UNISWAP) return { converted: 0, fellBack: 0, fellBackTest: 0, wallets: 0, ethOut: 0n, usdcIn: 0n };
  const [logs, refunds] = await Promise.all([converterLogs(), allPaidRefunds()]);
  const joined = [...joinConversions(logs, refunds, known).values()];
  const conv = joined.filter((l) => l.kind === "converted");
  return {
    converted: conv.length,
    fellBack: joined.length - conv.length,
    fellBackTest: joined.filter(isFallbackTest).length,
    wallets: new Set(conv.map((l) => l.buyer.toLowerCase())).size,
    ethOut: conv.reduce((a, l) => a + l.amountOut, 0n),
    usdcIn: conv.reduce((a, l) => a + l.usdc, 0n),
  };
}

/** Our pool's live price and active liquidity (StateView), Chainlink now, and the converter's totals. The totals
 *  count only conversions that match a paid refund of a known vault (as the epoch pages do). */
export async function poolState(): Promise<PoolState> {
  const u = UNISWAP;
  if (!u) throw new Error("The Uniswap layer is not deployed on this build");
  const c = arbClient();
  const [slot0, liquidity, chainlink, t] = await Promise.all([
    c.readContract({ address: V4_STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [u.poolId] }),
    c.readContract({ address: V4_STATE_VIEW, abi: stateViewAbi, functionName: "getLiquidity", args: [u.poolId] }),
    chainlinkNow(),
    conversionTotals(),
  ]);
  return {
    sqrtPriceX96: slot0[0],
    tick: Number(slot0[1]),
    liquidity,
    price: poolPrice(slot0[0]),
    chainlink,
    converted: t.converted,
    fellBack: t.fellBack,
    fellBackTest: t.fellBackTest,
    ethOut: t.ethOut,
    usdcIn: t.usdcIn,
  };
}
