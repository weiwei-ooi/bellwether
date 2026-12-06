// Addresses, ABIs, state file and the tx helper for the Uniswap layer. Network profiles, CLI parsing and keys come
// from packages/ops (the same conventions as every other Bellwether script: --network fork|arbitrumSepolia, and a
// real network needs BELLWETHER_LIVE=1).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatEther, getAddress, parseAbi, type Abi, type Account, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { clients } from "@bellwether/ops/lib/chain.js";
import { readJson, writeJson, type Network } from "@bellwether/ops/lib/config.js";

export const UNI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_DIR = join(UNI_DIR, "..", "..");
export const STATE_DIR = process.env.UNISWAP_STATE_DIR ?? join(UNI_DIR, "state");
export const PREFS_FILE = process.env.UNISWAP_PREFS_FILE ?? join(UNI_DIR, "config", "refund-prefs.json");

// Uniswap v4 on Arbitrum Sepolia (docs.uniswap.org v4 deployments; code checked on chain 4 Dec), Circle USDC, WETH9,
// Chainlink ETH/USD (found on chain: description() = "ETH / USD", 8 decimals).
export const ADDR = {
  poolManager: "0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317",
  positionManager: "0xAc631556d3d4019C95769033B5E719dD77124BAc",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  stateView: "0x9D467FA9062b6e9B1a46E26007aD82db116c67cB",
  quoter: "0x421A00F1d80D41a8904Ba6079A92A848696f331E",
  usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
  weth: "0x980B62Da83eFf3D4576C647993b0c1D7faf17c73",
  chainlinkEthUsd: "0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165",
} as const satisfies Record<string, Address>;
export const FEE = 100;
export const TICK_SPACING = 1;
export const HOOKS: Address = "0x0000000000000000000000000000000000000000";
export const POOL_KEY = { currency0: ADDR.usdc, currency1: ADDR.weth, fee: FEE, tickSpacing: TICK_SPACING, hooks: HOOKS } as const;
/** keccak256(abi.encode(POOL_KEY)); asserted against the contract's poolId() in deploy.ts and in the tests. */
export const POOL_ID: Hex = "0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754";

/** The deployer must keep this much ETH on Arbitrum Sepolia (reserved for class D's court fees). Every deployer-paid step checks
 *  it first, on the fork too. */
export const MIN_DEPLOYER_WEI = BigInt(process.env.UNISWAP_MIN_DEPLOYER_WEI ?? "9000000000000000"); // 0.009 ETH

// ---------------------------------------------------------------- ABIs

export const CONVERTER_ARTIFACT_FILE = join(UNI_DIR, "abi", "BellwetherRefundConverter.json");
/** A pinned copy of the forge artifact (deploy.ts --refresh-abi copies it from packages/contracts/out). */
export function converterArtifact(): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(CONVERTER_ARTIFACT_FILE, "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
}
export const converterAbi = (() => (existsSync(CONVERTER_ARTIFACT_FILE) ? converterArtifact().abi : ([] as Abi)))();

export const poolKeyComponents = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
] as const;

export const poolManagerAbi = [
  {
    type: "function",
    name: "initialize",
    stateMutability: "nonpayable",
    inputs: [
      { name: "key", type: "tuple", components: poolKeyComponents },
      { name: "sqrtPriceX96", type: "uint160" },
    ],
    outputs: [{ name: "tick", type: "int24" }],
  },
  {
    type: "event",
    name: "Swap",
    inputs: [
      { name: "id", type: "bytes32", indexed: true },
      { name: "sender", type: "address", indexed: true },
      { name: "amount0", type: "int128", indexed: false },
      { name: "amount1", type: "int128", indexed: false },
      { name: "sqrtPriceX96", type: "uint160", indexed: false },
      { name: "liquidity", type: "uint128", indexed: false },
      { name: "tick", type: "int24", indexed: false },
      { name: "fee", type: "uint24", indexed: false },
    ],
  },
] as const;

export const quoterAbi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "poolKey", type: "tuple", components: poolKeyComponents },
          { name: "zeroForOne", type: "bool" },
          { name: "exactAmount", type: "uint128" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128)",
]);
export const positionManagerAbi = parseAbi([
  "function modifyLiquidities(bytes unlockData, uint256 deadline) payable",
  "function nextTokenId() view returns (uint256)",
  "function ownerOf(uint256 id) view returns (address)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed id)",
]);
export const permit2Abi = parseAbi([
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);
export const wethAbi = parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "event Withdrawal(address indexed src, uint256 wad)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
export const usdc3009Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transfer(address to, uint256 value) returns (bool)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);
export const chainlinkAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
]);

// ---------------------------------------------------------------- known vaults (the relayer's allowlist)

/** Vault addresses by class from packages/ops/deployments/<network>.json and packages/ffwd (if present). Only these
 *  vaults are signed for or relayed: a fake vault could only swap a buyer's own USDC, but it must not appear as a
 *  Bellwether refund. */
