// The commerce-payments v1.1 PaymentInfo, its hashes, and its reconstruction from an x402 auth-capture payload.
// paymentHash = keccak256(abi.encode(chainId, escrow, keccak256(abi.encode(PAYMENT_INFO_TYPEHASH, info)))), which
// is AuthCaptureEscrow.getHash (checked against the deployed escrow on a fork). The payer-agnostic hash (payer = 0)
// is the ERC-3009 nonce the buyer signs, so it commits to every field except the payer.
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { encodeAbiParameters, getAddress, keccak256, toBytes, zeroAddress, type Address, type Hex } from "viem";

export type PaymentInfo = {
  operator: Address;
  payer: Address;
  receiver: Address;
  token: Address;
  maxAmount: bigint;
  preApprovalExpiry: number;
  authorizationExpiry: number;
  refundExpiry: number;
  minFeeBps: number;
  maxFeeBps: number;
  feeReceiver: Address;
  salt: bigint;
};

export const PAYMENT_INFO_TYPEHASH = keccak256(
  toBytes(
    "PaymentInfo(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)",
  ),
);

/** ABI component list of the PaymentInfo tuple (for viem contract calls). */
export const PAYMENT_INFO_COMPONENTS = [
  { name: "operator", type: "address" },
  { name: "payer", type: "address" },
  { name: "receiver", type: "address" },
  { name: "token", type: "address" },
  { name: "maxAmount", type: "uint120" },
  { name: "preApprovalExpiry", type: "uint48" },
  { name: "authorizationExpiry", type: "uint48" },
  { name: "refundExpiry", type: "uint48" },
  { name: "minFeeBps", type: "uint16" },
  { name: "maxFeeBps", type: "uint16" },
  { name: "feeReceiver", type: "address" },
  { name: "salt", type: "uint256" },
] as const;

export function paymentInfoStructHash(p: PaymentInfo): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "tuple", components: PAYMENT_INFO_COMPONENTS }],
      [PAYMENT_INFO_TYPEHASH, { ...p, preApprovalExpiry: p.preApprovalExpiry, authorizationExpiry: p.authorizationExpiry, refundExpiry: p.refundExpiry }],
    ),
  );
}

export function paymentHash(p: PaymentInfo, chainId: number, escrow: Address): Hex {
  return keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "bytes32" }], [BigInt(chainId), escrow, paymentInfoStructHash(p)]));
}

export const payerAgnosticHash = (p: PaymentInfo, chainId: number, escrow: Address): Hex => paymentHash({ ...p, payer: zeroAddress }, chainId, escrow);

/** JSON-safe form (bigints as decimal strings) and back. */
export type PaymentInfoJson = Omit<PaymentInfo, "maxAmount" | "salt"> & { maxAmount: string; salt: string };
export const toJson = (p: PaymentInfo): PaymentInfoJson => ({ ...p, maxAmount: p.maxAmount.toString(), salt: p.salt.toString() });
export const fromJson = (j: PaymentInfoJson): PaymentInfo => ({ ...j, maxAmount: BigInt(j.maxAmount), salt: BigInt(j.salt) });

const isAddr = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);
const isHash = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const isUint = (v: unknown) => (typeof v === "string" && /^[0-9]+$/.test(v)) || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0);

/**
 * Rebuilds the PaymentInfo of an x402 auth-capture payment (ERC-3009, escrow flow) from the payment header the
 * buyer sent: the accepted requirements fix operator, receiver, token, amount, deadlines and fees; the payload
 * fixes payer, preApprovalExpiry and salt. Returns undefined unless the buyer's signed nonce equals the
 * payer-agnostic hash of the rebuilt PaymentInfo (so the hash we bind the receipt to is the one the escrow uses).
 */
export function paymentInfoFromHeader(header: string | undefined, chainId: number, escrow: Address): { info: PaymentInfo; hash: Hex } | undefined {
  if (!header) return undefined;
  try {
    return paymentInfoFromPayload(decodePaymentSignatureHeader(header), chainId, escrow);
  } catch {
    return undefined;
  }
}

/** As paymentInfoFromHeader, from the decoded payment payload (what an x402ResourceServer settle hook receives). */
export function paymentInfoFromPayload(decoded: unknown, chainId: number, escrow: Address): { info: PaymentInfo; hash: Hex } | undefined {
  try {
    const p = decoded as { accepted?: { scheme?: string; payTo?: string; asset?: string; amount?: string; extra?: Record<string, unknown> }; payload?: Record<string, unknown> };
    const acc = p.accepted;
    const pl = p.payload as { authorization?: Record<string, unknown>; salt?: unknown } | undefined;
    const a = pl?.authorization;
    const x = acc?.extra;
    if (!acc || acc.scheme !== "auth-capture" || !a || !x) return undefined;
    if (!isAddr(a.from) || !isAddr(a.to) || !isHash(a.nonce) || !isUint(a.validBefore) || !isUint(a.value)) return undefined;
    if (!isAddr(x.captureAuthorizer) || !isAddr(acc.payTo) || !isAddr(acc.asset) || !isUint(acc.amount)) return undefined;
    if (!isUint(x.captureDeadline) || !isUint(x.refundDeadline) || !isUint(x.minFeeBps) || !isUint(x.maxFeeBps) || !isAddr(x.feeRecipient)) return undefined;
    if (!isHash(pl?.salt) && !isUint(pl?.salt)) return undefined;
    if (!isAddr(x.authCaptureEscrow) || getAddress(x.authCaptureEscrow) !== getAddress(escrow)) return undefined;
    const info: PaymentInfo = {
      operator: getAddress(x.captureAuthorizer),
      payer: getAddress(a.from),
      receiver: getAddress(acc.payTo),
      token: getAddress(acc.asset),
      maxAmount: BigInt(acc.amount as string),
      preApprovalExpiry: Number(a.validBefore),
      authorizationExpiry: Number(x.captureDeadline),
      refundExpiry: Number(x.refundDeadline),
      minFeeBps: Number(x.minFeeBps),
      maxFeeBps: Number(x.maxFeeBps),
      feeReceiver: getAddress(x.feeRecipient),
      salt: BigInt(pl!.salt as string),
    };
    if (BigInt(a.value as string) !== info.maxAmount) return undefined;
    if (payerAgnosticHash(info, chainId, escrow).toLowerCase() !== (a.nonce as string).toLowerCase()) return undefined;
    return { info, hash: paymentHash(info, chainId, escrow) };
  } catch {
    return undefined;
  }
}
