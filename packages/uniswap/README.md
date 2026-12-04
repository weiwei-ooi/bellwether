# @bellwether/uniswap: refunds taken in ETH

Spec: [docs/spec/uniswap-refunds.md](../../docs/spec/uniswap-refunds.md). A buyer refunded in USDC by a Bellwether vault can take that refund in native ETH (or WETH) instead. It signs one gasless EIP-3009 `ReceiveWithAuthorization`; a relayer submits it; [`BellwetherRefundConverter`](../contracts/src/uniswap/BellwetherRefundConverter.sol) swaps exactly that refund through our hookless Uniswap v4 USDC/WETH pool (fee 100, tick spacing 1, pool id `0xad7714fb…7754`) and pays the buyer. The vaults do not change: the refund always lands in USDC first, and if the swap fails for any reason the USDC goes back to the buyer in the same transaction.

Live on Arbitrum Sepolia since 4 Dec 2026 ~02:05 UTC: converter [`0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3`](https://sepolia.arbiscan.io/address/0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3), pool initialized at Chainlink 1,597.90 and seeded with 0.001 WETH (LP NFT 855), 10 class C refunds converted to ETH (5 HD buyers and the watchdog's 5, the watchdog's preference read from `watchdog.bellwether.eth` on Sepolia) and 1 deliberate fallback. Every tx, the effective prices against Chainlink and the ETH spent are in [docs/uniswap-demo.md](../../docs/uniswap-demo.md); the raw record is `state/arbitrumSepolia.json`. The fork rehearsal below came first.

## Contract

`packages/contracts/src/uniswap/BellwetherRefundConverter.sol` (Solidity 0.8.30, v4-core 1.0.2 types, OpenZeppelin 5.4). No owner, no admin, no standing allowances, no funds held between transactions.

- `orderNonce(order)` = `keccak256(abi.encode(block.chainid, converter, order))`. It is the EIP-3009 nonce, so the signature commits to the vault, sale, buyer, output asset, minimum output and validity window. `receiveWithAuthorization` requires `msg.sender == to`, so only the converter can consume it.
- `refundOf(vault, buyer, saleNonce)` recomputes the refund from vault state (`saleOf` → `epochView` → `salesPage`, `amount × liable / decided`); 0 until `distribute` has passed the sale.
- `convert(order, sig)`: checks, `gasleft() ≥ 400k`, refuses a caller already inside a PoolManager unlock (`PoolManagerUnlocked`), pulls exactly the refund, `try this.swapExactIn(...)`; on success pays ETH (or WETH, or WETH when the buyer rejects ETH) and marks the sale converted, and `RefundConverted` names the asset actually paid; on catch returns the USDC and emits `ConversionFellBack(reason)`, except an out-of-gas swap (empty revert data), which reverts the whole convert so the authorization stays unused.
- `priceLimit(amountIn, minOut)`: the swap's price limit is the price implied by the signed `minOut`, independent of the pool's current price, so a price pushed far above the seeded range (free while that region is empty) is swapped back down and the order still fills; only an order with `minOut == 0` uses `MAX_TICK_MOVE` (10,000 ticks below the current price) to bound its scan.
- `unlockCallback`: `PoolManager.swap` (exact in, zeroForOne), `PartialFill` / `Slippage` checks, `sync`, USDC transfer, `settle`, `take`.
- `convertBatch(orders, sigs)`: `try this.convert(...)` per order; a reverting order emits `OrderSkipped` and the batch continues.

## Scripts

All take `--network fork|arbitrumSepolia` (the ops convention: a real network needs `BELLWETHER_LIVE=1`, `--network fork` refuses an RPC that is not anvil). Keys come only from `packages/ops/lib/keys.ts`; the relayer is a new gas-only `REFUNDER_PK` created by `ensureExtraKeys()`. Every deployer-paid step first checks that the deployer keeps at least 0.009 ETH (`UNISWAP_MIN_DEPLOYER_WEI`).

| script | what it does |
|---|---|
| `scripts/deploy.ts [--refresh-abi] [--fund-relayer 0.001]` | deploys the converter from the pinned artifact in `abi/`, checks its wiring and pool id, funds the relayer |
| `scripts/pool.ts [--weth 0.001] [--range 500] [--max-drift-ticks 100]` | reads Chainlink ETH/USD, `PoolManager.initialize` at `sqrt((1e20 << 128) / answer) << 32` (direct, explicit gas limit), WETH deposit, Permit2 approvals for exactly the seed, `modifyLiquidities(MINT_POSITION, SETTLE_PAIR)` on `[top − 500, top]` with `top = min(Chainlink tick, pool tick)` (WETH only, 0 USDC, `amount0Max` 0). Refuses to mint when the pool is more than 100 ticks (about 1%) from Chainlink, checked again right before the mint: the pool id is public, so someone may have initialized it first or moved its empty price. Idempotent |
| `scripts/sign-order.ts --vault A --epoch 1 --index-range 3000-3004 [--named WATCHDOG_PK]` | buyer kit: preference from the buyer's ENS name (ENSIP-31 `payment-preference`, forward-checked against its ENSIP-11 address on 421614), else `config/refund-prefs.json`, else keep USDC; skips `zero / already / owed / spent / quote / price / pending`; quotes each order at the margin of the batch with the v4 Quoter; refuses a quote more than 5% worse than Chainlink; `minOut = quote × 0.99`; signs and writes `state/orders/<network>-<vault>-<epoch>.jsonl` |
| `scripts/convert-refunds.ts --vault A --epoch 1 [--max-gas 8000000]` | relayer: drops expired / used / converted / foreign orders and keeps one order per sale, simulates each chunk of 10 with 30M gas and decodes `(converted, fellBack, skipped)`, then takes the smallest execution gas from `350k × n + 300k` up (doubling, at most `--max-gas`) whose own simulation gives the same outcome, adds 1.5 × the NodeInterface L1 poster gas, and sends `convertBatch` (a chunk that would only skip is not sent). Writes `state/refunder-status-<network>.json` with output, the asset actually paid, effective price and Chainlink per order, matching each order to its own event in batch order |
| `scripts/ens-watchdog.ts --network fork|sepolia` | registers `watchdog.bellwether.eth` (Sepolia ENSv2) with its own PermissionedResolver, owner = the watchdog, ENSIP-11 address on 421614, ENSIP-31 preference `[ETH@421614, USDC@421614]`, and the watchdog's own setter role for the preference. Live on Sepolia (`state/ens-watchdog-sepolia.json`) |
| `scripts/balances.ts` | read-only USDC / ETH / WETH of buyers and of the converter |
| `scripts/rehearse-fork.sh` | the whole thing on two anvil forks (Arbitrum Sepolia and Sepolia) |

State: `state/<network>.json` (converter, pool, initialize and mint, a gas row per tx), `state/ens-watchdog-<network>.json`, `state/refunder-status-<network>.json`. Signed orders (`state/orders/`) are bearer authorizations until they expire, so they are not committed.

## Tests

```sh
(cd packages/contracts && forge test --match-path 'test/uniswap/*')                       # unit tests (mocks); fork tests skip
(cd packages/contracts && FORK_RPC_URL=https://sepolia-rollup.arbitrum.io/rpc forge test --match-path 'test/uniswap/*.fork.t.sol' -vv)  # incl. the review regressions
# Note (final audit): this FORK_RPC_URL is forge's, set only for that one command. Never export it: the TypeScript `--network fork` reads the same variable and now refuses any RPC that is not a local anvil.
pnpm --filter @bellwether/uniswap test                                                     # order hash and digest vectors (shared with Solidity), price math, plan, ENSIP-31, seed range, relayer gas and event matching, signer resume
bash packages/uniswap/scripts/rehearse-fork.sh                                             # end to end on forks (needs the key files)
```

Security review of this layer: [docs/security/uniswap-review.md](../../docs/security/uniswap-review.md).

## Fork rehearsal, 4 Dec 2026 ~01:58 UTC, after the security review (`state/rehearsal-fork.log`)

Arbitrum Sepolia fork at block 334,841,481; Sepolia fork at 12,266,663. Gas is L2 execution gas on anvil; a live Arbitrum tx adds the L1 data component, which the relayer now adds to its gas limit from NodeInterface (the converter deploy estimated at 2,249,916 gas live against 1,871,092 on the fork before the review).

| step | gas |
|---|---|
| ENS: PermissionedResolver for watchdog.bellwether.eth | 178,262 |
| ENS: watchdog setter role for payment-preference | 87,568 |
| ENS: subname | 125,420 |
| ENS: records (address, ENSIP-31 preference, description) | 371,899 |
| converter deploy (8,450 bytes runtime) | 1,881,710 |
| relayer funding (0.001 ETH) | 21,000 |
| `PoolManager.initialize` at Chainlink 1,599.88 | 51,908 |
| WETH deposit / approve Permit2 / Permit2 approve | 58,051 / 53,456 / 47,626 |
| mint `[202,043, 202,543]` (range from the Chainlink tick, at and below the price), 0.001 WETH, L = 1.62e12, 0 USDC paid, LP NFT to the deployer | 353,235 |
| `convertBatch`, 10 orders (5 HD class C buyers + the watchdog's 5, all to ETH), limit 3,800,000 | 1,812,328 (~181k per order) |
| `convertBatch`, 1 order with an unreachable minOut (falls back), limit 650,000 | 161,738 |

Each HD buyer went from 0.016 USDC and 0 ETH to 0 USDC and ~9.98e12 wei; the watchdog's five refunds (preference read from its ENS name on the Sepolia fork) gave 7.08e13 wei; HD 3005 kept its 0.016 USDC (`ConversionFellBack`, reason `PriceLimitAlreadyExceeded`); the converter held 0 USDC, 0 WETH, 0 ETH. Every chunk was simulated at its exact gas limit before sending, with the same outcome as at 30M gas. Effective prices: 1,600.55 USDC/ETH for the first order (4.2 bps worse than Chainlink 1,599.88) to 1,607.68 for the tenth (48.5 bps; each 0.016 USDC swap moves this thin pool ~5 bps). A rerun of the signer reads `skip:already` for all ten.
