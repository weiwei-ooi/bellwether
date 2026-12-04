// The Uniswap layer, read live: BellwetherRefundConverter's RefundConverted / ConversionFellBack events, joined to
// the vaults' own Refund events, Chainlink ETH/USD at each conversion's block, and our v4 pool from StateView.
// A conversion is shown only when it belongs to a vault this site knows and matches a paid Refund exactly (same
// vault, epoch, sale index and buyer, and usdcIn equal to that refund): the converter accepts any vault address, so
// an event about anything else is never displayed. Read-only, like the rest of the site.
import { formatEther, getAddress, parseAbi, parseEventLogs, toFunctionSelector, type Address, type Hex, type Log } from "viem";
import { arbClient, blockTimes, getLogsChunked, latestBlock, vaultLogs, type TimelineStep } from "./chain";
import { cached, isArr, isNum, isObj } from "./cache";
import { CHAINLINK_ETH_USD, SITE, UNISWAP, V4_STATE_VIEW, WETH9, knownVault } from "./config";
import { isPaidRefund } from "./epochText";
import { formatUsdc } from "./stats";

export const converterEventsAbi = parseAbi([
  "event RefundConverted(address indexed vault, uint256 indexed epoch, address indexed buyer, uint256 saleIndex, uint256 usdcIn, address assetOut, uint256 amountOut)",
  "event ConversionFellBack(address indexed vault, uint256 indexed epoch, address indexed buyer, uint256 saleIndex, uint256 usdcReturned, bytes reason)",
]);
export const chainlinkAbi = parseAbi(["function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)"]);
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
  /** Chainlink ETH/USD at the conversion's block (null if that historical read failed). */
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

/** The epoch timeline's "Converted (Uniswap v4)" step, inserted after "Distributed", when any refund of the epoch
 *  was later taken in ETH (or tried and fell back). Its time is the first conversion's block time. */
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
      : "no refund was converted") + (fell ? `; ${fell} order${fell === 1 ? "" : "s"} fell back and kept USDC` : "");
  const seen = new Set<string>();
  const txs = rows.flatMap((r) => (seen.has(r.txHash) ? [] : (seen.add(r.txHash), [{ hash: r.txHash, block: r.block, label: r.kind === "converted" ? `sale ${r.index + 1}` : `sale ${r.index + 1} fell back` }])));
  const step: TimelineStep = { key: "converted", label: "Converted (Uniswap v4)", state: "done", detail, time: times.length ? Math.min(...times) : null, txs };
  const at = steps.findIndex((s) => s.key === "distributed");
  const out = [...steps];
  out.splice(at === -1 ? out.length : at + 1, 0, step);
  return out;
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

/** Chainlink ETH/USD (8 decimals) as of `block` (historical eth_call). null if the RPC cannot serve that block. */
export async function chainlinkAt(block: bigint | "latest"): Promise<number | null> {
  const read = async () => {
    const r = await arbClient().readContract({ address: CHAINLINK_ETH_USD, abi: chainlinkAbi, functionName: "latestRoundData", ...(block === "latest" ? {} : { blockNumber: block }) });
    return Number(r[1]) / 1e8;
  };
  try {
    if (block === "latest") return await cached("uni:cl:latest", { ttlMs: 20_000, validate: isNum }, read);
    return await cached(`uni:cl:${block}`, { ttlMs: IMMUTABLE_TTL, validate: isNum }, read);
  } catch {
    return null;
  }
}

async function priced(rows: ConverterLog[]): Promise<Conversion[]> {
  const blocks = [...new Set(rows.map((r) => r.block))];
  const [prices, times] = await Promise.all([
    Promise.all(blocks.map(async (b) => [b.toString(), await chainlinkAt(b)] as const)).then((e) => new Map(e)),
    blockTimes(blocks).catch(() => new Map<string, number>()),
  ]);
  return rows.map((r) => withPrice(r, prices.get(r.block.toString()) ?? null, times.get(r.block.toString()) ?? null));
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
  const rows = await priced([...joined.values()]);
  return new Map(rows.map((r) => [r.index, r]));
}

/** The conversions of one buyer's paid refunds (the /me page), keyed by convKey. */
export async function conversionsForBuyer(buyer: Address, refunds: RefundRef[]): Promise<Map<string, Conversion>> {
  if (!UNISWAP || !refunds.length) return new Map();
  const logs = (await converterLogs()).filter((l) => l.buyer.toLowerCase() === buyer.toLowerCase());
  const joined = joinConversions(logs, refunds, known);
  const rows = await priced([...joined.values()]);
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
  /** Sum of ETH/WETH paid out, and USDC swapped in, over all shown conversions. */
  ethOut: bigint;
  usdcIn: bigint;
};

export type ConversionTotals = { converted: number; fellBack: number; wallets: number; ethOut: bigint; usdcIn: bigint };

/** Every shown conversion of the Kleros vaults' paid refunds, summed (no StateView read: the home page's line). */
export async function conversionTotals(): Promise<ConversionTotals> {
  if (!UNISWAP) return { converted: 0, fellBack: 0, wallets: 0, ethOut: 0n, usdcIn: 0n };
  const [logs, refunds] = await Promise.all([converterLogs(), allPaidRefunds()]);
  const joined = [...joinConversions(logs, refunds, known).values()];
  const conv = joined.filter((l) => l.kind === "converted");
  return {
    converted: conv.length,
    fellBack: joined.length - conv.length,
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
    chainlinkAt("latest"),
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
    ethOut: t.ethOut,
    usdcIn: t.usdcIn,
  };
}
