// Review finding U-5 (docs/security/uniswap-review.md): after a fallback, a rerun of signOrders must not sign another
// order while a later, unused order for the same sale is still pending. Before the fix, skip:pending looked only at
// the first order in the file (already used), so every rerun signed one more live authorization for one refund.
// The chain is an in-memory mock of clients(); the buyer key is anvil's public test key #1.
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

process.env.UNISWAP_STATE_DIR = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "uni-pending-"));

const buyerAcct = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const used = new Set<string>();
const quoted: bigint[] = [];
let ts = 1_796_000_000n;
const VAULT = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179" as Address;
const CONVERTER = "0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3" as Address;
const SALE_NONCE = ("0x" + "ab".repeat(32)) as Hex;

vi.mock("@bellwether/ops/lib/chain.js", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  const { orderNonce } = await import("../src/order.js");
  const pub = {
    getChainId: async () => 421614,
    getBlock: async () => ({ timestamp: ts }),
    getLogs: async (a: { event: { name: string } }) => (a.event.name === "Refund" ? [{ args: { index: 0n, pushed: true } }] : []),
    simulateContract: async (a: { args: [{ exactAmount: bigint }] }) => {
      quoted.push(a.args[0].exactAmount);
      return { result: [a.args[0].exactAmount * 625_000_000n, 0n] };
    },
    readContract: async (a: { functionName: string; args?: unknown[] }) => {
      switch (a.functionName) {
        case "latestRoundData":
          return [1n, 160_000_000_000n, 0n, ts, 1n];
        case "salesPage":
          return a.args![1] === 0n ? [{ buyer: buyerAcct.address, amount: 20_000n, nonce: SALE_NONCE }] : [];
        case "refundOf":
          return [1n, 0n, 16_000n];
        case "converted":
          return false; // every order so far fell back
        case "balanceOf":
          return 1_000_000n;
        case "authorizationState":
          return used.has(String(a.args![1]));
        case "orderNonce":
          return orderNonce(a.args![0] as never, CONVERTER, 421614);
        default:
          throw new Error("unexpected " + a.functionName);
      }
    },
  };
  return { ...real, clients: () => ({ pub }) };
});

describe("signOrders after a fallback", () => {
  it("reads skip:pending while any later order for the sale is unused, and counts it once in the batch margin", async () => {
    const { signOrders, readOrders } = await import("../src/signer.js");
    const { ordersPath } = await import("../src/config.js");
    const net = { name: "fork", isFork: true, chainId: 421614, rpcUrl: "http://x" } as never;
    const opts = {
      net,
      vault: { name: "A", address: VAULT },
      epoch: 1,
      converter: CONVERTER,
      wallets: [{ label: "hd:3000", account: buyerAcct, asset: "eth" as const }],
      prefs: { default: "usdc" as const, hd: [], named: [] },
      slippageBps: 100n,
      maxWorseBps: 500n,
      ttlSeconds: 3600,
      ensReader: null,
    };
    const file = ordersPath(net, "A", 1);

    expect((await signOrders(opts))[0].decision).toBe("sign");
    used.add(readOrders(file)[0].orderNonce); // order 1 relayed and fell back: authorization used, sale not converted

    ts += 60n;
    expect((await signOrders(opts))[0].decision).toBe("sign"); // order 1 is spent: sign order 2
    const second = readOrders(file)[1];

    ts += 60n;
    quoted.length = 0;
    const r3 = await signOrders(opts);
    expect(r3[0].decision).toBe("skip:pending");
    expect(r3[0].orderNonce).toBe(second.orderNonce);
    expect(readOrders(file)).toHaveLength(2);
    expect(readOrders(file).filter((o) => !used.has(o.orderNonce))).toHaveLength(1);
    expect(quoted).toHaveLength(0); // nothing to quote; a pending sale is not counted twice

    // once order 2 is used too (it fell back as well), the next run signs order 3
    used.add(second.orderNonce);
    ts += 60n;
    quoted.length = 0;
    expect((await signOrders(opts))[0].decision).toBe("sign");
    expect(quoted[0]).toBe(16_000n); // margin starts at 0: no used order inflates cumIn
  });
});
