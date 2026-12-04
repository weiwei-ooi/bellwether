// The buyer kit's signer: for each paid refund of a buyer wallet, read its preference, check, quote, and sign one
// conversion order. Writes {order, sig} lines to state/orders/<network>-<vault>-<epoch>.jsonl (no secrets).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  createPublicClient,
  getAddress,
  http,
  recoverTypedDataAddress,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from "viem";
import { sepolia } from "viem/chains";
import { clients, vaultAbi } from "@bellwether/ops/lib/chain.js";
import { readJson, REPO_DIR as OPS_REPO, type Network } from "@bellwether/ops/lib/config.js";
import { universalResolverReader, type EnsReader } from "@bellwether/ens/src/resolve.js";
import { join } from "node:path";
import { ADDR, POOL_KEY, chainlinkAbi, converterAbi, ordersPath, quoterAbi, usdc3009Abi } from "./config.js";
import { NATIVE, conversionTypedData, orderNonce, parseSigned, serializeSigned, signConversion, type Order, type SignedOrder } from "./order.js";
import { planRefund, type Asset, type Decision } from "./plan.js";
import { hdPref, preferenceFromEnsip31, type PrefsFile } from "./prefs.js";
import { minOutFromQuote, oracleOut } from "./price.js";

export type Wallet = { label: string; account: LocalAccount; hdIndex?: number; ens?: string; asset?: Asset };

export type SignRow = {
  wallet: string;
  buyer: Address;
  saleIndex: number;
  refund: string;
  pref: Asset;
  prefSource: string;
  quote?: string;
  oracleOut?: string;
  decision: Decision | "skip:pending";
  minOut?: string;
  orderNonce?: Hex;
};

export type SignOpts = {
  net: Network;
  vault: { name: string; address: Address };
  epoch: number;
  converter: Address;
  wallets: Wallet[];
  prefs: PrefsFile;
  assetOverride?: Asset;
  slippageBps: bigint;
  maxWorseBps: bigint;
  minOutOverride?: bigint;
  ttlSeconds: number;
  ensReader?: EnsReader | null;
};

/** ENSIP-11 coin type of Arbitrum Sepolia: 0x80000000 | 421614. */
export const ARB_COIN_TYPE = 0x80000000n | 421614n;

export function ensReaderFromEnv(): EnsReader {
  const rpc = process.env.ENS_RPC_URL ?? process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
  const client = createPublicClient({ chain: sepolia, transport: http(rpc, { retryCount: 3, timeout: 30_000 }) }) as PublicClient;
  return universalResolverReader(client);
}

/** The buyer's own name decides, but only if the name's Arbitrum Sepolia address record is the buyer (forward check),
 *  so a name cannot speak for a wallet it does not point to. */
export async function ensPreference(reader: EnsReader, name: string, buyer: Address): Promise<Asset | null> {
  const a = await reader.addr(name, ARB_COIN_TYPE);
  if (!a || a.length !== 42 || getAddress(a) !== getAddress(buyer)) {
    console.log(`  ens: ${name} does not resolve to ${buyer} on eip155:421614 (got ${a ?? "nothing"}); ignoring the name`);
    return null;
  }
  const data = await reader.data(name, "payment-preference");
  if (!data) return null;
  return preferenceFromEnsip31(data, 421614, ADDR.usdc, ADDR.weth);
}

function opsDeployBlock(net: Network, vault: Address): bigint {
  const d = readJson<{ vaults?: Record<string, { address: string; block: string }> }>(
    join(OPS_REPO, "packages", "ops", "deployments", `${net.isFork ? "arbitrumSepolia" : net.name}.json`),
    {},
  );
  const hit = Object.values(d.vaults ?? {}).find((v) => v.address.toLowerCase() === vault.toLowerCase());
  return BigInt(hit?.block ?? "0");
}

/** Final audit (as N2-L1 for the seller store): a malformed line (a partial append after a kill or ENOSPC) is
 *  skipped with a warning instead of failing every later sign and relay run. A lost order only means the buyer
 *  signs again. */
export function readOrders(path: string, warn: (m: string) => void = (m) => console.warn(m)): SignedOrder[] {
  if (!existsSync(path)) return [];
  const out: SignedOrder[] = [];
  readFileSync(path, "utf8")
    .split("\n")
    .forEach((l, i) => {
      if (!l.trim()) return;
      try {
        out.push(parseSigned(l));
      } catch (e) {
        warn(`${path}:${i + 1}: skipped a malformed order line (${(e as Error).message.slice(0, 80)})`);
      }
    });
  return out;
}

