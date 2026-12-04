// ENS setup (docs/spec/ens-layer.md §1-§2): bellwether.eth + sage/atlas subnames on Sepolia ENSv2, one
// PermissionedResolver per seller, the BellwetherENSWriter, and every role grant. Idempotent and resumable:
// progress lives in packages/ens/state/<network>.json (tx hashes are saved before waiting).
//
//   tsx scripts/setup.ts --network fork      # anvil --fork-url <sepolia> --port 8571 --chain-id 11155111
//                                            (ENS_FORK_RPC_URL picks the port; ENS_STATE_FILE the state file)
//   tsx scripts/setup.ts --network sepolia   # the real run (conductor only)
//
// Options: --sage-x402 <url> --atlas-x402 <url> (ENSIP-26 agent-endpoint[x402], written with the seller key;
// env SAGE_X402_URL / ATLAS_X402_URL), --seller-eth <eth> --keeper-eth <eth> (gas top-ups from the deployer).
import { deploySubregistry, deployVerifiableProxy, createSubname, grantResolverRoles } from "@ensdomains/ensjs/wallet/v2";
import { commitName, registerName } from "@ensdomains/ensjs/wallet";
import { encodeResolverSetterScope, computeResolverResource, labelToCanonicalId } from "@ensdomains/ensjs/utils/v2";
import {
  encodeFunctionData,
  keccak256,
  parseEther,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Account,
  type Address,
  type Hex,
} from "viem";
import { account, ensureExtraKeys } from "../../ops/lib/keys.js";
import { vaultAbi } from "@bellwether/ops/lib/chain.js";
import { arbClient } from "../src/clients.js";
import { ARBISCAN_TX_PREFIX, ARB_SEPOLIA_CHAIN_ID, KLEROS_CASE_PREFIX, KLEROS_CASE_SUFFIX } from "../src/record.js";
import {
  ADDR,
  arbVaults,
  arg,
  assertAnvil,
  clients,
  dnsEncode,
  erc20Abi,
  erc7930,
  factoryEventAbi,
  fmtEth,
  fmtUsdc,
  loadState,
  networkFromArgs,
  PARENT_LABEL,
  PARENT_NAME,
  registrarAbi,
  registryAbi,
  RESOLVER_ALL_ROLES,
  resolverAbi,
  resolverInitAbi,
  saveState,
  SELLER_NAME_ROLES,
  SELLER_TEXT_KEYS,
  SELLERS,
  step,
  VAULT_CHAIN_ID,
  VAULT_COIN_TYPE,
  WRITER,
  type EnsNetwork,
  type EnsState,
} from "../src/setup-lib.js";

const DURATION = 365n * 24n * 3600n; // 1 year
const ROLE_SET_TEXT = 1n << 4n;
const ROLE_SET_ADDRESS = 1n << 0n;

const net: EnsNetwork = networkFromArgs();
const { pub, wallet } = clients(net);

const added = ensureExtraKeys();
if (added.length) console.log(`appended ${added.join(", ")} to the keys file`);
const deployer = account("DEPLOYER_PK");
const keeper = account("ENS_KEEPER_PK");
const sellerAcct: Record<string, Account> = {
  SELLER_A_PK: account("SELLER_A_PK"),
  SELLER_B_PK: account("SELLER_B_PK"),
};
const vaults = arbVaults();

if (net.isFork) await assertAnvil(net.rpcUrl);
const chainId = await pub.getChainId();
if (chainId !== 11155111) throw new Error(`expected Sepolia (11155111), got ${chainId}`);
const s: EnsState = loadState(net);
const dw = wallet(deployer);

console.log(`ENS setup on ${net.name} (${net.rpcUrl})`);
console.log(`  deployer ${deployer.address}  ${fmtEth(await pub.getBalance({ address: deployer.address }))}`);
console.log(`  keeper   ${keeper.address}`);
for (const sl of SELLERS) console.log(`  ${sl.name.padEnd(22)} owner ${sellerAcct[sl.sellerKey].address}  vault ${vaults[sl.vaultClass].address}`);

