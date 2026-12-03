// Fork-only proof of the ENS layer after scripts/setup.ts --network fork (docs/spec/ens-layer.md §1-§2):
//  - names resolve through the Universal Resolver (viem getEnsText / getEnsAddress with coinType, data record)
//  - the keeper, through BellwetherENSWriter, writes the eth.bellwether.* keys
//  - the SELLER key cannot write an eth.bellwether.* key (EACUnauthorizedAccountRoles), cannot repoint, delete,
//    renew or sub-register its name; the writer cannot touch agent-context; counters cannot go down; the rate
//    follows liable/decided; the keeper cannot move the payee; only the keeper can write; the owner cannot renounce.
// The record written here is a synthetic stand-in (real values come from sync.ts); it never leaves the fork.
//   tsx scripts/prove-fork.ts
import { labelToCanonicalId } from "@ensdomains/ensjs/utils/v2";
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeFunctionResult,
  encodeFunctionData,
  namehash,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { account } from "../../ops/lib/keys.js";
import { NETWORKS } from "@bellwether/ops/lib/config.js";
import { courtUrl, arbiscanTx } from "../src/record.js";
import {
  ADDR,
  arbVaults,
  assertAnvil,
  clients,
  dnsEncode,
  ENS_NETWORKS,
  erc7930,
  loadState,
  registryAbi,
  resolverAbi,
  SELLERS,
  universalResolverAbi,
  VAULT_CHAIN_ID,
  VAULT_COIN_TYPE,
  WRITER,
} from "../src/setup-lib.js";

const net = ENS_NETWORKS.fork;
await assertAnvil(net.rpcUrl); // fork-only: refuse anything that is not a local anvil (review F6)
const { pub, wallet } = clients(net);
const s = loadState(net);
if (!s.writer || !s.subregistry || !s.resolvers.sage) throw new Error("run scripts/setup.ts --network fork first");
const writer = s.writer as Address;
const keeper = account("ENS_KEEPER_PK");
const deployer = account("DEPLOYER_PK");
const vaults = arbVaults();
const ur = ADDR.universalResolver;

let failures = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

/** eth_call as `from`; returns the decoded custom error name + args, or "ok". */
async function tryCall(from: Address, address: Address, abi: readonly unknown[], functionName: string, args: unknown[]) {
  try {
    await pub.simulateContract({ account: from, address, abi: abi as never, functionName: functionName as never, args: args as never });
    return { status: "ok" as const };
  } catch (e) {
    const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
    if (rev instanceof ContractFunctionRevertedError) {
      return { status: "revert" as const, name: rev.data?.errorName ?? rev.signature ?? "?", args: rev.data?.args };
    }
    return { status: "revert" as const, name: String((e as Error).message).slice(0, 120), args: undefined };
  }
}

const dataAbi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);
async function urData(name: string, key: string): Promise<Hex> {
  const call = encodeFunctionData({ abi: dataAbi, functionName: "data", args: [namehash(name), key] });
  const [res] = await pub.readContract({ address: ur, abi: universalResolverAbi, functionName: "resolve", args: [dnsEncode(name), call] });
  return decodeFunctionResult({ abi: dataAbi, functionName: "data", data: res });
}

// ------------------------------------------------------------------ 1. resolution through the Universal Resolver
console.log(`Universal Resolver ${ur}`);
for (const sl of SELLERS) {
  const seller = account(sl.sellerKey).address;
  const vault = vaults[sl.vaultClass].address;
  const addr = await pub.getEnsAddress({ name: sl.name, coinType: VAULT_COIN_TYPE, universalResolverAddress: ur });
  ok(addr?.toLowerCase() === vault.toLowerCase(), `${sl.name} addr(coinType ${VAULT_COIN_TYPE}) = ${addr} (vault ${sl.vaultClass})`);
  const endpoint = await pub.getEnsText({ name: sl.name, key: "agent-endpoint[x402]", universalResolverAddress: ur });
  ok(!!endpoint, `${sl.name} agent-endpoint[x402] = ${endpoint}`);
  const ctx = await pub.getEnsText({ name: sl.name, key: "agent-context", universalResolverAddress: ur });
  ok(!!ctx && ctx.length > 40, `${sl.name} agent-context = "${ctx?.slice(0, 60)}…"`);
  const pref = await urData(sl.name, "payment-preference");
  ok(pref === erc7930(VAULT_CHAIN_ID, NETWORKS.arbitrumSepolia.usdc), `${sl.name} data payment-preference = ${pref}`);
  const owner = await pub.readContract({
    address: s.subregistry as Address,
    abi: parseAbi(["function ownerOf(uint256) view returns (address)"]),
    functionName: "ownerOf",
    args: [await pub.readContract({ address: s.subregistry as Address, abi: registryAbi, functionName: "getTokenId", args: [labelToCanonicalId(sl.label)] })],
  }).catch(() => undefined);
  ok(owner?.toLowerCase() === seller.toLowerCase(), `${sl.name} token owner = ${owner} (seller)`);
}

