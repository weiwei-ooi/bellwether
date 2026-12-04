// Read-only proof of the ENS access control on real Sepolia (judge punch list item 20).
//
// Nothing here signs or sends a transaction, and no key file is read. Every "write" is an eth_call
// (viem simulateContract) with a `from` address taken from public data:
//   - the seller: the `seller` of vault A/B in packages/ops/deployments/arbitrumSepolia.json (it owns the ENS name)
//   - the keeper: BellwetherENSWriter.keeper(), read from the chain
//   - the writer and the resolvers: packages/ens/state/sepolia.json (written by scripts/setup.ts)
// A simulated call runs the deployed bytecode against current Sepolia state, so a revert here is the revert a
// real transaction from that address would hit.
//
//   pnpm --filter @bellwether/ens prove:acl            # sage (default)
//   pnpm --filter @bellwether/ens prove:acl --seller atlas
//
// Env: SEPOLIA_RPC_URL (default https://ethereum-sepolia-rpc.publicnode.com). Behind a proxy: NODE_USE_ENV_PROXY=1.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computeResolverResource, labelToCanonicalId } from "@ensdomains/ensjs/utils/v2";
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, keccak256, parseAbi, type Address } from "viem";
import {
  arbVaults,
  arg,
  dnsEncode,
  registryAbi,
  ENS_DIR,
  ENS_NETWORKS,
  clients,
  resolverAbi,
  SELLER_TEXT_KEYS,
  SELLERS,
  VAULT_COIN_TYPE,
  WRITER,
} from "../src/setup-lib.js";

const ROLE_SET_ADDRESS = 1n << 0n; // ensjs 5.4.0 utils/v2/roles, same constants as scripts/setup.ts
const ROLE_SET_TEXT = 1n << 4n;
const SEPOLIA_ADDR = (a: string) => `https://sepolia.etherscan.io/address/${a}`;

const net = ENS_NETWORKS.sepolia;
const { pub } = clients(net);
const chainId = await pub.getChainId();
if (chainId !== 11155111) throw new Error(`expected Sepolia (11155111), RPC reports chain ${chainId}`);

const state = JSON.parse(readFileSync(join(ENS_DIR, "state", "sepolia.json"), "utf8")) as {
  writer: Address;
  subregistry: Address;
  resolvers: Record<string, Address>;
};
const which = arg("seller") ?? "sage";
const spec = SELLERS.find((x) => x.id === which);
if (!spec) throw new Error(`--seller must be one of ${SELLERS.map((x) => x.id).join(", ")}`);
const resolver = state.resolvers[spec.id];
const writer = state.writer;
const vault = arbVaults()[spec.vaultClass];
const seller = vault.seller;
const dns = dnsEncode(spec.name);

const keeper = (await pub.readContract({ address: writer, abi: WRITER.abi, functionName: "keeper" })) as Address;
const owner = (await pub.readContract({ address: writer, abi: WRITER.abi, functionName: "owner" })) as Address;
const block = await pub.getBlockNumber();

type Row = { n: string; check: string; expected: string; actual: string; pass: boolean };
const rows: Row[] = [];
const add = (n: string, check: string, expected: string, actual: string, pass: boolean) => rows.push({ n, check, expected, actual, pass });

/** eth_call as `from` at `block`; returns "ok" or the decoded custom error name and args. */
async function simulate(from: Address, address: Address, abi: readonly unknown[], functionName: string, args: unknown[]) {
  try {
    await pub.simulateContract({
      account: from,
      address,
      abi: abi as never,
      functionName: functionName as never,
      args: args as never,
      blockNumber: block,
    });
    return { ok: true as const, name: "ok", args: undefined as readonly unknown[] | undefined };
  } catch (e) {
    const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
    if (rev instanceof ContractFunctionRevertedError) {
      return { ok: false as const, name: rev.data?.errorName ?? rev.signature ?? "revert (undecoded)", args: rev.data?.args };
    }
    return { ok: false as const, name: `call error: ${String((e as Error).message).split("\n")[0].slice(0, 100)}`, args: undefined };
  }
}
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const fmtArgs = (a: readonly unknown[] | undefined) =>
  a
    ? `(${a
        .map((v) =>
          typeof v === "bigint"
            ? v > 10n ** 12n
              ? `0x${v.toString(16).slice(0, 6)}…`
              : v.toString()
            : typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)
              ? short(v)
              : String(v),
        )
        .join(", ")})`
    : "";
const sameAddr = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

const KEY = "eth.bellwether.harm-rate";
const textResource = (key: string) => computeResolverResource({ kind: "text", key });

