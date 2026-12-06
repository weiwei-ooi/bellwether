// Shared ENSv2 (Sepolia) plumbing for Bellwether: network profiles, clients, contract addresses (from ensjs 5.4.0's
// Sepolia map, never typed by hand), DNS encoding, ERC-7930, role constants, a resumable state file and a
// tx helper that logs gas. Keys come only from packages/ops/lib/keys.ts.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addEnsContracts } from "@ensdomains/ensjs";
import { getChainContractAddress } from "@ensdomains/ensjs/chain";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  toHex,
  type Abi,
  type Account,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { normalize, toCoinType } from "viem/ens";
import { sepolia } from "viem/chains";
import { FORK_RPC } from "./clients.js";

export const ENS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = join(ENS_DIR, "..", "..");

// ------------------------------------------------------------------ network

export type EnsNetworkName = "fork" | "sepolia";
export type EnsNetwork = { name: EnsNetworkName; rpcUrl: string; isFork: boolean };
export const ENS_NETWORKS: Record<EnsNetworkName, EnsNetwork> = {
  // same default as src/clients.ts FORK_RPC, so setup.ts and sync.ts --network fork talk to the same anvil
  fork: { name: "fork", rpcUrl: FORK_RPC, isFork: true },
  sepolia: {
    name: "sepolia",
    rpcUrl: process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
    isFork: false,
  },
};

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);

export function networkFromArgs(): EnsNetwork {
  const n = (arg("network") ?? "fork") as EnsNetworkName;
  if (!ENS_NETWORKS[n]) throw new Error(`unknown --network ${n} (fork|sepolia)`);
  return ENS_NETWORKS[n];
}

export const chain = addEnsContracts(sepolia);
type EnsContractName = keyof (typeof chain)["contracts"];
export const contract = (c: EnsContractName) => getChainContractAddress({ chain, contract: c as never }) as Address;

export const ADDR = {
  ethRegistrar: contract("ensEthRegistrar"),
  ethRegistry: contract("ensRegistry"),
  universalResolver: contract("ensUniversalResolver"),
  permissionedResolverImpl: contract("ensPermissionedResolverImpl"),
  verifiableFactory: contract("ensVerifiableFactory"),
  userRegistryImpl: contract("ensUserRegistryImpl"),
  usdc: contract("usdc"), // Sepolia MockUSDC, 6 dp: the registrar's payment token
};

/** --network fork must be a local anvil: refuse anything else so a mistyped ENS_FORK_RPC_URL never signs on a real chain. */
export async function assertAnvil(rpcUrl: string): Promise<void> {
  const pub = createPublicClient({ chain, transport: http(rpcUrl) });
  const ver = (await pub.request({ method: "web3_clientVersion" as never })) as string;
  if (!/anvil/i.test(ver)) throw new Error(`refusing: --network fork but ${rpcUrl} is not anvil (${ver})`);
}

export function clients(net: EnsNetwork) {
  const transport = http(net.rpcUrl, { timeout: 60_000, retryCount: 3 });
  const pub = createPublicClient({ chain, transport });
  const wallet = (account: Account) => createWalletClient({ chain, transport, account });
  return { pub, wallet };
}

// ------------------------------------------------------------------ names, coin types, ERC-7930

/** DNS wire-format name (what every ENSv2 PermissionedResolver setter takes), e.g. 04sage0abellwether03eth00. */
export function dnsEncode(name: string): Hex {
  const parts = normalize(name).split(".");
  const bytes: number[] = [];
  for (const label of parts) {
    const b = new TextEncoder().encode(label);
    if (b.length === 0 || b.length > 63) throw new Error(`bad label in ${name}`);
    bytes.push(b.length, ...b);
  }
  bytes.push(0);
  return toHex(new Uint8Array(bytes));
}

export const VAULT_CHAIN_ID = 421614;
/** ENSIP-11 coin type for Arbitrum Sepolia: 0x80000000 | 421614 = 2147905262. */
export const VAULT_COIN_TYPE = toCoinType(VAULT_CHAIN_ID);
/** ERC-7930 interoperable address, EVM chain: version 0001, chainType 0000, ref len, chain ref, addr len, addr. */
export function erc7930(chainId: number, addr: Address): Hex {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const refLen = (ref.length / 2).toString(16).padStart(2, "0");
  return `0x00010000${refLen}${ref}14${addr.slice(2).toLowerCase()}` as Hex;
}

