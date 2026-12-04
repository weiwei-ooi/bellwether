// Create and seed the USDC/WETH9 hookless v4 pool (fee 100, tick spacing 1) at the Chainlink ETH/USD price.
// Spec: docs/spec/uniswap-refunds.md §2.4 step 0. Idempotent: an initialized pool is not re-initialized, and a mint
// recorded in state/<network>.json is not repeated (--force-mint adds another position).
//
//   tsx scripts/pool.ts --network fork               # FORK_RPC_URL=http://127.0.0.1:86xx (an anvil fork)
//   BELLWETHER_LIVE=1 tsx scripts/pool.ts --network arbitrumSepolia
//
// Options: --weth 0.001 (seed amount), --range 500 (ticks below the price), --allow-stale (Chainlink older than 1 h),
// --max-drift-ticks 100 (refuse to mint when the pool is further than this from Chainlink, about 1%).
// The range comes from Chainlink, not from the pool's slot0: the pool id is public, so anyone can initialize it first at
// any price, or move the price of the still-empty pool for free between our initialize and our mint.
// Every call carries an explicit gas limit (estimate × 1.5 with a floor): PositionManager.initializePool's try/catch
// swallowed an out-of-gas under an auto-estimate on the fork, so this calls PoolManager.initialize directly.
import { encodeAbiParameters, encodeFunctionData, parseEther, parseEventLogs, formatEther, type Hex } from "viem";
import { clients } from "@bellwether/ops/lib/chain.js";
import { arg, flag, networkFromArgs } from "@bellwether/ops/lib/config.js";
import { account } from "@bellwether/ops/lib/keys.js";
import {
  ADDR,
  POOL_ID,
  POOL_KEY,
  assertAnvilIfFork,
  assertDeployerBudget,
  chainlinkAbi,
  gasLimit,
  loadState,
  permit2Abi,
  poolKeyComponents,
  poolManagerAbi,
  positionManagerAbi,
  saveState,
  sendLogged,
  stateViewAbi,
  usdc3009Abi,
  wethAbi,
} from "../src/config.js";
import { getSqrtPriceAtTick, getTickAtSqrtPrice, liquidityForAmount1, priceFromSqrt, seedRange, sqrtPriceFromChainlink } from "../src/price.js";

const net = networkFromArgs();
await assertAnvilIfFork(net);
const { pub, wallet } = clients(net);
const deployer = account("DEPLOYER_PK");
const w = wallet(deployer);
const s = loadState(net);
const seedWeth = parseEther(arg("weth") ?? "0.001");
const range = Number(arg("range") ?? "500");
const maxDriftTicks = Number(arg("max-drift-ticks") ?? "100");

console.log(`pool on ${net.name} (${net.rpcUrl}), id ${POOL_ID}`);
console.log(`  deployer ${deployer.address}  ${formatEther(await pub.getBalance({ address: deployer.address }))} ETH`);

// ---------------------------------------------------------------- 1. Chainlink
const block = await pub.getBlockNumber();
const [roundId, answer, , updatedAt] = await pub.readContract({ address: ADDR.chainlinkEthUsd, abi: chainlinkAbi, functionName: "latestRoundData" });
const now = (await pub.getBlock()).timestamp;
const age = Number(now - updatedAt);
console.log(`  Chainlink ETH/USD ${(Number(answer) / 1e8).toFixed(2)} (round ${roundId}, ${age} s old, block ${block})`);
if (age > 3600 && !flag("allow-stale")) throw new Error(`Chainlink answer is ${age} s old; pass --allow-stale to seed anyway`);
const clTick = getTickAtSqrtPrice(sqrtPriceFromChainlink(answer));