/** Appends lines, starting a fresh line when the file does not end in one (a partial write costs only itself). */
function appendLines(file: string, text: string) {
  const prev = existsSync(file) ? readFileSync(file, "utf8") : "";
  const fresh = prev.length > 0 && !prev.endsWith("\n");
  appendFileSync(file, (fresh ? "\n" : "") + text);
}

export async function signOrders(o: SignOpts): Promise<SignRow[]> {
  const { pub } = clients(o.net);
  const chainId = await pub.getChainId();
  const vault = o.vault.address;
  const file = ordersPath(o.net, o.vault.name, o.epoch);
  const existing = readOrders(file);
  const [, answer] = await pub.readContract({ address: ADDR.chainlinkEthUsd, abi: chainlinkAbi, functionName: "latestRoundData" });
  const now = (await pub.getBlock()).timestamp;

  // all sales of the epoch (pages of 200)
  type Sale = { buyer: Address; amount: bigint; nonce: Hex };
  const sales: Sale[] = [];
  for (let from = 0; ; from += 200) {
    const page = (await pub.readContract({ address: vault, abi: vaultAbi, functionName: "salesPage", args: [BigInt(o.epoch), BigInt(from), 200n] } as never)) as Sale[];
    sales.push(...page);
    if (page.length < 200) break;
  }

  // pushed refunds: Refund(epoch, index, buyer, amount, pushed) logs; OwedClaimed means an owed refund was pulled
  const fromBlock = opsDeployBlock(o.net, vault);
  const pushedByIndex = new Map<number, boolean>();
  const claimed = new Set<string>();
  let logsOk = true;
  try {
    const refundEv = (vaultAbi as readonly { type: string; name?: string }[]).find((x) => x.type === "event" && x.name === "Refund");
    const claimEv = (vaultAbi as readonly { type: string; name?: string }[]).find((x) => x.type === "event" && x.name === "OwedClaimed");
    const logs = await pub.getLogs({ address: vault, event: refundEv as never, args: { epoch: BigInt(o.epoch) } as never, fromBlock, toBlock: "latest" });
    for (const l of logs as unknown as { args: { index: bigint; pushed: boolean } }[]) pushedByIndex.set(Number(l.args.index), l.args.pushed);
    const cl = await pub.getLogs({ address: vault, event: claimEv as never, fromBlock, toBlock: "latest" });
    for (const l of cl as unknown as { args: { buyer: Address } }[]) claimed.add(l.args.buyer.toLowerCase());
  } catch (e) {
    logsOk = false;
    console.log(`  logs unavailable (${(e as Error).message.split("\n")[0]}); using owed(buyer) == 0 as "pushed"`);
  }

  const rows: SignRow[] = [];
  const out: SignedOrder[] = [];
  // USDC already queued ahead of this run's orders (signed earlier, unexpired, not yet used): the relayer sends the
  // file in order, so those swaps run first
  // An order is pending while it is unexpired and its authorization unused. A sale can have several orders in the file
  // (a fallback burns one and the next run signs another), so every one is checked, and a sale counts once.
  const pendingBySale = new Map<string, SignedOrder>();
  const saleKey = (buyer: Address, saleNonce: Hex) => `${getAddress(buyer)}:${saleNonce.toLowerCase()}`;
  let cumIn = 0n;
  for (const x of existing) {
    if (x.order.validBefore <= now || getAddress(x.order.vault) !== getAddress(vault) || getAddress(x.converter) !== getAddress(o.converter)) continue;
    const k = saleKey(x.order.buyer, x.order.saleNonce);
    if (pendingBySale.has(k)) continue;
    const used = await pub.readContract({ address: ADDR.usdc, abi: usdc3009Abi, functionName: "authorizationState", args: [x.order.buyer, x.orderNonce] });
    if (!used) {
      pendingBySale.set(k, x);
      cumIn += x.refund;
    }
  }
  const quoteCache = new Map<bigint, bigint>();
  const quoteCum = async (amount: bigint): Promise<bigint> => {
    if (amount === 0n) return 0n;
    const hit = quoteCache.get(amount);
    if (hit !== undefined) return hit;
    const { result } = await pub.simulateContract({
      address: ADDR.quoter,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: POOL_KEY, zeroForOne: true, exactAmount: amount, hookData: "0x" }],
    });
    quoteCache.set(amount, result[0]);
    return result[0];
  };
  for (const w of o.wallets) {
    const buyer = getAddress(w.account.address);
    // preference: flag > ENS name > config
    let pref: Asset;
    let prefSource: string;
    if (o.assetOverride) {
      pref = o.assetOverride;
      prefSource = "flag";
    } else if (w.ens && o.ensReader) {
      const p = await ensPreference(o.ensReader, w.ens, buyer);
      pref = p ?? w.asset ?? o.prefs.default;
      prefSource = p ? `ens:${w.ens}` : "config";
    } else {
      pref = w.asset ?? (w.hdIndex !== undefined ? hdPref(o.prefs, w.hdIndex) : o.prefs.default);
      prefSource = "config";
    }
    let usdcLeft = await pub.readContract({ address: ADDR.usdc, abi: usdc3009Abi, functionName: "balanceOf", args: [buyer] });
    const owed = logsOk ? 0n : ((await pub.readContract({ address: vault, abi: vaultAbi, functionName: "owed", args: [buyer] } as never)) as bigint);

    for (let i = 0; i < sales.length; i++) {
      if (getAddress(sales[i].buyer) !== buyer) continue;
      const saleNonce = sales[i].nonce;
      const [, idx, refund] = (await pub.readContract({
        address: o.converter,
        abi: converterAbi,
        functionName: "refundOf",
        args: [vault, buyer, saleNonce],
      } as never)) as [bigint, bigint, bigint];
      if (Number(idx) !== i) throw new Error(`refundOf index ${idx} != sale index ${i}`);
      const converted = (await pub.readContract({ address: o.converter, abi: converterAbi, functionName: "converted", args: [vault, buyer, saleNonce] } as never)) as boolean;
      const pushed = logsOk ? pushedByIndex.get(i) === true || claimed.has(buyer.toLowerCase()) : owed === 0n;
      const row: SignRow = { wallet: w.label, buyer, saleIndex: i, refund: refund.toString(), pref, prefSource, decision: "keep" };

      // any unexpired order for this sale, signed earlier and not yet used, is still pending (not only the first one
      // in the file: after a fallback the first is used and a later one is the live order)
      const pending = pendingBySale.get(saleKey(buyer, saleNonce));
      if (pending && !converted) {
        row.decision = "skip:pending";
        row.orderNonce = pending.orderNonce;
        usdcLeft -= refund;
        rows.push(row);
        continue;
      }

      let quote: bigint | null = null;
      const oracle = oracleOut(refund, answer);
      const needsQuote = refund > 0n && !converted && pref !== "usdc" && pushed && usdcLeft >= refund;
      if (needsQuote) {
        // Orders in one batch execute one after another and each moves the price, so quote this order at the margin:
        // quote(earlier orders + this one) − quote(earlier orders). The oracle check and minOut then hold for the
        // last order of the batch too, not only the first.
        try {
          const before = await quoteCum(cumIn);
          const after = await quoteCum(cumIn + refund);
          quote = after - before;
        } catch {
          quote = null;
        }
        row.quote = quote?.toString();
        row.oracleOut = oracle.toString();
      }
      row.decision = planRefund({ refund, pushed, converted, usdcBalance: usdcLeft, pref, quote, oracle, maxWorseBps: o.maxWorseBps });
      if (row.decision !== "sign") {
        rows.push(row);
        continue;
      }

      const minOut = o.minOutOverride ?? minOutFromQuote(quote!, o.slippageBps);
      const order: Order = {
        vault,
        buyer,
        saleNonce,
        assetOut: pref === "weth" ? ADDR.weth : NATIVE,
        minOut,
        validAfter: 0n,
        validBefore: now + BigInt(o.ttlSeconds),
      };
      const local = orderNonce(order, o.converter, chainId);
      const onchain = (await pub.readContract({ address: o.converter, abi: converterAbi, functionName: "orderNonce", args: [order] } as never)) as Hex;
      if (local !== onchain) throw new Error(`orderNonce mismatch: local ${local} != converter ${onchain}`);
      const sig = await signConversion(w.account, order, refund, o.converter, chainId, ADDR.usdc);
      const back = await recoverTypedDataAddress({ ...conversionTypedData(order, refund, o.converter, chainId, ADDR.usdc), signature: sig });
      if (getAddress(back) !== buyer) throw new Error("signature does not recover to the buyer");
      usdcLeft -= refund;
      cumIn += refund;
      row.minOut = minOut.toString();
      row.orderNonce = local;
      rows.push(row);
      out.push({
        order,
        sig,
        refund,
        orderNonce: local,
        converter: o.converter,
        chainId,
        epoch: o.epoch,
        saleIndex: i,
        label: w.label,
        quote: quote!,
        oracleOut: oracle,
        prefSource,
        signedAt: new Date().toISOString(),
      });
    }
  }
  if (out.length) {
    mkdirSync(dirname(file), { recursive: true });
    appendLines(file, out.map((x) => serializeSigned(x) + "\n").join(""));
  }
  return rows;
}
