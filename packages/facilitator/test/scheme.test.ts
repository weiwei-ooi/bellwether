import type { PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator } from "@x402/core/types";
import { readFileSync } from "node:fs";
import { encodeAbiParameters, encodeEventTopics, getAddress, pad, parseAbi, type Address, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { allowlistFromDeployments, type Allowlist } from "../src/allowlist.js";
import { BellwetherExactScheme, ERR_ALREADY_SETTLED, ERR_IN_FLIGHT, ERR_NO_SALE, ERR_NOT_EIP3009, ERR_PENDING, ERR_UNKNOWN_PAYTO, settleAbi, type SettleArgs, type VaultSettler } from "../src/scheme.js";

const USDC = getAddress("0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d");
const VAULT = getAddress("0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179");
const OTHER = getAddress("0x1111111111111111111111111111111111111111");
const BUYER = getAddress("0x2222222222222222222222222222222222222222");
const NONCE = ("0x" + "ab".repeat(32)) as Hex;
const SIG = ("0x" + "11".repeat(64) + "1b") as Hex;

const allow: Allowlist = {
  deployments: "arbitrumSepolia",
  chainId: 421614,
  vaults: new Map([[VAULT.toLowerCase(), { name: "A", address: VAULT, seller: OTHER, signer: OTHER, sellerName: "Sage Research API" }]]),
};

function req(payTo: Address): PaymentRequirements {
  return { scheme: "exact", network: "eip155:421614", asset: USDC, amount: "20000", payTo, maxTimeoutSeconds: 120, extra: { name: "USD Coin", version: "2" } };
}
function payload(to: Address, body?: unknown): PaymentPayload {
  return {
    x402Version: 2,
    resource: { url: "http://x/answer?q=erc20-decimals", description: "", mimeType: "application/json" },
    accepted: req(to),
    payload: (body ?? {
      signature: SIG,
      authorization: { from: BUYER, to, value: "20000", validAfter: "0", validBefore: "1900000000", nonce: NONCE },
    }) as Record<string, unknown>,
  } as PaymentPayload;
}

const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
function transferLog(from: Address, to: Address, value: bigint) {
  return { address: USDC, topics: encodeEventTopics({ abi: transferAbi, eventName: "Transfer", args: { from, to } }) as [Hex, ...Hex[]], data: encodeAbiParameters([{ type: "uint256" }], [value]) };
}
function saleLog(from: Address, nonce: Hex, value: bigint) {
  return {
    address: VAULT,
    topics: encodeEventTopics({ abi: settleAbi, eventName: "Sale", args: { epoch: 1n, index: 7n, from } }) as [Hex, ...Hex[]],
    data: encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [nonce, value]),
  };
}

function harness(logs = [transferLog(BUYER, VAULT, 20000n), saleLog(BUYER, NONCE, 20000n)]) {
  const stock: SchemeNetworkFacilitator = {
    scheme: "exact",
    caipFamily: "eip155:*",
    getExtra: () => undefined,
    getSigners: () => ["0x3333333333333333333333333333333333333333"],
    verify: vi.fn(async () => ({ isValid: true, payer: BUYER })),
    settle: vi.fn(async () => {
      throw new Error("stock settle (plain transferWithAuthorization) must never be called");
    }),
  };
  const sent: { vault: Address; args: SettleArgs }[] = [];
  const settler: VaultSettler = {
    send: vi.fn(async (vault: Address, args: SettleArgs) => {
      sent.push({ vault, args });
      return pad("0x01", { size: 32 }) as Hex;
    }),
    wait: vi.fn(async () => ({ status: "success" as const, logs })),
    saleOf: vi.fn(async () => null),
  };
  return { scheme: new BellwetherExactScheme(stock, settler, allow), stock, settler, sent };
}