// ------------------------------------------------------------------ 0. the seller address is the name's owner
{
  const tokenId = await pub.readContract({ address: state.subregistry, abi: registryAbi, functionName: "getTokenId", args: [labelToCanonicalId(spec.label)], blockNumber: block });
  const nameOwner = await pub.readContract({
    address: state.subregistry,
    abi: parseAbi(["function ownerOf(uint256) view returns (address)"]),
    functionName: "ownerOf",
    args: [tokenId],
    blockNumber: block,
  });
  add("0", `${spec.name} owner (registry ownerOf) = vault ${spec.vaultClass} seller`, short(seller), short(nameOwner), sameAddr(nameOwner, seller));
  const nameResolver = await pub.readContract({ address: state.subregistry, abi: registryAbi, functionName: "getResolver", args: [spec.label], blockNumber: block });
  add("0r", `${spec.name} resolver = state/sepolia.json`, short(resolver), short(nameResolver), sameAddr(nameResolver, resolver));
}

// ------------------------------------------------------------------ 1. seller -> setText(eth.bellwether.*)
{
  const r = await simulate(seller, resolver, resolverAbi, "setText", [dns, KEY, "0.00"]);
  const pass = !r.ok && r.name === "EACUnauthorizedAccountRoles" && sameAddr(r.args?.[2], seller) && r.args?.[1] === ROLE_SET_TEXT;
  add("1", `seller setText(${KEY}, "0.00")`, "EACUnauthorizedAccountRoles", `${r.name}${fmtArgs(r.args)}`, pass);
  // control: the same seller may write its own ENSIP-26 key, so the refusal above is key-scoped
  const c = await simulate(seller, resolver, resolverAbi, "setText", [dns, "description", "simulated, not sent"]);
  add("1c", "seller setText(description) [control]", "ok", c.name, c.ok);
}

// ------------------------------------------------------------------ 2. keeper EOA -> setText(eth.bellwether.*) directly
{
  const r = await simulate(keeper, resolver, resolverAbi, "setText", [dns, KEY, "0.00"]);
  const pass = !r.ok && r.name === "EACUnauthorizedAccountRoles" && sameAddr(r.args?.[2], keeper);
  add("2", `keeper EOA setText(${KEY}) directly`, "EACUnauthorizedAccountRoles", `${r.name}${fmtArgs(r.args)}`, pass);
}

// ------------------------------------------------------------------ 3. keeper -> writeRecord with lower counters
type Counters = {
  epochsRuled: bigint;
  casesRuled: bigint;
  salesCovered: bigint;
  refundedMicroUSDC: bigint;
  liable: bigint;
  decided: bigint;
  failsafeEpochs: bigint;
};
const cur = (await pub.readContract({ address: writer, abi: WRITER.abi, functionName: "counters", args: [resolver, dns], blockNumber: block })) as Counters;
const pinned = (await pub.readContract({
  address: writer,
  abi: WRITER.abi,
  functionName: "vaultOf",
  args: [keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [resolver, dns]))], // the writer's _slot()
  blockNumber: block,
})) as Address;
/** A record that passes every check before the counter checks (pinned vault, consistent counts, rate inside a
 *  0-100% interval, non-zero source), so the only thing that can fail is the monotonic-counter rule. */
function recordFrom(c: Counters) {
  return {
    epochsRuled: c.epochsRuled,
    casesRuled: c.casesRuled,
    salesCovered: c.salesCovered,
    refundedMicroUSDC: c.refundedMicroUSDC,
    liable: c.liable,
    decided: c.decided,
    failsafeEpochs: c.failsafeEpochs,
    ciLowBps: 0,
    ciHighBps: 10_000,
    vault: pinned,
    lastCaseId: 0n,
    sourceTx: `0x${"11".repeat(32)}` as const,
    updated: "simulated-not-sent",
  };
}
add("3p", `writer.vaultOf(resolver, name) = vault ${spec.vaultClass} (ops deployments)`, short(vault.address), short(pinned), sameAddr(pinned, vault.address));
add(
  "3i",
  "writer.counters(resolver, name) on chain",
  "cases > 0",
  `epochs ${cur.epochsRuled}, cases ${cur.casesRuled}, sales ${cur.salesCovered}, liable/decided ${cur.liable}/${cur.decided}`,
  cur.casesRuled > 0n,
);
{
  // control: the same counters (equal is allowed) from the keeper succeed, so the revert below is the counter rule
  const c = await simulate(keeper, writer, WRITER.abi, "writeRecord", [resolver, dns, recordFrom(cur)]);
  add("3c", "keeper writeRecord(current counters) [control]", "ok", c.name + fmtArgs(c.args), c.ok);
}
if (cur.casesRuled > 0n) {
  // one fewer ruled case: cases and decided both drop by 1 (decided = cases + failsafe stays consistent), liable
  // is capped at the new decided; epochs are unchanged, so the first counter check that fails is the cases key
  const lower: Counters = {
    ...cur,
    casesRuled: cur.casesRuled - 1n,
    decided: cur.decided - 1n,
    liable: cur.liable > cur.decided - 1n ? cur.decided - 1n : cur.liable,
  };
  const r = await simulate(keeper, writer, WRITER.abi, "writeRecord", [resolver, dns, recordFrom(lower)]);
  const pass = !r.ok && r.name === "CounterDecreased" && r.args?.[0] === "eth.bellwether.cases";
  add("3", `keeper writeRecord(cases ${cur.casesRuled} -> ${lower.casesRuled})`, "CounterDecreased(cases)", `${r.name}${fmtArgs(r.args)}`, pass);
}
{
  // only the keeper can call writeRecord at all
  const r = await simulate(seller, writer, WRITER.abi, "writeRecord", [resolver, dns, recordFrom(cur)]);
  add("3s", "seller writeRecord(current counters)", "NotKeeper", `${r.name}${fmtArgs(r.args)}`, !r.ok && r.name === "NotKeeper");
}

