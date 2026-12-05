# Uniswap developer feedback

From the Bellwether team, ETHGlobal Agentic Markets (3 to 6 Dec 2026), for the "Build with Uniswap" prize. Everything below was hit while building one feature on Arbitrum Sepolia (421614): a refunded buyer takes its USDC refund in ETH through a contract that drives the v4 PoolManager directly. What we built and where: [README.md § Uniswap](README.md#uniswap). The live run: [docs/uniswap-demo.md](docs/uniswap-demo.md).

Feedback form: submitted through the [Uniswap hackathon feedback form](https://developers.uniswap.org/hackathon-feedback) on 5 Dec 2026, summarizing this file.

## What we used

- **PoolManager from our own contract**: `unlock`, `swap` (exact input, with a price limit), `sync`, `settle`, `take`, plus `StateLibrary.getSlot0` and `TransientStateLibrary.isUnlocked` ([`BellwetherRefundConverter.sol`](packages/contracts/src/uniswap/BellwetherRefundConverter.sol)).
- **`PoolManager.initialize`**, called directly, to create our own hookless USDC/WETH9 pool (fee 100, tick spacing 1).
- **PositionManager** `modifyLiquidities` with `MINT_POSITION` + `SETTLE_PAIR`, through **Permit2**, to seed it with WETH only ([`packages/uniswap/scripts/pool.ts`](packages/uniswap/scripts/pool.ts)).
- **v4 Quoter** `quoteExactInputSingle` to price each buyer's order, and **StateView** `getSlot0` / `getLiquidity` for the dashboard.
- **v4-core 1.0.2** types imported as-is (`IPoolManager`, `IUnlockCallback`, `PoolKey`, `Currency`, `BalanceDelta`, `SwapParams`, `TickMath`).
- Read but not used in the end: `@uniswap/v4-sdk` 2.4.7 and the Universal Router (see below).

## What worked well

- **Flash accounting made the design possible.** Our converter holds no allowance and no funds between transactions. It pulls one refund, swaps it inside `unlock`, pays the PoolManager with a plain transfer plus `sync`/`settle`, and takes the WETH. Because the whole swap sits inside one external call, a `try/catch` around it gives a clean fallback: if anything in the swap reverts, the USDC goes straight back to the buyer in the same transaction. The core of it is about 30 lines (`unlockCallback`).
- **The v4-core types imported cleanly** into a Solidity 0.8.30 / Foundry project with OpenZeppelin 5.4. No vendoring or interface copies were needed.
- **The Quoter was exact.** For the first two live orders the quote matched the executed output to the wei. For later orders in the same batch we quote each order at the margin of the batch (the earlier orders move the price), and those quotes matched the executed output within 0.007%.
- **StateView made the dashboard card trivial**: two view calls give the live price, tick and active liquidity of our pool, read in the browser with no indexer.
- **The deployment addresses we used were right**: PoolManager, PositionManager, Permit2, StateView and the Quoter on Arbitrum Sepolia all matched the docs and had code.
- **Hookless pools are cheap to reason about.** We could prove every path of our contract on a fork against the real PoolManager (unit tests with a mock PoolManager, fork tests with the real one, review regressions), and a conversion costs about 180k gas per order inside a batch (our one standalone conversion used 349,500 gas, including L1).

## Docs and chain disagree on Arbitrum Sepolia

- **ReservesLens has no code.** `0x0000001b173C3bbF3984D417d8614E3eed34865B` is listed on the v4 deployments page for Arbitrum Sepolia, but `eth_getCode` returns `0x` (checked again on 4 Dec 2026).
- **The Trading API does not support Arbitrum Sepolia.** Among testnets it supports Unichain Sepolia, Base Sepolia and Ethereum Sepolia only. That was clear once we found it, but a supported-chains line on the main v4 testnet pages would have saved the search.
- **No page says which Universal Router version is deployed on which chain.** See the next section.

## SDK and Universal Router version mismatch

The single-hop swap guide passes `URVersion.V2_1_1`, whose `ExactInputSingleParams` has six fields (it adds `minHopPriceX36`). In our fork tests, the Universal Router deployed on Arbitrum Sepolia only decoded the five-field struct. With `@uniswap/v4-sdk` 2.4.7, the default `URVersion.V2_0` is what worked. The SDK has both encodings (`v4Planner.ts`), but nothing tells an integrator which one a given chain's router expects, and a wrong choice fails with a decode revert that does not name the cause. A per-chain table of router versions, or a `version()` view on the router that the SDK checks, would fix this.

## `PositionManager.initializePool` swallows failures

`initializePool` wraps `PoolManager.initialize` in a try/catch so it can sit in a multicall with a mint. On a fork, under auto-estimated gas, the inner `initialize` ran out of gas silently: the outer call succeeded, the pool stayed uninitialized, and the next `modifyLiquidities` reverted with `PoolNotInitialized` (`0x486aa307`), which points at the wrong step. We switched to calling `PoolManager.initialize` directly with an explicit gas limit. A docs warning on `initializePool` (pass explicit gas, or check `getSlot0` afterwards), or a return value the SDK checks, would help.

## Pool state on testnets

- **No usable USDC/WETH9 reference pool.** We scanned every `Initialize` log involving Circle's USDC on Arbitrum Sepolia. Every hookless v4 USDC/WETH9 pool was initialized at a meaningless price (1:1 in raw units, or the maximum price) with no liquidity. (A hookless native-ETH/USDC pool, fee 2345 and tick spacing 25, was priced about 1% from Chainlink and had liquidity; we still used our own WETH9 pool to control its seed price and keep a stranger's pool from moving our refunds.) The v3 USDC/WETH9 pools ranged from about 54% above Chainlink ETH/USD (the 0.01% pool) to about 14 times it (the 0.3% and 1% pools). So we created and seeded our own USDC/WETH9 pool at the Chainlink price. A maintained reference pool per testnet, or a docs note saying testnet pools are not priced, would save every team this scan.
- **Hooked pools are a black box.** Several USDC/WETH9 pools with liquidity use hooks we could not identify, and the Quoter reverted on one of them (hook `0x524b…60c0`). A way to tell which pools are hookless and live (a flag in the explorer, or a list) would help integrators pick safely.
- **A new pool is easy to grief, and the docs could say so.** A pool id is public before it exists, so anyone can initialize it first at any price. Once it exists, the price of an empty tick region can be moved for free, while the Quoter keeps quoting normally against the liquidity that is there. Our first contract tied its price limit to the current tick, so one free price push above our seeded range would have made every conversion fall back. We now take the limit from the buyer's signed minimum output instead, and the seed script refuses to mint when the pool is more than about 1% from Chainlink (details: [docs/security/uniswap-review.md](docs/security/uniswap-review.md), U-1 and U-2). A short "seeding a new pool safely" note (create and mint atomically, or check the price right before minting, and do not derive swap limits from `slot0` alone) would cover both.

## Smaller things

- **Import paths in v4-core 1.0.2**: `SwapParams` lives in `src/types/PoolOperation.sol`, not in `IPoolManager.sol`, where older examples and blog posts import it from. A one-line note in the v4-core changelog or the swap guide would have saved some time.
- **Error names on the fallback path.** When an order's price limit is already past the current price, the swap reverts with `PriceLimitAlreadyExceeded(uint160,uint160)`. That is correct, but it is easy to read as "slippage". Listing the swap errors with one line each ("the price limit is on the wrong side of the current price") in the docs would help anyone surfacing them to users, as our dashboard does.
- **Not Uniswap's, but worth a note in the docs**: the WETH9 address on Arbitrum Sepolia is Arbitrum's bridged aeWETH. Its `withdraw` burns and emits a `Transfer` to `0x0`, not the WETH9-style `Withdrawal` event, so a log-based check written against mainnet WETH9 finds nothing.
- **One page per chain** listing every deployed contract with its version (PoolManager, PositionManager, routers, Quoter, StateView, lenses), checked against the chain, would remove most of the issues above.
