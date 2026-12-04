# Security review: the Uniswap refund layer

Scope: the opt-in conversion of Bellwether USDC refunds into ETH through our own Uniswap v4 pool, as built in commit `0e534d2` from [docs/spec/uniswap-refunds.md](../spec/uniswap-refunds.md). That covers `packages/contracts/src/uniswap/BellwetherRefundConverter.sol` and the buyer kit in `packages/uniswap` (`pool.ts`, `signer.ts`, `convert-refunds.ts`). The vaults, the keeper, the facilitator, the seller and the x402 path are out of scope and were not changed.

Six findings came in, each with a proof of concept. All six were reproduced on an anvil fork of Arbitrum Sepolia (block 334,839,489) or, for the signer, with the reviewer's mocked-chain vitest. All six are fixed, and each fix has a regression test that fails on the pre-fix source and passes after.

**Note (added later): the layer was deployed after this review, at about 02:05 UTC on 4 Dec, with the fixes below; see [docs/uniswap-demo.md](../uniswap-demo.md).** At the time of the review, nothing in this layer was live yet, so no deployed contract carries these bugs. Pool id `0xad77…7754` was still uninitialized on Arbitrum Sepolia at 01:55 UTC on 4 Dec (StateView `getSlot0` returned 0). This pass sent nothing to a real network. The only network calls were read-only (`getSlot0`, the deployer's balance, one NodeInterface `gasEstimateL1Component` call). The deployer still holds 0.014622 ETH on Arbitrum Sepolia, above the 0.009 ETH reserve.

## Summary

| Id | Sev | Finding | Status | Fix | Regression tests |
|---|---|---|---|---|---|
| U-1 | medium | A free price push above the seeded range turned every conversion into a `PartialFill` fallback, while the Quoter still quoted normally | Confirmed, fixed | Contract: for an order with a floor (`minOut > 0`), the price limit is the price implied by `minOut`, no longer tied to the current tick. An out-of-gas swap reverts instead of falling back. Relayer: chooses gas by simulating at the exact limit. | `test_review_U1_freePricePush_ordersStillConvert`, `test_review_U1_farPush_outOfGas_isSkippedNotBurned` (fork); `test_priceLimit_withFloor_ignoresPushedPrice`, `test_outOfGasInSwap_revertsNotFallback` (unit) |
| U-2 | medium | `pool.ts` minted the 0.001 WETH seed at an attacker's price when the public pool id was already initialized | Confirmed, fixed | The range comes from the Chainlink tick (`top = min(Chainlink tick, pool tick)`). The script refuses a pool more than 100 ticks from Chainlink, and checks again right before the mint. | `test/seed.test.ts` (3 tests); `RefundConverterSeedForkTest` (2 fork tests) |
| U-3 | low | Calling `convert` from inside your own `PoolManager.unlock` forced the fallback and burned the buyer's authorization, whatever the gas | Confirmed, fixed | `convert` reverts `PoolManagerUnlocked` when the PoolManager is already unlocked (`TransientStateLibrary.isUnlocked`). | `test_revert_insideCallersUnlock_authorizationUnused` (unit), `test_review_U3_convertInsideUnlock_reverts` (fork) |
| U-4 | medium | A one-order relayer chunk had about 8.6k gas of headroom for Arbitrum's L1 poster gas | Confirmed, fixed | Execution gas starts at 350k × n + 300k and doubles until a simulation at exactly that limit matches the 30M-gas outcome. Then 1.5 × the NodeInterface L1 estimate is added. `estimateGas` is no longer used. A chunk that would only skip is not sent. | `test/relay.test.ts` (4 gas tests); `test_review_U4_singleOrderChunk_gasRule` (fork) |
| U-5 | low | The signer's `skip:pending` checked only the first order for a sale, so every rerun after a fallback signed one more live order | Confirmed, fixed | Signer: every unexpired order for the sale is checked, and a sale counts once in the batch margin. Relayer: one order per sale per run, and each order is matched to its own event in batch order. | `test/signer-pending.test.ts`; `test/relay.test.ts` (3 matching tests) |
| U-6 | low | `RefundConverted` and the status row said native ETH when the buyer was paid WETH | Confirmed, fixed | The event names the asset actually paid. The relayer reads `assetOut` from the event. | `test_convert_buyerRejectsETH_getsWETH` (unit, now checks the event), `test_review_U6_rejectEth_eventNamesWeth` (fork) |

## Findings

### U-1: A free price push blocked every conversion (medium): confirmed, fixed

**Reproduced.** The reviewer's PoC passed on the fork, as described. A 1-wei oneForZero swap moved the tick from 202,537 to 214,537 and cost 0 USDC and 0 WETH. The V4Quoter returned 9,990,539,292,614 wei both before and after the push. Three orders signed at `quote × 0.99` each emitted `ConversionFellBack(PartialFill)`, and their authorizations were then used. The cause was the builder's deviation from the spec. The limit was `max(minOut price, tick − MAX_TICK_MOVE)`, which follows the current tick. After a push of more than 10,000 ticks, that limit sat above every unit of liquidity.

**Fix** (`BellwetherRefundConverter.priceLimit`, `convert`):
- An order with a floor (`minOut > 0`; the signer always signs `quote × 0.99`) now uses only the price its `minOut` implies. That limit does not depend on the current price. After a push, the first swap travels back down through the empty ticks at no token cost and fills at the seeded price. The scan costs gas: on the fork, a batch of 3 after a 12,000-tick push used 1,193,670 gas, within the relayer's 1,350,000. One order after a 60,000-tick push used 1,083,233.
- `MAX_TICK_MOVE` now applies only to `minOut == 0` orders, where it still bounds the scan.
- A swap that runs out of gas leaves empty revert data. `convert` now treats that as a revert (`LowGas`), not a fallback. A push too far for the gas given therefore leaves the order unused (state (c), `OrderSkipped` in a batch), and it converts later with more gas. Before the fix, its authorization was burned. With 650k gas after a 60,000-tick push, the order is skipped and its authorization stays unused. With 8M gas it converts.
- Relayer: see U-4. It simulates each chunk at exactly the gas limit it will send, raises the limit up to `--max-gas` (8M by default) until the outcome matches the 30M-gas simulation, and does not send a chunk it cannot fund. It also logs how far the pool tick sits above the seeded range.

**What remains:**
- Pushing the price is still free; there is no wide or two-sided guard position. Wei-level liquidity cannot make a push expensive, and a guard would cost deployer ETH under the 0.009 ETH reserve.
- The effect of a push is now relayer gas on the first conversion, never a burned authorization.
- A push too far for `--max-gas` stops the relayer. The fix is to relay once with more gas (the block limit is 32M), or to swap the price back down.
- A floored order with a dust `minOut` (for example 1 wei) on a drained pool now scans toward its far-away limit and runs out of gas. It reverts (state (c)) instead of falling back. The signer never signs such an order.
- The signer still quotes with the V4Quoter, which takes no price limit. With the new limit, the contract fills exactly what the Quoter quotes whenever gas suffices, and the relayer's exact-gas simulation covers the gas side.

### U-2: `pool.ts` seeded at an attacker's price (medium): confirmed, fixed

**Reproduced.** The reviewer's PoC passed. Mallory initialized the pool at 10 USDC/ETH. The `pool.ts` mint then took its range from slot0, paid 0 USDC and passed the `usdcPaid == 0` check. Mallory then took 999,999,999,995,658 wei of WETH for 10,259 raw USDC.

**Fix** (`pool.ts`, `src/price.ts`):
- `getTickAtSqrtPrice` and `seedRange(chainlinkTick, poolTick, range, maxDrift)` compute the range from the Chainlink tick. The top is `min(Chainlink tick, pool tick)`, so the range is always at or below the price and holds only WETH.
- When the pool is more than `--max-drift-ticks` (default 100, about 1%) from Chainlink, `seedRange` throws instead of warning. `pool.ts` checks once when it builds the mint and again right before it sends it.

The range is fixed in the mint and `amount0Max` is 0, so a price moved between that check and the mint does no harm. If the price moved up, the WETH is still sold only at range prices, near Chainlink. On the fork, a pool initialized at 10 USDC/ETH and then seeded this way sold 0.02 USDC worth of WETH at 12,487,716,223,114 wei, against 12,493,592,501,401 wei implied by Chainlink. If the price moved down into or below the range, the mint reverts (tested).

**What remains:**
- Initialize and mint are still two transactions; an atomic `multicall([initializePool, modifyLiquidities])` was not built.
- Because the empty pool's price can be moved for free, someone can block the seeding: `pool.ts` refuses to mint until the price is back near Chainlink.
- If someone initializes this exact pool id far from Chainlink before we do, the pool cannot be used. The fix would be a different pool key (for example another fee), which changes the pool id in the spec, the config and the converter's immutables.

### U-3: Forced fallback from inside the caller's own unlock (low): confirmed, fixed

**Reproduced.** The reviewer's PoC passed. An `UnlockGriefer` that called `convert` with 2M gas from inside `PoolManager.unlock` got fallback reason `0x5090d6c6` (`AlreadyUnlocked()`). The buyer kept its 16,000 USDC, but its authorization was used.

**Fix:** after the `MIN_GAS` check, `convert` reverts `PoolManagerUnlocked` when `poolManager.isUnlocked()` is true. This is an `exttload` of v4's `IS_UNLOCKED_SLOT` through v4-core's `TransientStateLibrary`. The authorization stays unused, and the same order converts when relayed normally (tested on the mock and on the fork). The out-of-gas rule from U-1 also covers a caller that picks just enough gas to fail the swap while still paying for the catch block. The spec's §6 claim, that a third party cannot force the fallback path, now holds for both routes.

### U-4: One-order relayer chunks had about 8.6k gas for L1 poster gas (medium): confirmed, fixed

**Reproduced.** The reviewer's GasFloor test passed with the same numbers:
- A cold 1-order `convertBatch` needs 453,906 call gas, or 478,806 as a tx before poster gas.
- The old 500k limit (`max(estimate × 1.25, 350k × n + 150k)`; the estimate is tiny because `convertBatch` never reverts) converted with 12,624 poster gas but skipped the order `LowGas` (`0x4a48966d`) with 25,000.
- At 60k call gas the batch still "succeeds", with every order skipped.

A read-only NodeInterface call on 4 Dec returned 8,619 L1 gas even for an empty payload, so the margin is real.

**Fix** (`src/relay.ts`, `convert-refunds.ts`):
- The relayer decodes `(nConverted, nFellBack, nSkipped)` from the 30M-gas simulation.
- It starts execution gas at `350k × n + 300k`, so 650k for one order, and doubles the limit, up to `--max-gas`, until an `eth_call` at exactly that limit returns the same counts.
- It adds 1.5 × `NodeInterface.gasEstimateL1Component` for the exact calldata on a real network. anvil has no NodeInterface, so nothing is added on a fork.
- It drops `estimateGas`, and it does not send a chunk in which every order would be skipped.

On the fork, a cold one-order chunk under the new rule converts even after a 60,000-gas poster charge, about 5 × the 12,624 the reviewer measured on 4 Dec. In the rehearsal, the HD 3005 fallback chunk was sent with 650,000 and the 10-order chunk with 3,800,000. Each was simulated at that exact limit first.

**Not yet exercised:** the real-network branch (the NodeInterface addition). It runs only when the relayer runs live.

### U-5: Duplicate orders after a fallback (low): confirmed, fixed

**Reproduced.** The reviewer's vitest passed. Run 3 returned `sign`, and the file ended with 3 orders and 2 unused authorizations for one refund.

**Fix:**
- `signOrders` builds a map of pending orders: every unexpired, unused order in the file for this vault and converter, with each sale counted once. `skip:pending` reads that map, and the batch-margin `cumIn` sums it, so a used order no longer inflates later quotes.
- `convert-refunds` keeps one live order per sale per run; the others read `skip:duplicate`.
- It matches each order to its own event with a cursor over the converter's logs in batch order (`matchBatchEvents`), so two orders for one sale can no longer both read `converted`, and events caused by a re-entrant payee are passed over.

`test/signer-pending.test.ts` fails on the old signer (`expected 'sign' to be 'skip:pending'`) and passes now.

### U-6: The event said ETH when the buyer was paid WETH (low): confirmed, fixed

**Reproduced.** The reviewer's EventAsset test passed. With a buyer that rejects ETH, `RefundConverted.assetOut` was `0x0` while the buyer's WETH balance rose by 9,990,539,292,614 wei.

**Fix:** `convert` emits the asset actually paid. It keeps a local `paid`, which is set to WETH9 in the re-wrap branch. `convert-refunds` sets the row's `assetOut` from the event, not from the order. Nothing else reads the event yet; the dashboard part of the spec is not built.

## Checks run after the fixes (4 Dec, about 01:45-02:00 UTC)

- **`forge test` in `packages/contracts`:** 165 passed, 0 failed. The 39 fork tests skip without `FORK_RPC_URL`.
  - The converter unit suite now has 40 tests: 3 are new, and 2 were tightened (the price-limit test and the reject-ETH test now checks the event).
- **`FORK_RPC_URL=<anvil fork> forge test --match-path 'test/uniswap/*.fork.t.sol'`:** 39 passed.
  - `RefundConverterForkTest`: 16. `test_fork_poolOutOfRange_partialFill_fallsBack` was rewritten for the new limit:
    - a floored order on a drained pool now falls back with `PriceLimitAlreadyExceeded` (137,735 gas);
    - a `minOut == 0` order still falls back with `PartialFill` after a bounded scan (329,431 gas);
    - its tick assertion now accepts the boundary tick or the one below it, since the old exact value was off by one at today's price.
  - `RefundConverterReviewForkTest`: 21, which are the 16 base tests inherited plus 5 new ones.
  - `RefundConverterSeedForkTest`: 2.
- **Fails before:** the new tests were run against the pre-fix converter, with only the new `PoolManagerUnlocked` error declaration added so the files compile.
  - All 4 contract-dependent fork tests failed (U-1 ×2, U-3, U-6), and all 5 new or tightened unit tests failed.
  - The U-4 fork test and the U-2 fork tests do not depend on the contract. They cover the relayer's gas rule and `pool.ts`'s range rule, so they pass either way. Their TypeScript counterparts are the regression tests for those scripts.
  - The new signer test fails on the old `signer.ts`.
- **`forge build --sizes`:** the converter runtime is 8,450 bytes (it was 8,402). BellwetherVault is unchanged at 24,501 bytes. `forge lint` on the converter is clean.
- **`packages/uniswap`:** `vitest run` passes 39 tests (it was 28): 1 signer, 3 seed and 7 relayer tests are new. `tsc --noEmit` passes.
- **`abi/BellwetherRefundConverter.json`** was refreshed from the forge artifact, the same as `deploy.ts --refresh-abi`.
- **Fork rehearsal** (`scripts/rehearse-fork.sh`, Arbitrum Sepolia fork block 334,841,481, Sepolia fork 12,266,663): passed end to end, log in `packages/uniswap/state/rehearsal-fork.log`.
  - `pool.ts` minted `[202,043, 202,543]` from the Chainlink tick, paying 0 USDC.
  - 10 orders converted in one chunk (1,812,328 gas, limit 3,800,000), and the HD 3005 demo order fell back in its own one-order chunk (161,738 gas, limit 650,000).
  - The converter ended holding nothing, and a rerun of the signer read `skip:already` for all ten.