// ------------------------------------------------------------------ 4. hasRoles: who may write which key
const writerKeys = (await pub.readContract({ address: writer, abi: WRITER.abi, functionName: "bellwetherKeys" })) as string[];
const has = (resource: bigint, role: bigint, who: Address) =>
  pub.readContract({ address: resolver, abi: resolverAbi, functionName: "hasRoles", args: [resource, role, who], blockNumber: block });

const wOk: string[] = [];
const wMissing: string[] = [];
const sLeak: string[] = [];
const kLeak: string[] = [];
for (const key of writerKeys) {
  ((await has(textResource(key), ROLE_SET_TEXT, writer)) ? wOk : wMissing).push(key);
  if (await has(textResource(key), ROLE_SET_TEXT, seller)) sLeak.push(key);
  if (await has(textResource(key), ROLE_SET_TEXT, keeper)) kLeak.push(key);
}
add("4a", `writer has ROLE_SET_TEXT on the ${writerKeys.length} eth.bellwether.* keys`, `${writerKeys.length}/${writerKeys.length}`, `${wOk.length}/${writerKeys.length}${wMissing.length ? ` missing ${wMissing.join(", ")}` : ""}`, wMissing.length === 0);
const addrRes = computeResolverResource({ kind: "address", coinType: VAULT_COIN_TYPE });
const wAddr = await has(addrRes, ROLE_SET_ADDRESS, writer);
add("4b", `writer has ROLE_SET_ADDRESS for coin type ${VAULT_COIN_TYPE}`, "true", String(wAddr), wAddr);
add("4c", "seller has ROLE_SET_TEXT on any eth.bellwether.* key", "none", sLeak.length ? sLeak.join(", ") : "none", sLeak.length === 0);
add("4d", "keeper EOA has ROLE_SET_TEXT on any eth.bellwether.* key", "none", kLeak.length ? kLeak.join(", ") : "none", kLeak.length === 0);
const sAddr = await has(addrRes, ROLE_SET_ADDRESS, seller);
add("4e", `seller has ROLE_SET_ADDRESS for coin type ${VAULT_COIN_TYPE} (payee)`, "false", String(sAddr), !sAddr);
const sAllowed: string[] = [];
const wOnSeller: string[] = [];
for (const key of SELLER_TEXT_KEYS) {
  if (await has(textResource(key), ROLE_SET_TEXT, seller)) sAllowed.push(key);
  if (await has(textResource(key), ROLE_SET_TEXT, writer)) wOnSeller.push(key);
}
add("4f", "seller's allowed keys (ROLE_SET_TEXT)", `the ${SELLER_TEXT_KEYS.length} ENSIP-26 keys`, sAllowed.join(", ") || "none", sAllowed.length === SELLER_TEXT_KEYS.length);
add("4g", "writer has ROLE_SET_TEXT on the seller's keys", "none", wOnSeller.join(", ") || "none", wOnSeller.length === 0);

// ------------------------------------------------------------------ report
console.log(`Bellwether ENS access-control proof, ${spec.name}, Sepolia block ${block} (read-only: eth_call only, nothing signed or sent)\n`);
console.log("Contracts and accounts:");
for (const [label, a] of [
  [`PermissionedResolver (${spec.id})`, resolver],
  ["BellwetherENSWriter", writer],
  ["writer owner (deployer)", owner],
  ["keeper EOA (writer.keeper())", keeper],
  [`seller (owner of ${spec.name})`, seller],
  [`payee pinned in writer (vault ${spec.vaultClass}, Arbitrum Sepolia)`, pinned],
] as const) {
  const link = label.startsWith("payee") ? `https://sepolia.arbiscan.io/address/${a}` : SEPOLIA_ADDR(a);
  console.log(`  ${label.padEnd(52)} ${a}  ${link}`);
}
console.log("");
const w = { n: 3, check: 64, expected: 28 };
const line = (n: string, c: string, e: string, a: string, p: string) =>
  `${n.padEnd(w.n)}  ${p.padEnd(4)}  ${c.padEnd(w.check)}  ${e.padEnd(w.expected)}  ${a}`;
console.log(line("#", "check", "expected", "actual", "    "));
console.log("-".repeat(150));
for (const r of rows) console.log(line(r.n, r.check, r.expected, r.actual, r.pass ? "PASS" : "FAIL"));
const failed = rows.filter((r) => !r.pass).length;
console.log(`\n${failed ? `${failed} check(s) FAILED` : `all ${rows.length} checks passed`}`);
console.log("Rows marked [control] are the same call shape with an allowed caller or allowed values; they show each refusal is the access rule, not a malformed call.");
process.exit(failed ? 1 : 0);
