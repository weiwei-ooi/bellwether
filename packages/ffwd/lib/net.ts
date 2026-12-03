// Fast-forward demo (NOT Kleros): network profile, vault config, file locations.
// Reuses packages/ops for keys, chain helpers and the Arbitrum Sepolia addresses; keeps its own
// deployments/state files so it never touches the ops classes (smoke, A, B) or other agents' forks.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Abi, Address, Hex } from "viem";
import { arg, loadDeployments, NETWORKS, networkFromArgs, readJson, writeJson, type ClassConfig, type ClassName, type Network, type NetworkName } from "../../ops/lib/config.js";

export const FFWD_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LABEL = "FAST-FORWARD (not Kleros)";

/** Charset-checked by the vault ([A-Za-z0-9 .-]{1,40}); the "ffwd" suffix keeps it apart from vault A. */
export const FFWD_SELLER_NAME = "Sage Research API ffwd";
export const NAME_RE = /^[A-Za-z0-9 .-]{1,40}$/;
/** Base unit price, same as every Bellwether vault: 0.02 USDC. */
export const PRICE = 20_000n;
/** MockArbitrator.arbitrationCost: 1 gwei, so a dispute costs nothing. */
export const MOCK_COST = 1_000_000_000n;
/** HD index range of the ffwd buyers in BUYER_MNEMONIC (A: 0.., smoke: 1000.., B: 2000..). */
export const BUYER_BASE = 5000;

/** The ffwd vault, as a ClassConfig so packages/ops/lib/flow.ts helpers accept it (name is not an ops class). */
export const FFWD_CFG: ClassConfig = {
  name: "ffwd" as ClassName,
  sellerName: FFWD_SELLER_NAME,
  sellerKey: "SELLER_A_PK", // same seller agent as vault A
  k: 3,
  spares: 1,
  auditBps: 10_000,
  epochDuration: 120,
  holdback: 300,
  disclosureWindow: 60,
  route: "audit",
  buyerBase: BUYER_BASE,
};

/**
 * --network fork (default) | arbitrumSepolia. The real network still needs BELLWETHER_LIVE=1 (ops guard).
 * The fork talks to --rpc, else FFWD_FORK_RPC, else anvil on :8553, and logs gas under the name "ffwd-fork"
 * (packages/ops/state/ffwd-fork-gas.json) so it never mixes with the ops fork rehearsal's log.
 */
export function ffwdNetwork(): Network {
  const base = networkFromArgs();
  if (!base.isFork) return base;
  return { ...NETWORKS.fork, name: "ffwd-fork" as NetworkName, rpcUrl: arg("rpc") ?? process.env.FFWD_FORK_RPC ?? "http://127.0.0.1:8553" };
}
const fileKey = (net: Network) => (net.isFork ? "fork" : net.name);

/** The real deployment record of the ops scripts: the VRF subscription and template ids exist on the fork too. */
export function opsReal() {
  const d = loadDeployments(NETWORKS.arbitrumSepolia);
  if (!d.vrfSubId || !d.templateId) throw new Error("packages/ops/deployments/arbitrumSepolia.json lacks vrfSubId/templateId");
  return { vrfSubId: BigInt(d.vrfSubId), templateId: BigInt(d.templateId), agreementCid: d.agreementCid! };
}

// ---------------------------------------------------------------- ABI

export const MOCK: { abi: Abi; bytecode: Hex } = (() => {
  const j = JSON.parse(readFileSync(join(FFWD_DIR, "abi", "MockArbitrator.json"), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
})();

export const EVIDENCE: { abi: Abi; bytecode: Hex } = (() => {
  const j = JSON.parse(readFileSync(join(FFWD_DIR, "abi", "FfwdEvidenceModule.json"), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
})();

/** Where the demo submits case files: its own FfwdEvidenceModule (default) or, with --evidence kleros, the
 *  shared Kleros EvidenceModule (whose external ids 0, 1, 2, ... other arbitrables already use). */
export function evidenceTarget(net: Network, d: FfwdDeployments, choice = arg("evidence") ?? "own"): Address {
  if (choice === "kleros") return net.evidenceModule;
  if (choice !== "own") throw new Error("--evidence own|kleros");
  if (!d.evidenceModule) throw new Error("FfwdEvidenceModule not deployed");
  return d.evidenceModule.address;
}

// ---------------------------------------------------------------- deployments + state

export type FfwdDeployments = {
  network: string;
  label: string;
  mockArbitrator?: { address: Address; owner: Address; cost: string; tx: Hex; block: string };
  /** Own Evidence emitter (same ABI as Kleros' EvidenceModule, separate id space; see contracts/). */
  evidenceModule?: { address: Address; tx: Hex; block: string };
  vault?: { address: Address; seller: Address; signer: Address; sellerName: string; tx: Hex; block: string; config: ClassConfig };
  vrfSubId?: string;
  templateId?: string;
  steps: Record<string, Hex | string>;
};
export const deploymentsPath = (net: Network) => join(FFWD_DIR, "deployments", `${fileKey(net)}.json`);
export const loadFfwd = (net: Network) => readJson<FfwdDeployments>(deploymentsPath(net), { network: net.name, label: LABEL, steps: {} });
export const saveFfwd = (net: Network, d: FfwdDeployments) => writeJson(deploymentsPath(net), d);

export type FiledCase = {
  slot: number;
  primary: boolean;
  saleIndex: number;
  showcaseIndex: number;
  disputeId: string;
  fileTx: Hex;
  evidenceTx?: Hex;
  evidenceName?: string;
  ruling?: number;
  rulingTx?: Hex;
};
export type EpochRun = {
  vault: Address;
  epoch: string;
  steps: Record<string, Hex | string | boolean>;
  sample?: number[];
  filed: FiledCase[];
  summary?: Record<string, unknown>;
};
export type FfwdState = {
  network: string;
  label: string;
  /** Pinned response CIDs by responseHash (the same six files every epoch). */
  pins: Record<string, { cid: string; stub: boolean }>;
  runs: EpochRun[];
};
export const statePath = (net: Network) => join(FFWD_DIR, "state", `${fileKey(net)}.json`);
export const loadState = (net: Network) => readJson<FfwdState>(statePath(net), { network: net.name, label: LABEL, pins: {}, runs: [] });
export const saveState = (net: Network, s: FfwdState) => writeJson(statePath(net), s);

/** Juror justifications: data/ffwd-rulings.json for the real network, data/ffwd-rulings-fork.json for a fork. */
export const rulingsPath = (net: Network) => join(FFWD_DIR, "data", net.isFork ? "ffwd-rulings-fork.json" : "ffwd-rulings.json");

/** Explorer link on the real network; the bare hash on a fork (fork txs do not exist on Arbiscan). */
export const txLink = (net: Network, h: Hex) => (net.isFork ? `${h} (fork)` : net.explorerTx(h));
