# @bellwether/uniswap: refunds taken in ETH

Spec: [docs/spec/uniswap-refunds.md](../../docs/spec/uniswap-refunds.md). A buyer refunded in USDC by a Bellwether vault can take that refund in native ETH (or WETH) instead. It signs one gasless EIP-3009 `ReceiveWithAuthorization`; a relayer submits it; [`BellwetherRefundConverter`](../contracts/src/uniswap/BellwetherRefundConverter.sol) swaps exactly that refund through our hookless Uniswap v4 USDC/WETH pool (fee 100, tick spacing 1, pool id `0xad7714fb…7754`) and pays the buyer. The vaults do not change: the refund always lands in USDC first, and if the swap fails for any reason the USDC goes back to the buyer in the same transaction.

Nothing here is live yet. Everything below ran on anvil forks only.

## Contract

`packages/contracts/src/uniswap/BellwetherRefundConverter.sol` (Solidity 0.8.30, v4-core 1.0.2 types, OpenZeppelin 5.4). No owner, no admin, no standing allowances, no funds held between transactions.

- `orderNonce(order)` = `keccak256(abi.encode(block.chainid, converter, order))`. It is the EIP-3009 nonce, so the signature commits to the vault, sale, buyer, output asset, minimum output and validity window. `receiveWithAuthorization` requires `msg.sender == to`, so only the converter can consume it.
- `refundOf(vault, buyer, saleNonce)` recomputes the refund from vault state (`saleOf` → `epochView` → `salesPage`, `amount × liable / decided`); 0 until `distribute` has passed the sale.
- `convert(order, sig)`: checks, `gasleft() ≥ 400k`, pulls exactly the refund, `try this.swapExactIn(...)`; on success pays ETH (or WETH, or WETH when the buyer rejects ETH) and marks the sale converted; on catch returns the USDC and emits `ConversionFellBack(reason)`.
- `unlockCallback`: `PoolManager.swap` (exact in, zeroForOne), `PartialFill` / `Slippage` checks, `sync`, USDC transfer, `settle`, `take`.
- `convertBatch(orders, sigs)`: `try this.convert(...)` per order; a reverting order emits `OrderSkipped` and the batch continues.

## Scripts

All take `--network fork|arbitrumSepolia` (the ops convention: a real network needs `BELLWETHER_LIVE=1`, `--network fork` refuses an RPC that is not anvil). Keys come only from `packages/ops/lib/keys.ts`; the relayer is a new gas-only `REFUNDER_PK` created by `ensureExtraKeys()`. Every deployer-paid step first checks that the deployer keeps at least 0.009 ETH (`UNISWAP_MIN_DEPLOYER_WEI`).

| script | what it does |
|---|---|
| `scripts/deploy.ts [--refresh-abi] [--fund-relayer 0.001]` | deploys the converter from the pinned artifact in `abi/`, checks its wiring and pool id, funds the relayer |
| `scripts/pool.ts [--weth 0.001] [--range 500]` | reads Chainlink ETH/USD, `PoolManager.initialize` at `sqrt((1e20 << 128) / answer) << 32` (direct, explicit gas limit), WETH deposit, Permit2 approvals for exactly the seed, `modifyLiquidities(MINT_POSITION, SETTLE_PAIR)` on `[tick − 500, tick]` (WETH only, 0 USDC). Idempotent |
| `scripts/sign-order.ts --vault A --epoch 1 --index-range 3000-3004 [--named WATCHDOG_PK]` | buyer kit: preference from the buyer's ENS name (ENSIP-31 `payment-preference`, forward-checked against its ENSIP-11 address on 421614), else `config/refund-prefs.json`, else keep USDC; skips `zero / already / owed / spent / quote / price / pending`; quotes each order at the margin of the batch with the v4 Quoter; refuses a quote more than 5% worse than Chainlink; `minOut = quote × 0.99`; signs and writes `state/orders/<network>-<vault>-<epoch>.jsonl` |
| `scripts/convert-refunds.ts --vault A --epoch 1` | relayer: drops expired / used / converted / foreign orders, simulates, sends `convertBatch` in chunks of 10 (gas limit `max(350k × n + 150k, estimate × 1.25)`), writes `state/refunder-status-<network>.json` with output, effective price and Chainlink per order |
| `scripts/ens-watchdog.ts --network fork|sepolia` | registers `watchdog.bellwether.eth` (Sepolia ENSv2) with its own PermissionedResolver, owner = the watchdog, ENSIP-11 address on 421614, ENSIP-31 preference `[ETH@421614, USDC@421614]`, and the watchdog's own setter role for the preference. Fork-rehearsed only |
| `scripts/balances.ts` | read-only USDC / ETH / WETH of buyers and of the converter |
| `scripts/rehearse-fork.sh` | the whole thing on two anvil forks (Arbitrum Sepolia and Sepolia) |