export function knownVaults(net: Network): Record<string, Address> {
  const out: Record<string, Address> = {};
  const file = join(REPO_DIR, "packages", "ops", "deployments", `${net.isFork ? "arbitrumSepolia" : net.name}.json`);
  const d = readJson<{ vaults?: Record<string, { address: Address }> }>(file, {});
  for (const [k, v] of Object.entries(d.vaults ?? {})) out[k] = getAddress(v.address);
  for (const [k, v] of Object.entries(process.env)) {
    const m = /^UNISWAP_VAULT_([A-Z0-9]+)$/.exec(k);
    if (m && v) out[m[1]] = getAddress(v); // e.g. UNISWAP_VAULT_D=0x... once class D is deployed
  }
  return out;
}

export function vaultFromArg(net: Network, v: string): { name: string; address: Address } {
  const known = knownVaults(net);
  if (known[v]) return { name: v, address: known[v] };
  const hit = Object.entries(known).find(([, a]) => a.toLowerCase() === v.toLowerCase());
  if (hit) return { name: hit[0], address: hit[1] };
  throw new Error(`--vault ${v} is not a known Bellwether vault (${Object.keys(known).join(", ")})`);
}

// ---------------------------------------------------------------- state/<network>.json

export type StepRow = { step: string; from: Address; tx: Hex; gasUsed: string; gasPrice: string; costWei: string; at: string };
export type UniState = {
  network: string;
  chainId: number;
  converter?: { address: Address; tx: Hex; block: string; poolId: Hex; codeSize: number };
  relayer?: { address: Address; fundTx?: Hex };
  pool?: {
    poolId: Hex;
    key: typeof POOL_KEY;
    initialize?: { tx?: Hex; already?: boolean; sqrtPriceX96: string; tick: number; chainlink: { roundId: string; answer: string; updatedAt: string; block: string } };
    mint?: { tx: Hex; tokenId: string; owner: Address; tickLower: number; tickUpper: number; liquidity: string; weth: string; usdcPaid: string };
    readBack?: { sqrtPriceX96: string; tick: number; liquidity: string; priceUsdcPerEth: number; at: string };
  };
  steps: StepRow[];
};

export const statePath = (net: Network) => join(STATE_DIR, `${net.name}.json`);
export function loadState(net: Network): UniState {
  return readJson<UniState>(statePath(net), { network: net.name, chainId: net.chainId, steps: [] });
}
export function saveState(net: Network, s: UniState) {
  writeJson(statePath(net), s);
}
export const ordersPath = (net: Network, vault: string, epoch: number) => join(STATE_DIR, "orders", `${net.name}-${vault}-${epoch}.jsonl`);
export const statusPath = (net: Network) => join(STATE_DIR, `refunder-status-${net.name}.json`);

// ---------------------------------------------------------------- safety

/** --network fork must be a local anvil, so a mistyped FORK_RPC_URL never signs on a real chain. */
export async function assertAnvilIfFork(net: Network) {
  const { pub } = clients(net);
  const chainId = await pub.getChainId();
  if (chainId !== net.chainId) throw new Error(`${net.rpcUrl} is chain ${chainId}, expected ${net.chainId}`);
  if (!net.isFork) return;
  const ver = (await pub.request({ method: "web3_clientVersion" as never })) as string;
  if (!/anvil/i.test(ver)) throw new Error(`refusing: --network fork but ${net.rpcUrl} is not anvil (${ver})`);
}

/** Refuses a deployer-paid step that could leave the deployer below MIN_DEPLOYER_WEI: balance − value − gas × fee cap. */
export async function assertDeployerBudget(pub: PublicClient, deployer: Address, value: bigint, gas: bigint, label: string) {
  const bal = await pub.getBalance({ address: deployer });
  const { maxFeePerGas } = await pub.estimateFeesPerGas();
  const worst = value + gas * maxFeePerGas;
  if (bal - worst < MIN_DEPLOYER_WEI)
    throw new Error(
      `budget: ${label} could leave the deployer at ${formatEther(bal - worst)} ETH, below the ${formatEther(MIN_DEPLOYER_WEI)} ETH reserve (balance ${formatEther(bal)})`,
    );
  return { balance: bal, worst };
}

// ---------------------------------------------------------------- tx helper with a gas log in the state file

export type SendOpts = { gas?: bigint; value?: bigint };

export async function sendLogged(
  net: Network,
  s: UniState,
  account: Account,
  step: string,
  send: () => Promise<Hex>,
): Promise<TransactionReceipt> {
  const { pub } = clients(net);
  const hash = await send();
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`${step} reverted: ${hash}`);
  s.steps.push({
    step,
    from: account.address,
    tx: hash,
    gasUsed: r.gasUsed.toString(),
    gasPrice: r.effectiveGasPrice.toString(),
    costWei: (r.gasUsed * r.effectiveGasPrice).toString(),
    at: new Date().toISOString(),
  });
  saveState(net, s);
  console.log(`  ${step.padEnd(28)} gas ${r.gasUsed.toString().padStart(8)}  ${hash}`);
  return r;
}

/** Explicit gas limit: the estimate × 1.5, never below `floor` (spec gotcha: never rely on an auto-estimate alone for
 *  v4 setup calls). */
export async function gasLimit(pub: PublicClient, req: Parameters<PublicClient["estimateGas"]>[0], floor: bigint): Promise<bigint> {
  const est = await pub.estimateGas(req);
  const g = (est * 3n) / 2n;
  return g > floor ? g : floor;
}