// ------------------------------------------------------------------ 1. gas top-ups (seller + keeper keys)
const sellerEth = parseEther(arg("seller-eth") ?? "0.001");
const keeperEth = parseEther(arg("keeper-eth") ?? "0.005");
for (const [label, who, amt] of [
  ["fund:keeper", keeper.address, keeperEth],
  ...SELLERS.map((sl) => [`fund:${sl.id}`, sellerAcct[sl.sellerKey].address, sellerEth] as const),
] as const) {
  const bal = await pub.getBalance({ address: who });
  if (bal >= amt / 2n) {
    if (!s.steps[label]?.done) s.steps[label] = { done: true, skipped: `balance ${bal}` };
    continue;
  }
  await step(net, s, label, deployer, () => dw.sendTransaction({ to: who, value: amt - bal }));
}

// ------------------------------------------------------------------ 2. MockUSDC for the registration fee
const available = await pub.readContract({ address: ADDR.ethRegistrar, abi: registrarAbi, functionName: "isAvailable", args: [PARENT_LABEL] });
// getRegisterPrice reverts once the name is taken, so only price it while it is still available
const price = available
  ? (([b, p]) => b + p)(
      await pub.readContract({
        address: ADDR.ethRegistrar,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [PARENT_LABEL, DURATION, ADDR.usdc],
      }),
    )
  : 0n;
console.log(`  ${PARENT_NAME}: available=${available}${available ? `, 1y price ${fmtUsdc(price)}` : ""}`);
if (!s.steps.register?.done) {
  if (!available) throw new Error(`${PARENT_NAME} is not available and this state file did not register it`);
  const bal = await pub.readContract({ address: ADDR.usdc, abi: erc20Abi, functionName: "balanceOf", args: [deployer.address] });
  if (bal < price) {
    await step(net, s, "usdc:mint", deployer, () =>
      dw.writeContract({ address: ADDR.usdc, abi: erc20Abi, functionName: "mint", args: [deployer.address, price - bal] }),
    );
  }
  const allowance = await pub.readContract({
    address: ADDR.usdc,
    abi: erc20Abi,
    functionName: "allowance",
    args: [deployer.address, ADDR.ethRegistrar],
  });
  if (allowance < price) {
    delete s.steps["usdc:approve"]; // re-approve if a previous approve was spent
    await step(net, s, "usdc:approve", deployer, () =>
      dw.writeContract({ address: ADDR.usdc, abi: erc20Abi, functionName: "approve", args: [ADDR.ethRegistrar, price] }),
    );
  }
}

// ------------------------------------------------------------------ 3. UserRegistry subregistry for *.bellwether.eth
await step(
  net,
  s,
  "subregistry",
  deployer,
  () =>
    deploySubregistry(dw, {
      factoryAddress: ADDR.verifiableFactory,
      implAddress: ADDR.userRegistryImpl,
      adminAddress: deployer.address,
    }),
  (r) => {
    const [ev] = parseEventLogs({ abi: factoryEventAbi, logs: r.logs, eventName: "ProxyDeployed" });
    s.subregistry = ev.args.proxyAddress;
    return { address: ev.args.proxyAddress };
  },
);
const subregistry = s.subregistry as Address;

