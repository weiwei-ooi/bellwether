// BellwetherExactScheme: the stock x402 `exact` EVM facilitator scheme, except that settlement goes
// through BellwetherVault.settleX402 so every paid call is recorded as a Sale of the vault's open epoch.
//   verify / getExtra / getSigners -> stock ExactEvmScheme (all signature, 1271/6492, time and amount checks,
//                                     plus the USDC transferWithAuthorization simulation)
//   settle -> stock verify again, then vault.settleX402(from, value, validAfter, validBefore, nonce, signature),
//             only when requirements.payTo is an allowlisted vault; the receipt must hold USDC
//             Transfer(from, vault, value) and the vault's Sale(epoch, index, from, nonce, value).
import type { FacilitatorContext, Network, PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator, SettleResponse, VerifyResponse } from "@x402/core/types";
import { decodeEventLog, getAddress, parseAbi, type Address, type Hex, type Log } from "viem";
import { lookupVault, type Allowlist } from "./allowlist.js";

export const ERR_UNKNOWN_PAYTO = "bellwether_payto_not_allowlisted";
export const ERR_NOT_EIP3009 = "bellwether_only_eip3009";
export const ERR_WRONG_NETWORK = "bellwether_wrong_network";
export const ERR_SETTLE_REVERT = "bellwether_settle_would_revert";
export const ERR_TX_FAILED = "bellwether_settle_tx_failed";
export const ERR_NO_TRANSFER = "bellwether_transfer_event_missing";
export const ERR_NO_SALE = "bellwether_sale_event_missing";
/** x402's non-terminal reason: the tx is broadcast (its hash is in `transaction`) but not confirmed yet. The
 *  resource server retries once with the identical payload, and that retry reconciles against the same hash. */
export const ERR_PENDING = "settlement_pending";
export const ERR_ALREADY_SETTLED = "bellwether_already_settled";
export const ERR_IN_FLIGHT = "bellwether_settle_in_flight";

export const settleAbi = parseAbi([
  "function settleX402(address from, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)",
  "event Sale(uint256 indexed epoch, uint256 indexed index, address indexed from, bytes32 nonce, uint256 value)",
]);
export const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

export type SettleArgs = readonly [from: Address, value: bigint, validAfter: bigint, validBefore: bigint, nonce: Hex, signature: Hex];

export const saleOfAbi = parseAbi(["function saleOf(address buyer, bytes32 nonce) view returns (uint256 epoch, uint256 indexPlus1)"]);

/** The chain side of settle, injectable for tests. `send` simulates first and throws with a readable reason. */
export interface VaultSettler {
  send(vault: Address, args: SettleArgs): Promise<Hex>;
  /** Bounded wait for the receipt; throws on timeout or RPC error. */
  wait(hash: Hex): Promise<{ status: "success" | "reverted"; logs: readonly Pick<Log, "address" | "data" | "topics">[] }>;
  /** vault.saleOf(from, nonce): the Sale this authorization already produced, or null. */
  saleOf(vault: Address, from: Address, nonce: Hex): Promise<{ epoch: bigint; index: bigint } | null>;
}

type Eip3009 = {
  signature: Hex;
  authorization: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string };
};

/** The EIP-3009 payload of an `exact` payment, or undefined (Permit2 and anything else is refused). */
export function eip3009Of(p: PaymentPayload): Eip3009 | undefined {
  const b = p.payload as Partial<Eip3009> | undefined;
  const a = b?.authorization;
  if (!b || typeof b.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(b.signature) || !a) return undefined;
  const uint = (s: unknown) => typeof s === "string" && /^[0-9]{1,78}$/.test(s);
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(a.from)) || !/^0x[0-9a-fA-F]{40}$/.test(String(a.to))) return undefined;
  if (!uint(a.value) || !uint(a.validAfter) || !uint(a.validBefore) || !/^0x[0-9a-fA-F]{64}$/.test(String(a.nonce))) return undefined;
  return b as Eip3009;
}

/** Maps the x402 payload to the vault call: settleX402(from, value, validAfter, validBefore, nonce, signature). */
export function settleArgsOf(e: Eip3009): SettleArgs {
  const a = e.authorization;
  return [getAddress(a.from), BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce as Hex, e.signature];
}

