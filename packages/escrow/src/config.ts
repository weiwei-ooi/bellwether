// Escrow rail constants, network profiles, reserved keys and file locations (docs/spec/escrow-rail.md §3, §5.6).
// Everything here is separate from the exact rail: own ports, own HD key range, own state directory.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, getAddress, type Address, type Hex } from "viem";

export const ESCROW_PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = join(ESCROW_PKG_DIR, "..", "..");
/** Escrow state (deployments + the class state file). ESCROW_STATE_DIR redirects it for fork rehearsals. */
export const STATE_DIR = process.env.ESCROW_STATE_DIR ?? join(ESCROW_PKG_DIR, "state");

export const CHAIN_ID = 421614;
export const NETWORK = "eip155:421614" as const;

/** Diogo's kleros-x402 deployment of Coinbase commerce-payments v1.1 on Arbitrum Sepolia (bytecode matched to
 *  source, spec §3). The ERC3009 collector is pinned in our operator; nothing else is accepted. */
export const ESCROW = getAddress("0x3e1e17725899ce96AF5C95b9f95a9c74588cf622");
export const COLLECTOR = getAddress("0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3");
export const USDC = getAddress("0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d");
export const KLEROS_CORE = getAddress("0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479");
export const VRF_COORDINATOR = getAddress("0x5CE8D5A2BC84beb22a398CCA51996F7930313D61");
export const VRF_KEY_HASH = "0x1770bdc7eec7771f7ba4ffd640f34260d7f095b79c92d34a5b2551d6f6cfd2be" as Hex;
export const TEMPLATE_REGISTRY = getAddress("0xe763d31Cb096B4bc7294012B78FC7F148324ebcb");
/** Kleros EvidenceModule (Case files are submitted here, as on the exact rail, but from the escrow keeper key). */
export const EVIDENCE_MODULE = getAddress("0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397");
/** abi.encode(court 8, 3 jurors, dispute kit 1), as the exact rail. */
export const ARBITRATOR_EXTRA_DATA = encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [8n, 3n, 1n]);
/** The exact rail's live template (its data mapping reads getCaseData on {{arbitrableAddress}}; spec §5.7 fallback). */
export const FALLBACK_TEMPLATE_ID = 205n;
export const USDC_NAME = "USD Coin";
export const USDC_VERSION = "2";

/** Ports: class D uses 4021/4022; the escrow rail never shares them. */
export const PORTS = { facilitator: Number(process.env.ESCROW_FAC_PORT ?? 4031), seller: Number(process.env.ESCROW_SELLER_PORT ?? 4032) };

/** HD indices of BUYER_MNEMONIC reserved for the escrow rail (grep-checked unused, spec §5.6). */
export const KEY_INDEX = { keeper: 9100, seller: 9101, signer: 9102, relayer: 9103, buyer0: 9200, buyerMax: 9219 } as const;

/** x402 route terms. maxTimeoutSeconds bounds the buyer's preApprovalExpiry (now + 120 s). */
export const MAX_TIMEOUT_SECONDS = 120;
/** Offset added to the operator's minHold for the relative capture/refund deadlines (spec §4.3): the operator
 *  accepts [now + minHold, now + minHold + 1 day], so +12 h tolerates clock skew of half a day either way. */
export const DEADLINE_MARGIN_SECONDS = 12 * 3600;

export type EscrowNetName = "fork" | "arbitrumSepolia";
export type EscrowNet = { name: EscrowNetName; rpcUrl: string; isFork: boolean; chainId: number };
export const NETS: Record<EscrowNetName, EscrowNet> = {
  fork: { name: "fork", isFork: true, chainId: CHAIN_ID, rpcUrl: process.env.ESCROW_FORK_RPC_URL ?? process.env.FORK_RPC_URL ?? "http://127.0.0.1:8743" },
  arbitrumSepolia: { name: "arbitrumSepolia", isFork: false, chainId: CHAIN_ID, rpcUrl: process.env.ARB_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc" },
};

export function netFromArgs(argv = process.argv): EscrowNet {
  const live = argv.includes("--live");
  const fork = argv.includes("--fork");
  if (live === fork) throw new Error("pass exactly one of --fork or --live");
  return live ? NETS.arbitrumSepolia : NETS.fork;
}

export function arg(name: string, argv = process.argv): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

// ---------------------------------------------------------------- state files
export type EscrowDeployment = {
  network: EscrowNetName;
  chainId: number;
  vault: Address;
  operator: Address;
  tokenStore: Address;
  owner: Address;
  seller: Address;
  signer: Address;
  arbitrator: Address;
  vrfCoordinator: Address;
  vrfSubId: string;
  templateId: string;
  price: string;
  minHold: string;
  maxHold: string;
  deployBlock: string;
  txs: Record<string, Hex>;
  config: Record<string, string | number>;
};

export const deploymentPath = (net: EscrowNet) => join(STATE_DIR, `${net.name}-escrow-deployment.json`);
/** Audit round 2: written after every mined deploy step, removed once the deployment file is written. */
export const deployJournalPath = (net: EscrowNet) => join(STATE_DIR, `${net.name}-escrow-deploy-journal.json`);
export const statePath = (net: EscrowNet) => join(STATE_DIR, `${net.name}-escrow-class.json`);
export const reportPath = (net: EscrowNet) => join(STATE_DIR, `${net.name}-escrow-report.json`);
export const sellerDataDir = (net: EscrowNet) => process.env.ESCROW_SELLER_DATA_DIR ?? join(STATE_DIR, `${net.name}-seller`);
export const buyersDir = (net: EscrowNet) => join(STATE_DIR, `${net.name}-buyers`);

const bigintJson = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Atomic write (tmp + rename), bigint-safe. */
export function writeJson(path: string, v: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(v, bigintJson, 2)}\n`);
  renameSync(tmp, path);
}

export function loadDeployment(net: EscrowNet): EscrowDeployment {
  const d = readJson<EscrowDeployment | null>(deploymentPath(net), null);
  if (!d) throw new Error(`no escrow deployment for ${net.name} (${deploymentPath(net)}); run the demo's deploy step first`);
  return d;
}