describe("BellwetherExactScheme", () => {
  it("refuses settle to a payTo that is not an allowlisted vault, without any tx", async () => {
    const h = harness();
    const out = await h.scheme.settle(payload(OTHER), req(OTHER));
    expect(out.success).toBe(false);
    expect(out.errorReason).toBe(ERR_UNKNOWN_PAYTO);
    expect(h.settler.send).not.toHaveBeenCalled();
    expect(h.stock.settle).not.toHaveBeenCalled();
  });

  it("refuses verify to a non-allowlisted payTo", async () => {
    const h = harness();
    const out = await h.scheme.verify(payload(OTHER), req(OTHER));
    expect(out).toMatchObject({ isValid: false, invalidReason: ERR_UNKNOWN_PAYTO });
    expect(h.stock.verify).not.toHaveBeenCalled();
  });

  it("refuses a malformed payTo and a Permit2 payload", async () => {
    const h = harness();
    expect((await h.scheme.settle(payload(VAULT), { ...req(VAULT), payTo: "vault" })).errorReason).toBe(ERR_UNKNOWN_PAYTO);
    const permit2 = { signature: SIG, permit2Authorization: { from: BUYER } };
    expect((await h.scheme.settle(payload(VAULT, permit2), req(VAULT))).errorReason).toBe(ERR_NOT_EIP3009);
    expect(h.settler.send).not.toHaveBeenCalled();
  });

  it("maps the EIP-3009 authorization to settleX402(from, value, validAfter, validBefore, nonce, signature)", async () => {
    const h = harness();
    const out = await h.scheme.settle(payload(VAULT), req(VAULT));
    expect(out).toMatchObject({ success: true, network: "eip155:421614", payer: BUYER, extra: { epoch: "1", saleIndex: "7" } });
    expect(h.stock.verify).toHaveBeenCalledTimes(1); // re-verified before sending
    expect(h.sent).toEqual([{ vault: VAULT, args: [BUYER, 20000n, 0n, 1900000000n, NONCE, SIG] }]);
  });

  it("fails when the receipt has no matching vault Sale event", async () => {
    const h = harness([transferLog(BUYER, VAULT, 20000n)]);
    const out = await h.scheme.settle(payload(VAULT), req(VAULT));
    expect(out).toMatchObject({ success: false, errorReason: ERR_NO_SALE });
    expect(out.transaction).not.toBe("");
  });

  it("does not send when stock verify rejects", async () => {
    const h = harness();
    (h.stock.verify as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ isValid: false, invalidReason: "invalid_exact_evm_payload_signature" });
    const out = await h.scheme.settle(payload(VAULT), req(VAULT));
    expect(out.errorReason).toBe("invalid_exact_evm_payload_signature");
    expect(h.settler.send).not.toHaveBeenCalled();
  });

  it("settleAbi matches the pinned vault ABI (settleX402 + Sale)", () => {
    const pinned = JSON.parse(readFileSync(new URL("../../ops/abi/BellwetherVault.json", import.meta.url), "utf8")).abi as { name?: string; type: string; inputs: unknown[] }[];
    const strip = (xs: unknown[]) => (xs as { name: string; type: string; indexed?: boolean }[]).map((i) => ({ name: i.name, type: i.type, indexed: !!i.indexed }));
    for (const name of ["settleX402", "Sale"]) {
      const a = strip(pinned.find((e) => e.name === name)!.inputs);
      const b = strip([...settleAbi.find((e) => e.name === name)!.inputs]);
      expect(b).toEqual(a);
    }
  });

  it("allowlist = the vaults in packages/ops/deployments/arbitrumSepolia.json", () => {
    const a = allowlistFromDeployments("arbitrumSepolia");
    expect(a.chainId).toBe(421614);
    expect(a.vaults.get(VAULT.toLowerCase())?.name).toBe("A");
    expect(a.vaults.size).toBeGreaterThanOrEqual(3);
  });

  it("F1 + N2-H1: N concurrent settles of one authorization broadcast one tx; only the first caller gets success", async () => {
    const h = harness();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (h.settler.wait as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      await gate; // the tx is not mined while the other calls arrive
      return { status: "success" as const, logs: [transferLog(BUYER, VAULT, 20000n), saleLog(BUYER, NONCE, 20000n)] };
    });
    const outs = Array.from({ length: 6 }, () => h.scheme.settle(payload(VAULT), req(VAULT)));
    await new Promise((r) => setTimeout(r, 10));
    release();
    const res = await Promise.all(outs);
    expect(h.settler.send).toHaveBeenCalledTimes(1);
    expect(h.stock.verify).toHaveBeenCalledTimes(1);
    expect(res[0]).toMatchObject({ success: true, extra: { epoch: "1", saleIndex: "7" } });
    // N2-H1: a shared success let a seller answer two requests (two questions) for one authorization.
    for (const o of res.slice(1)) expect(o).toMatchObject({ success: false, errorReason: ERR_IN_FLIGHT, transaction: "" });
    // once the first settle is over, a sequential retry is refused by the saleOf pre-check, still with no tx
    (h.settler.saleOf as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ epoch: 1n, index: 7n });
    expect(await h.scheme.settle(payload(VAULT), req(VAULT))).toMatchObject({ success: false, errorReason: ERR_ALREADY_SETTLED });
    expect(h.settler.send).toHaveBeenCalledTimes(1);
  });

  it("F1: refuses with no tx when the authorization already produced a vault Sale", async () => {
    const h = harness();
    (h.settler.saleOf as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ epoch: 1n, index: 7n });
    const out = await h.scheme.settle(payload(VAULT), req(VAULT));
    expect(out).toMatchObject({ success: false, errorReason: ERR_ALREADY_SETTLED });
    expect(h.settler.send).not.toHaveBeenCalled();
  });

  it("W2-R2/F3: a receipt-wait failure after broadcast never throws; the retry reconciles the same hash, no second tx", async () => {
    const h = harness();
    (h.settler.wait as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("Timed out while waiting for transaction"));
    const first = await h.scheme.settle(payload(VAULT), req(VAULT));
    expect(first).toMatchObject({ success: false, errorReason: ERR_PENDING });
    expect(first.transaction).toBe(pad("0x01", { size: 32 }));
    // x402's settleWithPendingRetry re-sends the identical payload once
    const second = await h.scheme.settle(payload(VAULT), req(VAULT));
    expect(second).toMatchObject({ success: true, transaction: pad("0x01", { size: 32 }), extra: { epoch: "1", saleIndex: "7" } });
    expect(h.settler.send).toHaveBeenCalledTimes(1);
    expect(h.stock.verify).toHaveBeenCalledTimes(1);
  });

  it("W2-R2: a receipt-wait failure whose Sale is already on chain is a success (read from vault.saleOf)", async () => {
    const h = harness();
    (h.settler.wait as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("rpc down"));
    (h.settler.saleOf as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null).mockResolvedValueOnce({ epoch: 1n, index: 9n });
    const out = await h.scheme.settle(payload(VAULT), req(VAULT));
    expect(out).toMatchObject({ success: true, transaction: pad("0x01", { size: 32 }), extra: { epoch: "1", saleIndex: "9" } });
  });
});

describe("facilitator app", () => {
  it("F1: /settle over the global concurrency cap answers 503 without calling settle", async () => {
    const { createApp } = await import("../src/app.js");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const settle = vi.fn(async () => {
      await gate;
      return { success: true, transaction: "0x", network: "eip155:421614" };
    });
    const fac = { settle, verify: vi.fn(), getSupported: vi.fn() } as never;
    const server = createApp(fac, allow, () => {}, 2).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    const post = () => fetch(`http://127.0.0.1:${port}/settle`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paymentPayload: payload(VAULT), paymentRequirements: req(VAULT) }) });
    const a = post();
    const b = post();
    await new Promise((r) => setTimeout(r, 50));
    const c = await post();
    expect(c.status).toBe(503);
    release();
    expect((await a).status).toBe(200);
    expect((await b).status).toBe(200);
    expect(settle).toHaveBeenCalledTimes(2);
    server.close();
  });
});