export class BellwetherExactScheme implements SchemeNetworkFacilitator {
  readonly scheme = "exact";
  readonly caipFamily = "eip155:*";

  constructor(
    private readonly stock: SchemeNetworkFacilitator,
    private readonly settler: VaultSettler,
    private readonly allow: Allowlist,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  getExtra(network: Network) {
    return this.stock.getExtra(network);
  }
  getSigners(network: Network) {
    return this.stock.getSigners(network);
  }

  /** Bellwether preconditions that the stock scheme does not know about. Returns an error reason or undefined. */
  private precheck(p: PaymentPayload, r: PaymentRequirements): { reason: string; message: string; payer?: string } | undefined {
    const e = eip3009Of(p);
    const payer = e?.authorization.from;
    if (r.network !== `eip155:${this.allow.chainId}`) return { reason: ERR_WRONG_NETWORK, message: `network ${r.network}`, payer };
    if (!lookupVault(this.allow, r.payTo)) return { reason: ERR_UNKNOWN_PAYTO, message: `payTo ${r.payTo} is not a Bellwether vault`, payer };
    if (!e) return { reason: ERR_NOT_EIP3009, message: "only exact/EIP-3009 payloads settle through a vault", payer };
    return undefined;
  }

  async verify(p: PaymentPayload, r: PaymentRequirements, ctx?: FacilitatorContext): Promise<VerifyResponse> {
    const bad = this.precheck(p, r);
    if (bad) return { isValid: false, invalidReason: bad.reason, invalidMessage: bad.message, payer: bad.payer };
    return this.stock.verify(p, r, ctx);
  }

  /** One settlement per (vault, from, nonce) at a time (F1). Only its first caller gets its result: a concurrent
   *  duplicate is refused with ERR_IN_FLIGHT and no tx (N2-H1), so one authorization never yields two successful
   *  settles, which the seller would answer with two responses. Sequential retries (x402 settleWithPendingRetry)
   *  still reconcile through `pending`. */
  private readonly inflight = new Map<string, Promise<SettleResponse>>();
  /** Broadcast but unconfirmed settlements: a retry re-waits on this hash and never broadcasts again (W2-R2). */
  private readonly pending = new Map<string, { hash: Hex; validBefore: bigint }>();

  async settle(p: PaymentPayload, r: PaymentRequirements, ctx?: FacilitatorContext): Promise<SettleResponse> {
    const bad = this.precheck(p, r);
    if (bad) return this.fail(r, bad.reason, bad.message, bad.payer);
    const e = eip3009Of(p)!;
    const key = `${getAddress(r.payTo)}:${getAddress(e.authorization.from)}:${e.authorization.nonce}`.toLowerCase();
    const running = this.inflight.get(key);
    if (running) return this.fail(r, ERR_IN_FLIGHT, `${key} is already being settled by another request: no second tx, no second success`, getAddress(e.authorization.from));
    const pr = this.settleOnce(key, e, p, r, ctx).finally(() => this.inflight.delete(key));
    this.inflight.set(key, pr);
    return pr;
  }

  private fail(r: PaymentRequirements, errorReason: string, errorMessage: string, payer?: string, transaction = ""): SettleResponse {
    this.log(`[settle] refused ${errorReason}: ${errorMessage}`);
    return { success: false, errorReason, errorMessage, payer, transaction, network: r.network };
  }

  private async settleOnce(key: string, e: Eip3009, p: PaymentPayload, r: PaymentRequirements, ctx?: FacilitatorContext): Promise<SettleResponse> {
    const now = BigInt(Math.floor(Date.now() / 1000));
    for (const [k, v] of this.pending) if (v.validBefore + 600n < now) this.pending.delete(k);
    const payer = getAddress(e.authorization.from);
    const vault = getAddress(r.payTo);
    const args = settleArgsOf(e);
    const known = this.pending.get(key);
    if (known) {
      this.log(`[settle] ${key} was broadcast as ${known.hash}: reconciling, no new tx`);
      return this.confirm(key, r, args, vault, payer, known.hash);
    }
    const v = await this.stock.verify(p, r, ctx);
    if (!v.isValid) return this.fail(r, v.invalidReason ?? "invalid", v.invalidMessage ?? "stock verify failed", payer);
    // Belt and braces next to the stock simulation: a used authorization never gets a tx.
    if (await this.settler.saleOf(vault, args[0], args[4])) return this.fail(r, ERR_ALREADY_SETTLED, "this authorization already produced a vault Sale", payer);

    let hash: Hex;
    try {
      hash = await this.settler.send(vault, args);
    } catch (err) {
      return this.fail(r, ERR_SETTLE_REVERT, (err as Error).message, payer);
    }
    this.pending.set(key, { hash, validBefore: args[3] });
    return this.confirm(key, r, args, vault, payer, hash);
  }

  /** Waits for `hash`; never throws once a tx exists. Timeout: the vault's saleOf decides, else settlement_pending. */
  private async confirm(key: string, r: PaymentRequirements, args: SettleArgs, vault: Address, payer: Address, hash: Hex): Promise<SettleResponse> {
    const [from, value, , , nonce] = args;
    let rc: Awaited<ReturnType<VaultSettler["wait"]>>;
    try {
      rc = await this.settler.wait(hash);
    } catch (err) {
      let sale: { epoch: bigint; index: bigint } | null = null;
      try {
        sale = await this.settler.saleOf(vault, from, nonce);
      } catch {
        /* still unknown */
      }
      if (sale) {
        this.pending.delete(key);
        this.log(`[settle] ${vault} epoch ${sale.epoch} sale ${sale.index} from ${from} nonce ${nonce} tx ${hash} (receipt wait failed; Sale read from the vault)`);
        return { success: true, transaction: hash, network: r.network, payer, extra: { epoch: sale.epoch.toString(), saleIndex: sale.index.toString() } };
      }
      return this.fail(r, ERR_PENDING, `tx ${hash} broadcast, not confirmed yet: ${(err as Error).message}`, payer, hash);
    }
    this.pending.delete(key);
    if (rc.status !== "success") return this.fail(r, ERR_TX_FAILED, `settleX402 reverted`, payer, hash);
    if (!hasTransfer(rc.logs, getAddress(r.asset), from, vault, value)) return this.fail(r, ERR_NO_TRANSFER, "no USDC Transfer(from, vault, value)", payer, hash);
    const sale = saleOf(rc.logs, vault, from, nonce, value);
    if (!sale) return this.fail(r, ERR_NO_SALE, "no vault Sale(from, nonce, value)", payer, hash);
    this.log(`[settle] ${vault} epoch ${sale.epoch} sale ${sale.index} from ${from} nonce ${nonce} tx ${hash}`);
    return { success: true, transaction: hash, network: r.network, payer, extra: { epoch: sale.epoch.toString(), saleIndex: sale.index.toString() } };
  }
}

export function hasTransfer(logs: readonly Pick<Log, "address" | "data" | "topics">[], asset: Address, from: Address, to: Address, value: bigint): boolean {
  return logs.some((l) => {
    if (getAddress(l.address) !== asset) return false;
    try {
      const ev = decodeEventLog({ abi: transferAbi, data: l.data, topics: l.topics as never });
      return ev.eventName === "Transfer" && getAddress(ev.args.from) === from && getAddress(ev.args.to) === to && ev.args.value === value;
    } catch {
      return false;
    }
  });
}

export function saleOf(logs: readonly Pick<Log, "address" | "data" | "topics">[], vault: Address, from: Address, nonce: Hex, value: bigint): { epoch: bigint; index: bigint } | undefined {
  for (const l of logs) {
    if (getAddress(l.address) !== vault) continue;
    try {
      const ev = decodeEventLog({ abi: settleAbi, data: l.data, topics: l.topics as never });
      if (ev.eventName === "Sale" && getAddress(ev.args.from) === from && ev.args.nonce.toLowerCase() === nonce.toLowerCase() && ev.args.value === value)
        return { epoch: ev.args.epoch, index: ev.args.index };
    } catch {
      /* not a Sale */
    }
  }
  return undefined;
}
