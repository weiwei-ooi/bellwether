// Deploy BellwetherRefundConverter(PoolManager, USDC, WETH9, 100, 1) and fund the relayer's gas-only key.
// Idempotent: a converter recorded in state/<network>.json with code on chain is reused.
//
//   tsx scripts/deploy.ts --network fork [--refresh-abi] [--fund-relayer 0.001]
//   BELLWETHER_LIVE=1 tsx scripts/deploy.ts --network arbitrumSepolia --fund-relayer 0.001
//
// --refresh-abi copies the forge artifact from packages/contracts/out into abi/ first (run `forge build` before).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeDeployData, formatEther, getAddress, parseEther, type Address, type Hex } from "viem";
import { clients } from "@bellwether/ops/lib/chain.js";
import { arg, flag, networkFromArgs } from "@bellwether/ops/lib/config.js";
import { account, ensureExtraKeys } from "@bellwether/ops/lib/keys.js";
import {
  ADDR,
  CONVERTER_ARTIFACT_FILE,
  FEE,
  POOL_ID,
  REPO_DIR,
  TICK_SPACING,
  assertAnvilIfFork,
  assertDeployerBudget,
  converterArtifact,
  gasLimit,
  loadState,
  saveState,
  sendLogged,
} from "../src/config.js";

const net = networkFromArgs();
await assertAnvilIfFork(net);
const { pub, wallet } = clients(net);

if (flag("refresh-abi")) {
  const src = join(REPO_DIR, "packages", "contracts", "out", "BellwetherRefundConverter.sol", "BellwetherRefundConverter.json");
  const j = JSON.parse(readFileSync(src, "utf8"));
  writeFileSync(
    CONVERTER_ARTIFACT_FILE,
    JSON.stringify({ abi: j.abi, bytecode: { object: j.bytecode.object }, deployedBytecode: { object: j.deployedBytecode.object } }, null, 1),
  );
  console.log(`refreshed ${CONVERTER_ARTIFACT_FILE}`);
}
const art = converterArtifact();

const added = ensureExtraKeys();
if (added.length) console.log(`appended ${added.join(", ")} to the keys file (values not shown)`);
const deployer = account("DEPLOYER_PK");
const relayer = account("REFUNDER_PK");
const s = loadState(net);
console.log(`converter on ${net.name} (${net.rpcUrl})`);
console.log(`  deployer ${deployer.address}  ${formatEther(await pub.getBalance({ address: deployer.address }))} ETH`);
console.log(`  relayer  ${relayer.address}  ${formatEther(await pub.getBalance({ address: relayer.address }))} ETH`);

// ---------------------------------------------------------------- 1. the converter
let converter: Address | undefined = s.converter?.address;
if (converter && ((await pub.getCode({ address: converter })) ?? "0x").length > 2) {
  console.log(`  already deployed: ${converter}`);
} else {
  const data = encodeDeployData({ abi: art.abi, bytecode: art.bytecode, args: [ADDR.poolManager, ADDR.usdc, ADDR.weth, FEE, TICK_SPACING] });
  const gas = await gasLimit(pub, { account: deployer, data }, 2_000_000n);
  await assertDeployerBudget(pub, deployer.address, 0n, gas, "deploy converter");
  const r = await sendLogged(net, s, deployer, "converter:deploy", () => wallet(deployer).sendTransaction({ data, gas, chain: undefined } as never));
  converter = getAddress(r.contractAddress as Address);
  const code = (await pub.getCode({ address: converter })) as Hex;
  s.converter = { address: converter, tx: r.transactionHash, block: r.blockNumber.toString(), poolId: POOL_ID, codeSize: (code.length - 2) / 2 };
  saveState(net, s);
}

// read-back: wiring and pool id
const read = (fn: string) => pub.readContract({ address: converter!, abi: art.abi, functionName: fn } as never) as Promise<unknown>;
const got = {
  poolManager: getAddress((await read("poolManager")) as Address),
  usdc: getAddress((await read("usdc")) as Address),
  weth: getAddress((await read("weth")) as Address),
  fee: Number(await read("fee")),
  tickSpacing: Number(await read("tickSpacing")),
  poolId: (await read("poolId")) as Hex,
};
if (
  got.poolManager !== getAddress(ADDR.poolManager) ||
  got.usdc !== getAddress(ADDR.usdc) ||
  got.weth !== getAddress(ADDR.weth) ||
  got.fee !== FEE ||
  got.tickSpacing !== TICK_SPACING ||
  got.poolId !== POOL_ID
)
  throw new Error(`converter wiring mismatch: ${JSON.stringify(got)}`);
console.log(`  converter ${converter}: pool ${got.poolId}, ${s.converter?.codeSize} bytes`);

// ---------------------------------------------------------------- 2. the relayer's gas
const fund = arg("fund-relayer");
s.relayer = { ...(s.relayer ?? {}), address: relayer.address };
if (fund) {
  const want = parseEther(fund);
  const have = await pub.getBalance({ address: relayer.address });
  if (have >= want / 2n) {
    console.log(`  relayer holds ${formatEther(have)} ETH: no top-up`);
  } else {
    const value = want - have;
    await assertDeployerBudget(pub, deployer.address, value, 50_000n, "fund relayer");
    const r = await sendLogged(net, s, deployer, "relayer:fund", () =>
      wallet(deployer).sendTransaction({ to: relayer.address, value, gas: 50_000n, chain: undefined } as never),
    );
    s.relayer.fundTx = r.transactionHash;
  }
}
saveState(net, s);
console.log(`  deployer now ${formatEther(await pub.getBalance({ address: deployer.address }))} ETH`);