// ------------------------------------------------------------------ roles (ensjs 5.4.0 utils/v2/roles, verified)

export const RESOLVER_ALL_ROLES = 0x1111111111111111111111111111111111111111111111111111111111111111n;
export const REG = {
  ROLE_UNREGISTER: 1n << 12n,
  ROLE_RENEW: 1n << 16n,
  ROLE_SET_SUBREGISTRY: 1n << 20n,
  ROLE_SET_RESOLVER: 1n << 24n,
};
/** Roles a seller gets on its own subname: none. Not set-resolver or unregister (it could repoint or delete its
 *  record), not set-subregistry (it could mint *.sage.bellwether.eth with a forged record; review F1), not renew
 *  (it could extend far past the parent's term; review F10). The operator renews. */
export const SELLER_NAME_ROLES = 0n;

/** Text keys the seller may write on its own resolver (ENSIP-5 description and the ENSIP-26 agent keys). */
export const SELLER_TEXT_KEYS = ["description", "agent-context", "agent-endpoint[web]", "agent-endpoint[x402]"] as const;

// ------------------------------------------------------------------ ABIs (ensjs-abi 5.0.6 shapes, selectors checked on Sepolia)

export const resolverAbi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setData(bytes name, string key, bytes value)",
  "function multicall(bytes[] data) returns (bytes[] results)",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function grantRoles(uint256 resource, uint256 roleBitmap, address account) returns (bool)",
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
  "function roles(uint256 resource, address account) view returns (uint256)",
  "error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)",
  "error EACCannotGrantRoles(uint256 resource, uint256 roleBitmap, address account)",
]);
/** PermissionedResolver.initialize(Grant[] grants, bytes[] calls), selector 0x33cc44a0 (checked on the impl). */
export const resolverInitAbi = parseAbi([
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants, bytes[] calls)",
]);
export const registryAbi = parseAbi([
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function getResolver(string label) view returns (address)",
  "function getExpiry(uint256 anyId) view returns (uint64)",
  "function setResolver(uint256 anyId, address resolver)",
  "function unregister(uint256 anyId)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
  "function roles(uint256 resource, address account) view returns (uint256)",
  "function getResource(uint256 anyId) view returns (uint256)",
  "function setSubregistry(uint256 anyId, address registry)",
  "function renew(uint256 anyId, uint64 newExpiry)",
  "error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)",
]);
export const registrarAbi = parseAbi([
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commitmentAt(bytes32 commitment) view returns (uint64)",
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
]);
export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
]);
export const factoryEventAbi = parseAbi([
  "event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)",
]);
export const universalResolverAbi = parseAbi([
  "function resolve(bytes name, bytes data) view returns (bytes result, address resolver)",
]);

