// Network profiles, vault classes and file locations for the Bellwether ops scripts.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, type Address, type Hex } from "viem";

export const OPS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = join(OPS_DIR, "..", "..");
export const CONTRACTS_OUT = process.env.BELLWETHER_CONTRACTS_OUT ?? join(REPO_DIR, "packages", "contracts", "out");
export const SHOWCASE_DIR = join(REPO_DIR, "packages", "showcase");
export const TEMPLATE_DIR = join(REPO_DIR, "packages", "template");
/** Class states, the gas log and the fork showcase table. BELLWETHER_STATE_DIR redirects them for fork rehearsals
 *  that must not touch the shared fork state (e.g. a fresh-fork regression run of run-class). */
export const STATE_DIR = process.env.BELLWETHER_STATE_DIR ?? join(OPS_DIR, "state");

export type NetworkName = "fork" | "arbitrumSepolia";

export type Network = {
  name: NetworkName;
  rpcUrl: string;
  chainId: number;
  isFork: boolean;
  klerosCore: Address;
  templateRegistry: Address;
  evidenceModule: Address;
  usdc: Address;
  vrfCoordinator: Address;
  vrfKeyHash: Hex;
  arbitratorExtraData: Hex;
  courtUi: (id: bigint | number | string) => string;
  explorerTx: (h: Hex) => string;
};

// Kleros v2 testnet + Circle testnet USDC + Chainlink VRF v2.5 on Arbitrum Sepolia (docs/planning/kleros-reuse.md).
const ARB_SEPOLIA = {
  chainId: 421614,
  klerosCore: "0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479",
  templateRegistry: "0xe763d31Cb096B4bc7294012B78FC7F148324ebcb",
  evidenceModule: "0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397",
  usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
  vrfCoordinator: "0x5CE8D5A2BC84beb22a398CCA51996F7930313D61",
  vrfKeyHash: "0x1770bdc7eec7771f7ba4ffd640f34260d7f095b79c92d34a5b2551d6f6cfd2be",
  // abi.encode(uint256 court = 8, uint256 jurors = 3, uint256 disputeKit = 1)
  arbitratorExtraData: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [8n, 3n, 1n]),
  courtUi: (id: bigint | number | string) => `https://v2-testnet.kleros.builders/#/cases/${id}/overview`,
  explorerTx: (h: Hex) => `https://sepolia.arbiscan.io/tx/${h}`,
} as const;

export const NETWORKS: Record<NetworkName, Network> = {
  fork: { name: "fork", isFork: true, rpcUrl: process.env.FORK_RPC_URL ?? "http://127.0.0.1:8545", ...ARB_SEPOLIA },
  arbitrumSepolia: {
    name: "arbitrumSepolia",
    isFork: false,
    rpcUrl: process.env.ARB_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc",
    ...ARB_SEPOLIA,
  },
};

export type ClassName = "smoke" | "A" | "B";
export const CLASSES: ClassName[] = ["smoke", "A", "B"];

export type ClassConfig = {
  name: ClassName;
  sellerName: string;
  sellerKey: "SMOKE_SELLER_PK" | "SELLER_A_PK" | "SELLER_B_PK";
  k: number;
  spares: number;
  auditBps: number;
  epochDuration: number;
  holdback: number;
  disclosureWindow: number;
  /** "audit": fee pool pre-funded, audited with p = auditBps; "claim": a buyer (the watchdog) posts k x cost. */
  route: "audit" | "claim";
  /** HD address index of the first buyer derived from BUYER_MNEMONIC (class A buyer #0 is the watchdog). */
  buyerBase: number;
};

export const PRICE = 20_000n; // 0.02 USDC (6 decimals)

export const CLASS_CONFIG: Record<ClassName, ClassConfig> = {
  smoke: {
    name: "smoke",
    sellerName: "Sage Research API",
    sellerKey: "SMOKE_SELLER_PK",
    k: 1,
    spares: 1,
    auditBps: 10_000,
    epochDuration: 600,
    // Audit route: without a claim, randomness waits for holdbackEnd (w1 F1), so keep the claim window short.
    holdback: 900,
    disclosureWindow: 300,
    route: "audit",
    buyerBase: 1000,
  },
  A: {
    name: "A",
    sellerName: "Sage Research API",
    sellerKey: "SELLER_A_PK",
    k: 5,
    spares: 2,
    auditBps: 0,
    epochDuration: 3600,
    holdback: 7200,
    disclosureWindow: 600,
    route: "claim",
    buyerBase: 0,
  },
  B: {
    name: "B",
    sellerName: "Atlas Data API",
    sellerKey: "SELLER_B_PK",
    k: 3,
    spares: 2,
    auditBps: 10_000,
    epochDuration: 3600,
    // Audit route: without a claim, randomness waits for holdbackEnd (w1 F1), so keep the claim window short.
    holdback: 900,
    disclosureWindow: 600,
    route: "audit",
    buyerBase: 2000,
  },
};

// ---------------------------------------------------------------- CLI

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : "true";
}
export const flag = (name: string) => process.argv.includes(`--${name}`);

/** --network fork|arbitrumSepolia (default fork). A real network needs BELLWETHER_LIVE=1 as a second guard. */
export function networkFromArgs(): Network {
  const n = (arg("network") ?? "fork") as NetworkName;
  const net = NETWORKS[n];
  if (!net) throw new Error(`unknown --network ${n} (fork | arbitrumSepolia)`);
  if (!net.isFork && process.env.BELLWETHER_LIVE !== "1")
    throw new Error("refusing to touch a real network without BELLWETHER_LIVE=1 in the environment");
  return net;
}

export function classFromArgs(): ClassConfig {
  const c = arg("class") as ClassName | undefined;
  if (!c || !CLASS_CONFIG[c]) throw new Error("--class smoke|A|B is required");
  return CLASS_CONFIG[c];
}

// ---------------------------------------------------------------- JSON files (atomic writes)

const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}
export function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, replacer, 2) + "\n");
  renameSync(tmp, path);
}

// ---------------------------------------------------------------- deployments

export type Deployments = {
  network: NetworkName;
  chainId: number;
  vrfSubId?: string;
  templateId?: string;
  templateTag?: string;
  templateTx?: Hex;
  agreementCid?: string;
  policyUri?: string;
  vaults: Partial<Record<ClassName, { address: Address; seller: Address; signer: Address; tx: Hex; block: string; config: ClassConfig }>>;
  steps: Record<string, { tx?: Hex; gasUsed?: string; note?: string }>;
};

/** BELLWETHER_DEPLOYMENTS_DIR redirects deployments for a throwaway fork rehearsal (never set it for real runs). */
export const deploymentsPath = (net: Network) => join(process.env.BELLWETHER_DEPLOYMENTS_DIR ?? join(OPS_DIR, "deployments"), `${net.name}.json`);
export function loadDeployments(net: Network): Deployments {
  return readJson<Deployments>(deploymentsPath(net), { network: net.name, chainId: net.chainId, vaults: {}, steps: {} });
}
export function saveDeployments(net: Network, d: Deployments) {
  writeJson(deploymentsPath(net), d);
}

export const statePath = (net: Network, cls: ClassName) => join(STATE_DIR, `${net.name}-${cls}.json`);

export function cids(): { policy: { uri: string; cid: string }; agreement: { uri: string; cid: string } } {
  return JSON.parse(readFileSync(join(TEMPLATE_DIR, "cids.json"), "utf8"));
}