State: `state/<network>.json` (converter, pool, initialize and mint, a gas row per tx), `state/ens-watchdog-<network>.json`, `state/refunder-status-<network>.json`. Signed orders (`state/orders/`) are bearer authorizations until they expire, so they are not committed.

## Tests

```sh
(cd packages/contracts && forge test --match-path 'test/uniswap/*')                       # unit tests (mocks); fork tests skip
(cd packages/contracts && FORK_RPC_URL=https://sepolia-rollup.arbitrum.io/rpc forge test --match-path test/uniswap/RefundConverter.fork.t.sol -vv)
pnpm --filter @bellwether/uniswap test                                                     # order hash and digest vectors (shared with Solidity), price math, plan, ENSIP-31
bash packages/uniswap/scripts/rehearse-fork.sh                                             # end to end on forks (needs the key files)
```

## Fork rehearsal, 4 Dec 2026 ~01:33 UTC (`state/rehearsal-fork.log`)

Arbitrum Sepolia fork at block 334,836,199; Sepolia fork at 12,266,533. Gas is L2 execution gas on anvil; a live Arbitrum tx adds the L1 data component (the converter deploy estimates at 2,249,916 gas live against 1,871,092 on the fork).

| step | gas |
|---|---|
| ENS: PermissionedResolver for watchdog.bellwether.eth | 178,262 |
| ENS: watchdog setter role for payment-preference | 87,568 |
| ENS: subname | 125,420 |
| ENS: records (address, ENSIP-31 preference, description) | 371,899 |
| converter deploy (8,402 bytes runtime) | 1,871,092 |
| relayer funding (0.001 ETH) | 21,000 |
| `PoolManager.initialize` at Chainlink 1,603.46 | 51,904 |
| WETH deposit / approve Permit2 / Permit2 approve | 58,051 / 53,456 / 47,626 |
| mint `[202,021, 202,521]` (at and below the price), 0.001 WETH, L = 1.62e12, 0 USDC paid, LP NFT to the deployer | 353,107 |
| `convertBatch`, 10 orders (5 HD class C buyers + the watchdog's 5, all to ETH) | 1,826,363 (~183k per order) |
| `convertBatch`, 1 order with an unreachable minOut (falls back) | 163,121 |

Each HD buyer went from 0.016 USDC and 0 ETH to 0 USDC and ~9.97e12 wei; the watchdog's five refunds (preference read from its ENS name on the Sepolia fork) gave 7.07e13 wei; HD 3005 kept its 0.016 USDC (`ConversionFellBack`, reason `PriceLimitAlreadyExceeded`); the converter held 0 USDC, 0 WETH, 0 ETH. Effective prices: 1,604.08 USDC/ETH for the first order (3.9 bps worse than Chainlink 1,603.46) to 1,611.20 for the tenth (48 bps; each 0.016 USDC swap moves this thin pool ~5 bps). A rerun of the signer reads `skip:already` for all ten.