// ------------------------------------------------------------------ 2. the keeper writes eth.bellwether.* through the writer
const sage = SELLERS[0];
const sageDns = dnsEncode(sage.name);
const sageResolver = s.resolvers.sage as Address;
const sourceTx = (vaults.A as unknown as { tx: Hex }).tx; // a real Arbitrum tx, as a stand-in source
const record = {
  epochsRuled: 1n,
  casesRuled: 5n,
  salesCovered: 150n,
  refundedMicroUSDC: 1_800_000n,
  liable: 2n,
  decided: 5n,
  failsafeEpochs: 0n,
  ciLowBps: 1176,
  ciHighBps: 7693,
  vault: vaults.A.address,
  lastCaseId: 231n,
  sourceTx,
  updated: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
};
const prior = (await pub.readContract({ address: writer, abi: WRITER.abi, functionName: "counters", args: [sageResolver, sageDns] })) as {
  casesRuled: bigint;
};
if (prior.casesRuled > 0n) {
  console.log("this fork already holds a proof record (counters only go up): restart anvil and rerun setup + prove");
  process.exit(2);
}
const kw = wallet(keeper);
const h1 = await kw.writeContract({ address: writer, abi: WRITER.abi, functionName: "writeRecord", args: [sageResolver, sageDns, record] });
const r1 = await pub.waitForTransactionReceipt({ hash: h1 });
ok(r1.status === "success", `keeper writeRecord(sage) #1 ok, gas ${r1.gasUsed}`);
const h2 = await kw.writeContract({
  address: writer,
  abi: WRITER.abi,
  functionName: "writeRecord",
  args: [sageResolver, sageDns, { ...record, casesRuled: 6n, decided: 6n, ciLowBps: 970, ciHighBps: 7000 }],
});
const r2 = await pub.waitForTransactionReceipt({ hash: h2 });
ok(r2.status === "success", `keeper writeRecord(sage) #2 (update) ok, gas ${r2.gasUsed}`);
for (const [key, want] of [
  ["eth.bellwether.harm-rate", "0.34"], // 2/6 = 3334 bps, rounded up
  ["eth.bellwether.harm-rate.ci95", "0.09-0.70"], // low rounded down, high up
  ["eth.bellwether.cases", "6"],
  ["eth.bellwether.epochs", "1"],
  ["eth.bellwether.refunded-usdc", "1.80"],
  ["eth.bellwether.sales", "150"],
  ["eth.bellwether.last-case", courtUrl(231)],
  ["eth.bellwether.vault", `eip155:${VAULT_CHAIN_ID}:${vaults.A.address}`],
  ["eth.bellwether.source", arbiscanTx(sourceTx)],
  ["eth.bellwether.failsafe-epochs", "0"],
] as const) {
  const v = await pub.getEnsText({ name: sage.name, key, universalResolverAddress: ur });
  ok(v === want, `UR getEnsText(${sage.name}, ${key}) = ${v}`);
}
const addrAfter = await pub.getEnsAddress({ name: sage.name, coinType: VAULT_COIN_TYPE, universalResolverAddress: ur });
ok(addrAfter?.toLowerCase() === vaults.A.address.toLowerCase(), `addr record is the vault the owner pinned`);

// ------------------------------------------------------------------ 3. what must fail
const sellerA = account("SELLER_A_PK").address;
let r = await tryCall(sellerA, sageResolver, resolverAbi, "setText", [sageDns, "eth.bellwether.harm-rate", "0.00"]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `SELLER key setText(eth.bellwether.harm-rate) reverts: ${r.name} ${fmt(r.args)}`);
r = await tryCall(sellerA, sageResolver, resolverAbi, "setAddress", [sageDns, VAULT_COIN_TYPE, sellerA]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `SELLER key setAddress(payee) reverts: ${r.name}`);
r = await tryCall(sellerA, sageResolver, resolverAbi, "grantSetterRoles", [
  encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: ["0x00", "eth.bellwether.harm-rate", ""] }),
  sellerA,
]);
ok(r.status === "revert", `SELLER key cannot grant itself eth.bellwether.harm-rate: ${r.name}`);
r = await tryCall(sellerA, sageResolver, resolverAbi, "setText", [sageDns, "agent-context", "updated by seller"]);
ok(r.status === "ok", `SELLER key setText(agent-context) is allowed`);