// ---------------------------------------------------------------- 2. initialize (directly on the PoolManager)
let [sqrtP, tick] = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] });
s.pool ??= { poolId: POOL_ID, key: POOL_KEY };
if (sqrtP === 0n) {
  const target = sqrtPriceFromChainlink(answer);
  const data = encodeFunctionData({ abi: poolManagerAbi, functionName: "initialize", args: [POOL_KEY, target] });
  const gas = await gasLimit(pub, { account: deployer, to: ADDR.poolManager, data }, 300_000n);
  await assertDeployerBudget(pub, deployer.address, 0n, gas, "initialize");
  const r = await sendLogged(net, s, deployer, "pool:initialize", () => w.sendTransaction({ to: ADDR.poolManager, data, gas, chain: undefined }));
  [sqrtP, tick] = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] });
  if (sqrtP !== target) throw new Error(`initialized at ${sqrtP}, expected ${target}`);
  s.pool.initialize = {
    tx: r.transactionHash,
    sqrtPriceX96: sqrtP.toString(),
    tick,
    chainlink: { roundId: roundId.toString(), answer: answer.toString(), updatedAt: updatedAt.toString(), block: block.toString() },
  };
  saveState(net, s);
} else {
  const px = priceFromSqrt(sqrtP);
  const drift = Math.abs(px / (Number(answer) / 1e8) - 1);
  console.log(`  already initialized: tick ${tick} (Chainlink ${clTick}), ${px.toFixed(2)} USDC/ETH (${(drift * 100).toFixed(2)}% from Chainlink)`);
  if (Math.abs(tick - clTick) > maxDriftTicks)
    console.log(`  WARNING: the pool is more than ${maxDriftTicks} ticks from Chainlink: no mint will be made here, and the signer refuses quotes >5% off (skip:price)`);
  s.pool.initialize ??= {
    already: true,
    sqrtPriceX96: sqrtP.toString(),
    tick,
    chainlink: { roundId: roundId.toString(), answer: answer.toString(), updatedAt: updatedAt.toString(), block: block.toString() },
  };
  saveState(net, s);
}

