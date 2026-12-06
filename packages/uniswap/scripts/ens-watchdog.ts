// Register watchdog.bellwether.eth (Sepolia ENSv2) with an ENSIP-31 refund preference of native ETH on Arbitrum
// Sepolia, so the signer reads the watchdog's preference from its own name (spec §2.4 step 2, open question 2).
// Same patterns as packages/ens/scripts/setup.ts: one PermissionedResolver per name (deployer = admin of every
// role), the subname in bellwether.eth's UserRegistry with the owner holding no registry roles, resumable state.
//
//   tsx scripts/ens-watchdog.ts --network fork      # ENS_FORK_RPC_URL=http://127.0.0.1:86xx (anvil --fork-url <sepolia>)
//   BELLWETHER_LIVE=1 tsx scripts/ens-watchdog.ts --network sepolia     (run once, live: state/ens-watchdog-sepolia.json)
//
// Records on the name: ENSIP-11 address for eip155:421614 = the watchdog wallet (the signer's forward check), the
// ENSIP-31 payment-preference [ETH@421614 (0xEeee… sentinel), USDC@421614], and a description. The watchdog key also
// gets the setter role for its own payment-preference, so it can change it later without the operator.
// State: packages/uniswap/state/ens-watchdog-<network>.json (never packages/ens/state).
import { join } from "node:path";
import { createSubname, deployVerifiableProxy, grantResolverRoles } from "@ensdomains/ensjs/wallet/v2";
import { RESOLVER_ROLE_SET_DATA, computeResolverResource, labelToCanonicalId } from "@ensdomains/ensjs/utils/v2";
import { concat, encodeFunctionData, formatEther, getAddress, parseEventLogs, zeroAddress, type Address, type Hex } from "viem";
import { account } from "@bellwether/ops/lib/keys.js";
import { universalResolverReader } from "@bellwether/ens/src/resolve.js";
import { UNI_DIR, ADDR as ARB } from "../src/config.js";
import { NATIVE_SENTINEL } from "../src/prefs.js";
import { ensPreference } from "../src/signer.js";

const netName = process.argv.includes("--network") ? process.argv[process.argv.indexOf("--network") + 1] : "fork";
process.env.ENS_STATE_FILE ??= join(UNI_DIR, "state", `ens-watchdog-${netName}.json`);
const lib = await import("@bellwether/ens/src/setup-lib.js");
const { ADDR, PARENT_LABEL, RESOLVER_ALL_ROLES, VAULT_CHAIN_ID, VAULT_COIN_TYPE, assertAnvil, clients, dnsEncode, erc7930, factoryEventAbi, loadState, networkFromArgs, registryAbi, resolverAbi, resolverInitAbi, saveState, step } = lib;

const LABEL = "watchdog";
const NAME = `${LABEL}.${PARENT_LABEL}.eth`;
const net = networkFromArgs();
if (!net.isFork && process.env.BELLWETHER_LIVE !== "1") throw new Error("refusing to touch Sepolia without BELLWETHER_LIVE=1");
if (net.isFork) await assertAnvil(net.rpcUrl);
const { pub, wallet } = clients(net);
if ((await pub.getChainId()) !== 11155111) throw new Error("expected Sepolia (11155111)");
const deployer = account("DEPLOYER_PK");
const watchdog = account("WATCHDOG_PK").address;
const dw = wallet(deployer);
const s = loadState(net);
const dns = dnsEncode(NAME);

// bellwether.eth's subregistry, from the live ENS setup, checked on chain
const ethRegistryAbi = [
  { type: "function", name: "getSubregistry", stateMutability: "view", inputs: [{ type: "string" }], outputs: [{ type: "address" }] },
] as const;
const subregistry = (await pub.readContract({ address: ADDR.ethRegistry, abi: ethRegistryAbi, functionName: "getSubregistry", args: [PARENT_LABEL] })) as Address;
if (subregistry === zeroAddress) throw new Error(`${PARENT_LABEL}.eth has no subregistry on ${net.name}`);
const parentExpiry = await pub.readContract({ address: ADDR.ethRegistry, abi: registryAbi, functionName: "getExpiry", args: [labelToCanonicalId(PARENT_LABEL)] });
const bal0 = await pub.getBalance({ address: deployer.address });
console.log(`${NAME} on ${net.name} (${net.rpcUrl})`);
console.log(`  deployer ${deployer.address} ${formatEther(bal0)} ETH (Sepolia), watchdog ${watchdog}, subregistry ${subregistry}`);