// ------------------------------------------------------------------ 4. commit, wait 60 s, register bellwether.eth
if (!s.secret) {
  s.secret = keccak256(toHex(crypto.getRandomValues(new Uint8Array(32))));
  saveState(net, s);
}
const commitArgs = {
  label: PARENT_LABEL,
  owner: deployer.address,
  duration: Number(DURATION),
  secret: s.secret,
  subregistryAddress: subregistry,
  resolverAddress: zeroAddress,
} as const;
if (!s.steps.register?.done) {
  const onchain = await pub.readContract({
    address: ADDR.ethRegistrar,
    abi: registrarAbi,
    functionName: "makeCommitment",
    args: [PARENT_LABEL, deployer.address, s.secret, subregistry, zeroAddress, DURATION, `0x${"00".repeat(32)}`],
  });
  const commitTime = await pub.readContract({ address: ADDR.ethRegistrar, abi: registrarAbi, functionName: "commitmentAt", args: [onchain] });
  if (commitTime === 0n) delete s.steps.commit; // never landed (or expired and was cleared): commit again
  await step(net, s, "commit", deployer, () => commitName(dw, commitArgs), () => ({ commitment: onchain }));
  const minAge = await pub.readContract({ address: ADDR.ethRegistrar, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" });
  const at = await pub.readContract({ address: ADDR.ethRegistrar, abi: registrarAbi, functionName: "commitmentAt", args: [onchain] });
  const readyAt = at + minAge + 1n;
  for (;;) {
    const now = (await pub.getBlock()).timestamp;
    if (now >= readyAt) break;
    const wait = Number(readyAt - now);
    if (net.isFork) {
      await pub.request({ method: "evm_increaseTime" as never, params: [toHex(wait)] as never });
      await pub.request({ method: "evm_mine" as never, params: [] as never });
      console.log(`  fork: advanced time ${wait} s for the commitment`);
    } else {
      console.log(`  waiting ${wait} s for the commitment to mature`);
      await new Promise((r) => setTimeout(r, Math.min(wait, 15) * 1000));
    }
  }
  await step(net, s, "register", deployer, () =>
    registerName(dw, { ...commitArgs, paymentToken: ADDR.usdc }),
  );
}

// ------------------------------------------------------------------ 5. the writer (keeper-only, monotonic)
await step(
  net,
  s,
  "writer",
  deployer,
  () =>
    dw.deployContract({
      abi: WRITER.abi,
      bytecode: WRITER.bytecode,
      args: [deployer.address, keeper.address, KLEROS_CASE_PREFIX, KLEROS_CASE_SUFFIX, ARBISCAN_TX_PREFIX],
    }),
  (r) => {
    s.writer = r.contractAddress as Address;
    return { address: r.contractAddress };
  },
);
const writer = s.writer as Address;
const writerKeys = (await pub.readContract({ address: writer, abi: WRITER.abi, functionName: "bellwetherKeys" })) as string[];
const writerCoin = (await pub.readContract({ address: writer, abi: WRITER.abi, functionName: "COIN_TYPE" })) as bigint;
if (writerCoin !== VAULT_COIN_TYPE) throw new Error(`writer coin type ${writerCoin} != ${VAULT_COIN_TYPE}`);

// The payment-preference asset is what each vault actually settles in, read from the vault (review F9).
const arb = arbClient();
const arbChainId = await arb.getChainId();
if (arbChainId !== ARB_SEPOLIA_CHAIN_ID) throw new Error(`ARB_SEPOLIA_RPC_URL is chain ${arbChainId}, not ${ARB_SEPOLIA_CHAIN_ID}`);

// ------------------------------------------------------------------ 6. per seller: resolver, grants, subname, records
const parentExpiry = await pub.readContract({
  address: ADDR.ethRegistry,
  abi: registryAbi,
  functionName: "getExpiry",
  args: [labelToCanonicalId(PARENT_LABEL)],
});

for (const sl of SELLERS) {
  const seller = sellerAcct[sl.sellerKey];
  const vault = vaults[sl.vaultClass];
  const dns = dnsEncode(sl.name);
  console.log(`\n${sl.name}  (${dns})`);

  // 6a. one PermissionedResolver proxy per seller, Bellwether operator = admin of every role
  await step(
    net,
    s,
    `resolver:${sl.id}`,
    deployer,
    () =>
      deployVerifiableProxy(dw, {
        factoryAddress: ADDR.verifiableFactory,
        implAddress: ADDR.permissionedResolverImpl,
        callData: encodeFunctionData({
          abi: resolverInitAbi,
          functionName: "initialize",
          args: [[{ account: deployer.address, roleBitmap: RESOLVER_ALL_ROLES }], []],
        }),
      }),
    (r) => {
      const [ev] = parseEventLogs({ abi: factoryEventAbi, logs: r.logs, eventName: "ProxyDeployed" });
      s.resolvers[sl.id] = ev.args.proxyAddress;
      return { address: ev.args.proxyAddress };
    },
  );
  const resolver = s.resolvers[sl.id] as Address;

  // 6b. key-scoped grants via grantSetterRoles, batched through the resolver's multicall; skip what is held
  type Grant = { setter: Hex; resource: bigint; role: bigint; to: Address; what: string };
  const wanted: Grant[] = [
    ...writerKeys.map((key) => ({
      setter: encodeResolverSetterScope({ kind: "text", key }),
      resource: computeResolverResource({ kind: "text", key }),
      role: ROLE_SET_TEXT,
      to: writer,
      what: `writer text ${key}`,
    })),
    {
      setter: encodeResolverSetterScope({ kind: "address", coinType: VAULT_COIN_TYPE }),
      resource: computeResolverResource({ kind: "address", coinType: VAULT_COIN_TYPE }),
      role: ROLE_SET_ADDRESS,
      to: writer,
      what: `writer address ${VAULT_COIN_TYPE}`,
    },
    ...SELLER_TEXT_KEYS.map((key) => ({
      setter: encodeResolverSetterScope({ kind: "text", key }),
      resource: computeResolverResource({ kind: "text", key }),
      role: ROLE_SET_TEXT,
      to: seller.address,
      what: `seller text ${key}`,
    })),
  ];
  const missing: Grant[] = [];
  for (const g of wanted) {
    const has = await pub.readContract({ address: resolver, abi: resolverAbi, functionName: "hasRoles", args: [g.resource, g.role, g.to] });
    if (!has) missing.push(g);
  }
  if (missing.length) {
    delete s.steps[`grants:${sl.id}`];
    if (missing.length === 1) {
      // the ensjs action, for the single-grant case
      const g = missing[0];
      const setter = g.what.includes("address")
        ? ({ kind: "address", coinType: VAULT_COIN_TYPE } as const)
        : ({ kind: "text", key: g.what.split(" text ")[1] } as const);
      await step(net, s, `grants:${sl.id}`, deployer, () =>
        grantResolverRoles(dw, { resolverAddress: resolver, targetAccount: g.to, scope: "setter", setter }),
      );
    } else {
      const calls = missing.map((g) =>
        encodeFunctionData({ abi: resolverAbi, functionName: "grantSetterRoles", args: [g.setter, g.to] }),
      );
      await step(net, s, `grants:${sl.id}`, deployer, () =>
        dw.writeContract({ address: resolver, abi: resolverAbi, functionName: "multicall", args: [calls] }),
      );
    }
    for (const g of missing) {
      const has = await pub.readContract({ address: resolver, abi: resolverAbi, functionName: "hasRoles", args: [g.resource, g.role, g.to] });
      if (!has) throw new Error(`grant did not take: ${g.what}`);
    }
    console.log(`  granted ${missing.length}/${wanted.length} key-scoped roles`);
  } else {
    console.log(`  all ${wanted.length} key-scoped roles already held`);
  }

  // 6c. the subname: owner = seller, roles WITHOUT set-resolver / unregister, resolver = ours
  const current = await pub.readContract({ address: subregistry, abi: registryAbi, functionName: "getResolver", args: [sl.label] });
  if (current === zeroAddress) {
    delete s.steps[`subname:${sl.id}`];
    await step(net, s, `subname:${sl.id}`, deployer, () =>
      createSubname(dw, {
        registryAddress: subregistry,
        label: sl.label,
        owner: seller.address,
        subregistryAddress: zeroAddress,
        resolverAddress: resolver,
        roleBitmap: SELLER_NAME_ROLES,
        expires: parentExpiry,
      }),
    );
  } else if (current.toLowerCase() !== resolver.toLowerCase()) {
    throw new Error(`${sl.name} already points at resolver ${current}, not ${resolver}`);
  } else if (!s.steps[`subname:${sl.id}`]?.done) {
    s.steps[`subname:${sl.id}`] = { done: true, skipped: "already registered" };
  }
  // The seller must hold no roles on its name beyond SELLER_NAME_ROLES (review F1/F10: no set-subregistry, no renew).
  const nameResource = await pub.readContract({ address: subregistry, abi: registryAbi, functionName: "getResource", args: [labelToCanonicalId(sl.label)] });
  const sellerRoles = await pub.readContract({ address: subregistry, abi: registryAbi, functionName: "roles", args: [nameResource, seller.address] });
  if (sellerRoles & ~SELLER_NAME_ROLES)
    throw new Error(`${sl.name}: seller holds registry roles 0x${sellerRoles.toString(16)} beyond 0x${SELLER_NAME_ROLES.toString(16)}: revoke them first`);
  console.log(`  seller registry roles on ${sl.name}: 0x${sellerRoles.toString(16)}`);

  // 6d. payee (ENSIP-11 address record + eth.bellwether.vault), pinned through the writer by its owner so the
  //     keeper can never move it (review F3); ENSIP-31 payment-preference (the vault's asset on 421614) by the operator.
  await step(net, s, `vault:${sl.id}`, deployer, () =>
    dw.writeContract({ address: writer, abi: WRITER.abi, functionName: "setVault", args: [resolver, dns, vault.address] }),
  );
  const asset = (await arb.readContract({ address: vault.address, abi: vaultAbi, functionName: "usdc" } as never)) as Address;
  const pref = erc7930(VAULT_CHAIN_ID, asset);
  await step(net, s, `records:${sl.id}`, deployer, () =>
    dw.writeContract({ address: resolver, abi: resolverAbi, functionName: "setData", args: [dns, "payment-preference", pref] }),
  );

  // 6e. seller-written ENSIP-26 records (seller key, on its own resolver keys)
  const sw = wallet(seller);
  const endpoint =
    arg(`${sl.id}-x402`) ?? process.env[`${sl.id.toUpperCase()}_X402_URL`] ?? `http://127.0.0.1:4021/answer`;
  const context =
    `${vault.config.sellerName}: answers questions about Ethereum EIPs with verbatim excerpts, paid per call over x402 ` +
    `(0.02 USDC on Arbitrum Sepolia, eip155:${VAULT_CHAIN_ID}). Every sale is paid into a Bellwether vault. If a buyer ` +
    `complains or a random audit picks the batch, a random sample of its answers goes to a Kleros court, and every ` +
    `buyer in that batch is refunded the share ruled not as promised. The court-measured harm rate is in ` +
    `eth.bellwether.* on this name, written only by the Bellwether writer.`;
  await step(net, s, `seller-records:${sl.id}`, seller, () =>
    sw.writeContract({
      address: resolver,
      abi: resolverAbi,
      functionName: "multicall",
      args: [
        [
          encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, "agent-endpoint[x402]", endpoint] }),
          encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, "agent-context", context] }),
        ],
      ],
    }),
  );
}

// ------------------------------------------------------------------ summary
const total = s.gas.reduce((a, g) => a + BigInt(g.costWei), 0n);
const byFrom: Record<string, bigint> = {};
for (const g of s.gas) byFrom[g.from] = (byFrom[g.from] ?? 0n) + BigInt(g.gasUsed);
console.log(`\nstate: ${JSON.stringify({ subregistry, writer, resolvers: s.resolvers })}`);
console.log(`gas used by sender: ${JSON.stringify(Object.fromEntries(Object.entries(byFrom).map(([k, v]) => [k, v.toString()])))}`);
console.log(`total cost at the gas prices paid: ${fmtEth(total)}`);
saveState(net, s);