export const WRITER: { abi: Abi; bytecode: Hex } = (() => {
  const j = JSON.parse(readFileSync(join(ENS_DIR, "abi", "BellwetherENSWriter.json"), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
})();

// ------------------------------------------------------------------ sellers

export type SellerId = "sage" | "atlas";
export type SellerSpec = {
  id: SellerId;
  label: SellerId;
  name: string; // full ENS name
  vaultClass: "A" | "B";
  sellerKey: "SELLER_A_PK" | "SELLER_B_PK";
};
export const SELLERS: SellerSpec[] = [
  { id: "sage", label: "sage", name: "sage.bellwether.eth", vaultClass: "A", sellerKey: "SELLER_A_PK" },
  { id: "atlas", label: "atlas", name: "atlas.bellwether.eth", vaultClass: "B", sellerKey: "SELLER_B_PK" },
];
/** ENSIP-26 agent-context a seller writes on its own name (setup.ts 6e; scripts/update-context.ts rewrites it).
 *  What sends a batch to court depends on the vault's auditBps (fixed at deploy): 0 = only a buyer's complaint (vault A),
 *  10000 = every batch is audited (vault B). Pass it to get the exact wording; without it the text names both triggers
 *  without claiming a random audit. The 5 Dec on-chain record still says "a random audit picks the batch", which no
 *  Kleros vault does (the dashboard notes this under the record); rewriting it needs an owner-approved transaction.
 *  Vault B was retired on 5 Dec (harden.ts): do not rewrite atlas's record with this wording then, since
 *  "Every batch is audited" would no longer be true. */
export function sellerAgentContext(sellerName: string, auditBps?: number): string {
  const trigger =
    auditBps === undefined
      ? "If a buyer complains, or the vault's fixed audit rule sends the batch to court, a random sample of its answers goes to a Kleros court"
      : auditBps <= 0
        ? "If a buyer complains, a random sample of that batch's answers goes to a Kleros court"
        : auditBps >= 10000
          ? "Every batch is audited: a random sample of its answers goes to a Kleros court"
          : `If a buyer complains, or a random audit picks the batch (${auditBps / 100}% of batches), a random sample of its answers goes to a Kleros court`;
  return (
    `${sellerName}: answers questions about Ethereum EIPs with verbatim excerpts, paid per call over x402 ` +
    `(0.02 USDC on Arbitrum Sepolia, eip155:${VAULT_CHAIN_ID}). Every sale is paid into a Bellwether vault. ${trigger}, ` +
    `and every buyer in that batch is refunded the share ruled not as promised. The court-measured harm rate is in ` +
    `eth.bellwether.* on this name, written only by the Bellwether writer.`
  );
}
export const PARENT_LABEL = "bellwether";
export const PARENT_NAME = "bellwether.eth";

/** Vaults on Arbitrum Sepolia, from packages/ops/deployments (the live v0.1 deploy). */
export function arbVaults(): Record<string, { address: Address; seller: Address; config: { sellerName: string; auditBps?: number } }> {
  const j = JSON.parse(readFileSync(join(REPO_DIR, "packages", "ops", "deployments", "arbitrumSepolia.json"), "utf8"));
  return j.vaults;
}

// ------------------------------------------------------------------ state

export type GasRow = { step: string; from: Address; tx: Hex; gasUsed: string; gasPrice: string; costWei: string };
export type EnsState = {
  network: EnsNetworkName;
  chainId: number;
  steps: Record<string, { tx?: Hex; done?: boolean; [k: string]: unknown }>;
  secret?: Hex;
  subregistry?: Address;
  writer?: Address;
  resolvers: Partial<Record<SellerId, Address>>;
  gas: GasRow[];
};

/** state/<network>.json; ENS_STATE_FILE overrides it (sync.ts honours the same variable, so a fork rehearsal on
 *  its own anvil port can keep its own state without touching state/fork.json). */
export const statePath = (net: EnsNetwork) => process.env.ENS_STATE_FILE ?? join(ENS_DIR, "state", `${net.name}.json`);
export function loadState(net: EnsNetwork): EnsState {
  const p = statePath(net);
  if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  return { network: net.name, chainId: chain.id, steps: {}, resolvers: {}, gas: [] };
}
export function saveState(net: EnsNetwork, s: EnsState) {
  const p = statePath(net);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(`${p}.tmp`, `${JSON.stringify(s, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
  renameSync(`${p}.tmp`, p);
}

// ------------------------------------------------------------------ tx helper

/** Runs a named step once. The tx hash is saved before waiting, so a crash mid-wait resumes on the same tx. */
export async function step(
  net: EnsNetwork,
  s: EnsState,
  name: string,
  from: Account,
  send: () => Promise<Hex>,
  after?: (r: TransactionReceipt) => Record<string, unknown> | void,
): Promise<TransactionReceipt | undefined> {
  const cur = s.steps[name];
  if (cur?.done) return undefined;
  const { pub } = clients(net);
  let hash = cur?.tx;
  if (!hash) {
    hash = await send();
    s.steps[name] = { tx: hash };
    saveState(net, s);
  }
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 300_000 });
  if (r.status !== "success") throw new Error(`${name}: tx ${hash} reverted`);
  const extra = after?.(r) ?? {};
  s.steps[name] = { tx: hash, done: true, ...extra };
  s.gas.push({
    step: name,
    from: from.address,
    tx: hash,
    gasUsed: r.gasUsed.toString(),
    gasPrice: r.effectiveGasPrice.toString(),
    costWei: (r.gasUsed * r.effectiveGasPrice).toString(),
  });
  saveState(net, s);
  console.log(`  ✓ ${name.padEnd(38)} gas ${r.gasUsed.toString().padStart(8)}  ${hash}`);
  return r;
}

export const fmtEth = (wei: bigint) => `${(Number(wei) / 1e18).toFixed(6)} ETH`;
export const fmtUsdc = (u: bigint) => `${(Number(u) / 1e6).toFixed(6)} USDC`;