// ---------------------------------------------------------------- 3. single-sided WETH9 position [tick − range, tick]
if (s.pool.mint && !flag("force-mint")) {
  console.log(`  mint already recorded: ${s.pool.mint.tx} (token ${s.pool.mint.tokenId}); --force-mint adds another`);
} else {
  // Re-read the price right before the mint and take the range from Chainlink (throws when the pool is too far off).
  [, tick] = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] });
  // at or below both prices: the range holds only WETH9 (currency1), so it costs 0 USDC and sells only near Chainlink
  const { tickLower, tickUpper } = seedRange(clTick, tick, range, maxDriftTicks);
  const L = liquidityForAmount1(seedWeth, getSqrtPriceAtTick(tickLower), getSqrtPriceAtTick(tickUpper));
  console.log(`  mint [${tickLower}, ${tickUpper}] L=${L} with ${formatEther(seedWeth)} WETH9`);

  const wethBal = await pub.readContract({ address: ADDR.weth, abi: wethAbi, functionName: "balanceOf", args: [deployer.address] });
  if (wethBal < seedWeth) {
    const value = seedWeth - wethBal;
    const data = encodeFunctionData({ abi: wethAbi, functionName: "deposit" });
    const gas = await gasLimit(pub, { account: deployer, to: ADDR.weth, data, value }, 100_000n);
    await assertDeployerBudget(pub, deployer.address, value, gas + 1_500_000n, "WETH9 deposit + mint");
    await sendLogged(net, s, deployer, "pool:weth-deposit", () => w.sendTransaction({ to: ADDR.weth, data, value, gas, chain: undefined }));
  }
  const a1 = await pub.readContract({ address: ADDR.weth, abi: wethAbi, functionName: "allowance", args: [deployer.address, ADDR.permit2] });
  if (a1 < seedWeth) {
    const data = encodeFunctionData({ abi: wethAbi, functionName: "approve", args: [ADDR.permit2, seedWeth] });
    const gas = await gasLimit(pub, { account: deployer, to: ADDR.weth, data }, 100_000n);
    await assertDeployerBudget(pub, deployer.address, 0n, gas, "WETH9 approve");
    await sendLogged(net, s, deployer, "pool:weth-approve-permit2", () => w.sendTransaction({ to: ADDR.weth, data, gas, chain: undefined }));
  }
  const nowTs = (await pub.getBlock()).timestamp;
  const [p2amt, p2exp] = await pub.readContract({
    address: ADDR.permit2,
    abi: permit2Abi,
    functionName: "allowance",
    args: [deployer.address, ADDR.weth, ADDR.positionManager],
  });
  if (p2amt < seedWeth || BigInt(p2exp) < nowTs + 600n) {
    const data = encodeFunctionData({
      abi: permit2Abi,
      functionName: "approve",
      args: [ADDR.weth, ADDR.positionManager, seedWeth, Number(nowTs + 3600n)],
    });
    const gas = await gasLimit(pub, { account: deployer, to: ADDR.permit2, data }, 100_000n);
    await assertDeployerBudget(pub, deployer.address, 0n, gas, "Permit2 approve");
    await sendLogged(net, s, deployer, "pool:permit2-approve", () => w.sendTransaction({ to: ADDR.permit2, data, gas, chain: undefined }));
  }

  // once more right before the mint (the approvals took a few blocks): refuse a pool that moved off Chainlink meanwhile
  const [, tickNow] = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] });
  seedRange(clTick, tickNow, range, maxDriftTicks);

  // MINT_POSITION (0x02) + SETTLE_PAIR (0x0d)
  const mintParams = encodeAbiParameters(
    [
      { type: "tuple", components: poolKeyComponents },
      { type: "int24" },
      { type: "int24" },
      { type: "uint256" },
      { type: "uint128" },
      { type: "uint128" },
      { type: "address" },
      { type: "bytes" },
    ],
    [POOL_KEY, tickLower, tickUpper, L, 0n, seedWeth, deployer.address, "0x"],
  );
  const settleParams = encodeAbiParameters([{ type: "address" }, { type: "address" }], [ADDR.usdc, ADDR.weth]);
  const unlockData = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], ["0x020d", [mintParams, settleParams]]);
  const deadline = (await pub.getBlock()).timestamp + 600n;
  const data = encodeFunctionData({ abi: positionManagerAbi, functionName: "modifyLiquidities", args: [unlockData, deadline] });
  const gas = await gasLimit(pub, { account: deployer, to: ADDR.positionManager, data }, 1_000_000n);
  await assertDeployerBudget(pub, deployer.address, 0n, gas, "mint");
  const pmUsdc0 = await pub.readContract({ address: ADDR.usdc, abi: usdc3009Abi, functionName: "balanceOf", args: [ADDR.poolManager] });
  const r = await sendLogged(net, s, deployer, "pool:mint", () => w.sendTransaction({ to: ADDR.positionManager, data, gas, chain: undefined }));
  const pmUsdc1 = await pub.readContract({ address: ADDR.usdc, abi: usdc3009Abi, functionName: "balanceOf", args: [ADDR.poolManager] });
  const [nft] = parseEventLogs({ abi: positionManagerAbi, logs: r.logs, eventName: "Transfer" }).filter(
    (l) => l.address.toLowerCase() === ADDR.positionManager.toLowerCase() && l.args.to === deployer.address,
  );
  if (!nft) throw new Error("no LP NFT Transfer in the mint receipt");
  s.pool.mint = {
    tx: r.transactionHash as Hex,
    tokenId: nft.args.id.toString(),
    owner: deployer.address,
    tickLower,
    tickUpper,
    liquidity: L.toString(),
    weth: seedWeth.toString(),
    usdcPaid: (pmUsdc1 - pmUsdc0).toString(),
  };
  saveState(net, s);
  if (pmUsdc1 !== pmUsdc0) throw new Error(`the mint paid ${pmUsdc1 - pmUsdc0} USDC; expected 0`);
}

// ---------------------------------------------------------------- 4. read back
[sqrtP, tick] = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] });
const liq = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [POOL_ID] });
s.pool.readBack = { sqrtPriceX96: sqrtP.toString(), tick, liquidity: liq.toString(), priceUsdcPerEth: priceFromSqrt(sqrtP), at: new Date().toISOString() };
saveState(net, s);
console.log(`  pool: tick ${tick}, ${priceFromSqrt(sqrtP).toFixed(2)} USDC/ETH, active liquidity ${liq} (0 until the first swap enters the range)`);
console.log(`  LP NFT ${s.pool.mint?.tokenId} owned by ${s.pool.mint?.owner}`);
console.log(`  deployer now ${formatEther(await pub.getBalance({ address: deployer.address }))} ETH`);
