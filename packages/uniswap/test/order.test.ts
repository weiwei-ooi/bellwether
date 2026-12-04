// The TypeScript order hash and EIP-712 digest must equal the Solidity ones: these constants are asserted in
// packages/contracts/test/uniswap/RefundConverter.t.sol (test_orderNonce_and_digest_vector), against the contract's
// own orderNonce at a fixed address on chain 421614, and were cross-checked with `cast keccak`/`cast abi-encode`.
import { describe, expect, it } from "vitest";
import { encodeFunctionData, recoverTypedDataAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NATIVE, conversionDigest, conversionTypedData, orderNonce, parseSigned, serializeSigned, signConversion, type Order, type SignedOrder } from "../src/order.js";
import { converterAbi, POOL_ID, POOL_KEY } from "../src/config.js";
import { encodeAbiParameters, keccak256 } from "viem";

const CONVERTER: Address = "0x1234567890123456789012345678901234567890";
const USDC: Address = "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d";
const VECTOR: Order = {
  vault: "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179",
  buyer: "0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447",
  saleNonce: "0x067a9814c102a59bd95a0da4ab89201c77f09eccd6fab306bbec59f4567c597a",
  assetOut: NATIVE,
  minOut: 9_800_000_000_000n,
  validAfter: 0n,
  validBefore: 1_796_400_000n,
};
const V_ORDER_NONCE = "0x2a4e134f0a6f0d42b34e6ae576a31dc95e837f017b5836443c8b4f20c9b50276";
const V_DIGEST = "0xe749d172af208c6849ab5e2f08d451b33565e8331db000a09d413367986af5f5";

describe("order hash (matches Solidity)", () => {
  it("orderNonce = keccak256(abi.encode(chainid, converter, order)) equals the Solidity vector", () => {
    expect(orderNonce(VECTOR, CONVERTER, 421614)).toBe(V_ORDER_NONCE);
  });
  it("the ReceiveWithAuthorization digest in the USDC domain equals the Solidity vector", () => {
    expect(conversionDigest(VECTOR, 16_000n, CONVERTER, 421614, USDC)).toBe(V_DIGEST);
  });
  it("every field, the chain and the converter change the nonce", () => {
    const base = orderNonce(VECTOR, CONVERTER, 421614);
    const variants: Partial<Order>[] = [
      { vault: "0x505Dd72a254C5bD2d3375c558284b77B609b4734" },
      { buyer: "0x3880737fF6D434196FBa120ECdea7Dd306a5DEc5" },
      { saleNonce: `0x${"11".repeat(32)}` },
      { assetOut: "0x980B62Da83eFf3D4576C647993b0c1D7faf17c73" },
      { minOut: VECTOR.minOut - 1n },
      { validAfter: 1n },
      { validBefore: VECTOR.validBefore + 1n },
    ];
    for (const v of variants) expect(orderNonce({ ...VECTOR, ...v }, CONVERTER, 421614)).not.toBe(base);
    expect(orderNonce(VECTOR, CONVERTER, 1)).not.toBe(base);
    expect(orderNonce(VECTOR, "0x0000000000000000000000000000000000000001", 421614)).not.toBe(base);
  });
  it("the pool id is keccak256(abi.encode(PoolKey)) of the spec's pool", () => {
    const id = keccak256(
      encodeAbiParameters(
        [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
        [POOL_KEY.currency0, POOL_KEY.currency1, POOL_KEY.fee, POOL_KEY.tickSpacing, POOL_KEY.hooks],
      ),
    );
    expect(id).toBe(POOL_ID);
  });
});

describe("signing", () => {
  const acct = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil #1, public
  const order: Order = { ...VECTOR, buyer: acct.address };
  it("signs ReceiveWithAuthorization(from=buyer, to=converter, value=refund, nonce=orderNonce) recoverable to the buyer", async () => {
    const sig = await signConversion(acct, order, 16_000n, CONVERTER, 421614, USDC);
    const td = conversionTypedData(order, 16_000n, CONVERTER, 421614, USDC);
    expect(td.message.nonce).toBe(orderNonce(order, CONVERTER, 421614));
    expect(td.message.to).toBe(CONVERTER);
    expect(td.domain).toEqual({ name: "USD Coin", version: "2", chainId: 421614, verifyingContract: USDC });
    expect(await recoverTypedDataAddress({ ...td, signature: sig })).toBe(acct.address);
  });
  it("refuses to sign for another buyer", async () => {
    await expect(signConversion(acct, VECTOR, 16_000n, CONVERTER, 421614, USDC)).rejects.toThrow(/not the order's buyer/);
  });
  it("encodes convertBatch with the contract's ABI (Order tuple in declaration order)", () => {
    const data = encodeFunctionData({ abi: converterAbi, functionName: "convertBatch", args: [[VECTOR], ["0x01"]] } as never);
    expect(data.slice(0, 10)).toBe(
      keccak256(new TextEncoder().encode("convertBatch((address,address,bytes32,address,uint256,uint256,uint256)[],bytes[])")).slice(0, 10),
    );
    const one = encodeFunctionData({ abi: converterAbi, functionName: "orderNonce", args: [VECTOR] } as never);
    // the static Order tuple is encoded inline: selector + 7 words
    expect((one.length - 10) / 64).toBe(7);
  });
});

describe("JSONL records", () => {
  it("round-trips bigints and holds no key material", () => {
    const rec: SignedOrder = {
      order: VECTOR,
      sig: "0xabcd",
      refund: 16_000n,
      orderNonce: V_ORDER_NONCE,
      converter: CONVERTER,
      chainId: 421614,
      epoch: 1,
      saleIndex: 0,
      label: "hd:3000",
      quote: 9_947_684_870_062n,
      oracleOut: 9_952_229_299_363n,
      prefSource: "config",
      signedAt: "2026-12-04T00:00:00.000Z",
    };
    const line = serializeSigned(rec);
    expect(line).not.toMatch(/PRIVATE|MNEMONIC|_PK/);
    expect(parseSigned(line)).toEqual(rec);
  });
});
