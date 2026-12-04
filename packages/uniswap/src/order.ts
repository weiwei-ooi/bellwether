// The conversion order, its EIP-3009 nonce and the EIP-712 message the buyer signs. Pure: no network, no keys.
// The nonce must equal BellwetherRefundConverter.orderNonce (keccak256(abi.encode(block.chainid, converter, order)));
// test/order.test.ts checks it against the vector asserted in packages/contracts/test/uniswap/RefundConverter.t.sol.
import { encodeAbiParameters, keccak256, hashTypedData, getAddress, type Address, type Hex, type LocalAccount } from "viem";

export type Order = {
  vault: Address;
  buyer: Address;
  saleNonce: Hex;
  assetOut: Address; // 0x0 = native ETH, or WETH9
  minOut: bigint;
  validAfter: bigint;
  validBefore: bigint;
};

export const ORDER_COMPONENTS = [
  { name: "vault", type: "address" },
  { name: "buyer", type: "address" },
  { name: "saleNonce", type: "bytes32" },
  { name: "assetOut", type: "address" },
  { name: "minOut", type: "uint256" },
  { name: "validAfter", type: "uint256" },
  { name: "validBefore", type: "uint256" },
] as const;

export const NATIVE: Address = "0x0000000000000000000000000000000000000000";

/** keccak256(abi.encode(chainId, converter, order)). */
export function orderNonce(o: Order, converter: Address, chainId: number | bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "tuple", components: ORDER_COMPONENTS }],
      [BigInt(chainId), converter, o],
    ),
  );
}

/** Circle USDC's EIP-712 domain (the one @x402/evm signs TransferWithAuthorization in). */
export function usdcDomain(chainId: number, usdc: Address) {
  return { name: "USD Coin", version: "2", chainId, verifyingContract: usdc } as const;
}

export const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** The typed data the buyer signs: ReceiveWithAuthorization(from = buyer, to = converter, value = refund, ...,
 *  nonce = orderNonce(order)). */
export function conversionTypedData(o: Order, refund: bigint, converter: Address, chainId: number, usdc: Address) {
  return {
    domain: usdcDomain(chainId, usdc),
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    primaryType: "ReceiveWithAuthorization" as const,
    message: {
      from: o.buyer,
      to: converter,
      value: refund,
      validAfter: o.validAfter,
      validBefore: o.validBefore,
      nonce: orderNonce(o, converter, chainId),
    },
  };
}

export function conversionDigest(o: Order, refund: bigint, converter: Address, chainId: number, usdc: Address): Hex {
  return hashTypedData(conversionTypedData(o, refund, converter, chainId, usdc));
}

export async function signConversion(
  account: Pick<LocalAccount, "address" | "signTypedData">,
  o: Order,
  refund: bigint,
  converter: Address,
  chainId: number,
  usdc: Address,
): Promise<Hex> {
  if (getAddress(account.address) !== getAddress(o.buyer)) throw new Error(`signer ${account.address} is not the order's buyer ${o.buyer}`);
  return account.signTypedData(conversionTypedData(o, refund, converter, chainId, usdc));
}

// ---------------------------------------------------------------- JSONL records (no secrets: an order and its signature)

export type SignedOrder = {
  order: Order;
  sig: Hex;
  refund: bigint;
  orderNonce: Hex;
  converter: Address;
  chainId: number;
  // context for the relayer and the dashboard; not signed
  epoch: number;
  saleIndex: number;
  label: string;
  quote: bigint;
  oracleOut: bigint;
  prefSource: string;
  signedAt: string;
};

const BIG = new Set(["minOut", "validAfter", "validBefore", "refund", "quote", "oracleOut"]);

export function serializeSigned(s: SignedOrder): string {
  return JSON.stringify(s, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

export function parseSigned(line: string): SignedOrder {
  return JSON.parse(line, (k, v) => (BIG.has(k) && typeof v === "string" ? BigInt(v) : v)) as SignedOrder;
}