// 1. a PermissionedResolver for the name, the deployer admin of every role
await step(
  net,
  s,
  "resolver:watchdog",
  deployer,
  () =>
    deployVerifiableProxy(dw, {
      factoryAddress: ADDR.verifiableFactory,
      implAddress: ADDR.permissionedResolverImpl,
      callData: encodeFunctionData({ abi: resolverInitAbi, functionName: "initialize", args: [[{ account: deployer.address, roleBitmap: RESOLVER_ALL_ROLES }], []] }),
    }),
  (r) => {
    const [ev] = parseEventLogs({ abi: factoryEventAbi, logs: r.logs, eventName: "ProxyDeployed" });
    s.resolvers = { ...s.resolvers, watchdog: ev.args.proxyAddress } as never;
    return { address: ev.args.proxyAddress };
  },
);
const resolver = (s.steps["resolver:watchdog"] as { address: Address }).address;

// 2. the watchdog may set its own payment-preference (one key-scoped role)
const scope = { kind: "data", key: "payment-preference" } as const;
const has = await pub.readContract({
  address: resolver,
  abi: resolverAbi,
  functionName: "hasRoles",
  args: [computeResolverResource(scope), RESOLVER_ROLE_SET_DATA, watchdog],
});
if (!has) {
  delete s.steps["grant:watchdog-pref"];
  await step(net, s, "grant:watchdog-pref", deployer, () =>
    grantResolverRoles(dw, { resolverAddress: resolver, targetAccount: watchdog, scope: "setter", setter: scope }),
  );
} else if (!s.steps["grant:watchdog-pref"]?.done) s.steps["grant:watchdog-pref"] = { done: true, skipped: "already held" };

// 3. the subname: owner = watchdog, no registry roles, resolver = ours
const current = await pub.readContract({ address: subregistry, abi: registryAbi, functionName: "getResolver", args: [LABEL] });
if (current === zeroAddress) {
  delete s.steps["subname:watchdog"];
  await step(net, s, "subname:watchdog", deployer, () =>
    createSubname(dw, {
      registryAddress: subregistry,
      label: LABEL,
      owner: watchdog,
      subregistryAddress: zeroAddress,
      resolverAddress: resolver,
      roleBitmap: 0n,
      expires: parentExpiry,
    }),
  );
} else if (getAddress(current) !== getAddress(resolver)) {
  throw new Error(`${NAME} already points at resolver ${current}, not ${resolver}`);
}

// 4. records in one multicall: ENSIP-11 address on 421614, ENSIP-31 preference [ETH, USDC], description
const pref: Hex = concat([erc7930(VAULT_CHAIN_ID, NATIVE_SENTINEL), erc7930(VAULT_CHAIN_ID, ARB.usdc)]);
await step(net, s, "records:watchdog", deployer, () =>
  dw.writeContract({
    address: resolver,
    abi: resolverAbi,
    functionName: "multicall",
    args: [
      [
        encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dns, VAULT_COIN_TYPE, watchdog] }),
        encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dns, "payment-preference", pref] }),
        encodeFunctionData({
          abi: resolverAbi,
          functionName: "setText",
          args: [
            dns,
            "description",
            "Bellwether watchdog: a buyer agent that audits the answers it buys and opens class actions. Refunds: native ETH on Arbitrum Sepolia, converted on Uniswap v4 after the refund is paid.",
          ],
        }),
      ],
    ],
  }),
);

// 5. read back through the Universal Resolver, exactly as the signer does
const reader = universalResolverReader(pub as never);
const got = await ensPreference(reader, NAME, watchdog);
console.log(`  read back via the Universal Resolver: payment-preference ${pref} -> ${got}`);
if (got !== "eth") throw new Error(`expected the preference to read as eth, got ${got}`);
const total = s.gas.reduce((a, g) => a + BigInt(g.gasUsed), 0n);
const cost = s.gas.reduce((a, g) => a + BigInt(g.costWei), 0n);
for (const g of s.gas) console.log(`  ${g.step.padEnd(22)} gas ${g.gasUsed.padStart(8)}`);
console.log(`  total gas ${total}, ${formatEther(cost)} ETH at the gas prices paid (Sepolia, deployer)`);
saveState(net, s);