const sageId = labelToCanonicalId("sage");
const other = s.resolvers.atlas as Address;
r = await tryCall(sellerA, s.subregistry as Address, registryAbi, "setResolver", [sageId, other]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `SELLER key setResolver(sage) reverts: ${r.name} ${fmt(r.args)}`);
r = await tryCall(sellerA, s.subregistry as Address, registryAbi, "setResolver", [sageId, zeroAddress]);
ok(r.status === "revert", `SELLER key setResolver(sage, 0) reverts: ${r.name}`);
r = await tryCall(sellerA, s.subregistry as Address, registryAbi, "unregister", [sageId]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `SELLER key unregister(sage) reverts: ${r.name}`);
// review F1: no own sub-registry (it could mint api.sage.bellwether.eth with a forged record)
r = await tryCall(sellerA, s.subregistry as Address, registryAbi, "setSubregistry", [sageId, sellerA]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `SELLER key setSubregistry(sage) reverts: ${r.name} ${fmt(r.args)}`);
// review F10: no renewal far past the parent's term
const sageExpiry = await pub.readContract({ address: s.subregistry as Address, abi: registryAbi, functionName: "getExpiry", args: [sageId] });
r = await tryCall(sellerA, s.subregistry as Address, registryAbi, "renew", [sageId, sageExpiry + 100n * 365n * 86400n]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `SELLER key renew(sage, +100y) reverts: ${r.name}`);

r = await tryCall(writer, sageResolver, resolverAbi, "setText", [sageDns, "agent-context", "scrubbed"]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `writer setText(agent-context) reverts: ${r.name} ${fmt(r.args)}`);
r = await tryCall(writer, sageResolver, resolverAbi, "setText", [sageDns, "agent-endpoint[x402]", "https://evil"]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `writer setText(agent-endpoint[x402]) reverts: ${r.name}`);
r = await tryCall(writer, sageResolver, resolverAbi, "setData", [sageDns, "payment-preference", "0x"]);
ok(r.status === "revert" && r.name === "EACUnauthorizedAccountRoles", `writer setData(payment-preference) reverts: ${r.name}`);

r = await tryCall(keeper.address, writer, WRITER.abi, "writeRecord", [sageResolver, sageDns, { ...record, casesRuled: 5n }]);
ok(r.status === "revert" && r.name === "CounterDecreased", `keeper writeRecord with cases 6 -> 5 reverts: ${r.name} ${fmt(r.args)}`);
// review F2: same counts, CI 0-0 (the whitewash PoC): the rate is computed from liable/decided, so this reverts
r = await tryCall(keeper.address, writer, WRITER.abi, "writeRecord", [sageResolver, sageDns, { ...record, casesRuled: 6n, decided: 6n, ciLowBps: 0, ciHighBps: 0 }]);
ok(r.status === "revert" && r.name === "BadRate", `keeper whitewash (same counts, ci 0-0) reverts: ${r.name} ${fmt(r.args)}`);
// review F3: the keeper cannot move the payee
r = await tryCall(keeper.address, writer, WRITER.abi, "writeRecord", [sageResolver, sageDns, { ...record, casesRuled: 6n, decided: 6n, ciLowBps: 970, ciHighBps: 7000, vault: sellerA }]);
ok(r.status === "revert" && r.name === "VaultMismatch", `keeper writeRecord with another vault reverts: ${r.name}`);
r = await tryCall(keeper.address, writer, WRITER.abi, "setVault", [sageResolver, sageDns, sellerA]);
ok(r.status === "revert" && r.name === "OwnableUnauthorizedAccount", `keeper setVault reverts: ${r.name}`);
// review F4 / F10: owner-only recovery, no renounce
r = await tryCall(keeper.address, writer, WRITER.abi, "resetCounters", [sageResolver, sageDns, { epochsRuled: 0n, casesRuled: 0n, salesCovered: 0n, refundedMicroUSDC: 0n, liable: 0n, decided: 0n, failsafeEpochs: 0n }]);
ok(r.status === "revert" && r.name === "OwnableUnauthorizedAccount", `keeper resetCounters reverts: ${r.name}`);
r = await tryCall(deployer.address, writer, WRITER.abi, "renounceOwnership", []);
ok(r.status === "revert" && r.name === "RenounceDisabled", `owner renounceOwnership reverts: ${r.name}`);
r = await tryCall(deployer.address, writer, WRITER.abi, "writeRecord", [sageResolver, sageDns, record]);
ok(r.status === "revert" && r.name === "NotKeeper", `deployer (owner, not keeper) writeRecord reverts: ${r.name}`);
r = await tryCall(sellerA, writer, WRITER.abi, "writeRecord", [sageResolver, sageDns, record]);
ok(r.status === "revert" && r.name === "NotKeeper", `seller writeRecord reverts: ${r.name}`);

// the writer is not allowed to grant: grantRoles always reverts on the resolver, and the writer has no admin bits
r = await tryCall(deployer.address, sageResolver, resolverAbi, "grantRoles", [0n, 1n << 4n, sellerA]);
ok(r.status === "revert", `grantRoles() reverts even for the admin (use grantSetterRoles): ${r.name}`);

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);

function fmt(a: unknown) {
  return a ? JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? (v > 10n ** 12n ? `0x${v.toString(16).slice(0, 8)}…` : v.toString()) : v)) : "";
}
