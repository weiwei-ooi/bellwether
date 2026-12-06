// viem clients. Arbitrum Sepolia is only ever read. Sepolia (ENS) is read live, or a local anvil fork
// for rehearsed writes; the real Sepolia write is done with the project keys.
import { addEnsContracts } from "@ensdomains/ensjs";
import { getChainContractAddress } from "@ensdomains/ensjs/chain";
import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { arbitrumSepolia, sepolia } from "viem/chains";

export const ARB_RPC = process.env.ARB_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc";
export const SEPOLIA_RPC = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const FORK_RPC = process.env.ENS_FORK_RPC_URL ?? "http://127.0.0.1:8571";
/** Sepolia with ensjs 5.4.0's ENS contract map: addresses come from there, never typed by hand (review F9). */
export const ENS_CHAIN = addEnsContracts(sepolia);
const ensContract = (c: string) => getChainContractAddress({ chain: ENS_CHAIN, contract: c as never }) as Address;
/** ENSv2 Universal Resolver proxy on Sepolia (docs/planning/research/ens-v2.md §1). */
export const UNIVERSAL_RESOLVER = ensContract("ensUniversalResolver");
/** ENSv2 .eth registry (getSubregistry("bellwether") is bellwether.eth's UserRegistry). */
export const ETH_REGISTRY = ensContract("ensRegistry");

export type EnsNetwork = "sepolia" | "fork";

export function arbClient(): PublicClient {
  return createPublicClient({ chain: arbitrumSepolia, transport: http(ARB_RPC, { retryCount: 3 }) }) as PublicClient;
}

export function ensClient(net: EnsNetwork = "sepolia"): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(net === "fork" ? FORK_RPC : SEPOLIA_RPC, { retryCount: 3 }) }) as PublicClient;
}
