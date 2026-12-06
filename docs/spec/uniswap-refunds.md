# Uniswap layer: refunds taken in ETH (spec)

Written 4 Dec 2026, about 01:00 UTC, for the Uniswap "Build with Uniswap" prize (From Scratch). Inputs: three candidate designs judged against each other (scores at the end of this file), the verified Uniswap fact sheet for Arbitrum Sepolia, a fork-tested prototype of the chosen contract (8 of 8 fork tests passing), and on-chain reads taken while writing. Where this spec and `docs/planning/prizes.md`, `architecture.md` §6b or `PLAN-UPDATES.md` "Uniswap" disagree, this spec wins. Those three documents still say that `distribute()` swaps, and they must be corrected (see "What's cut").

**As built (6 Dec 2026).** Built as specified, with these differences. The off-chain code lives in `packages/uniswap` (`scripts/convert-refunds.ts`, `scripts/pool.ts`, `src/signer.ts`, `config/refund-prefs.json`), not in `packages/buyers` or `packages/ops`. The class D `--loop` conversion in §8 was not run, so the live conversions are class C's 10 plus 1 fallback order on 4 Dec ([docs/uniswap-demo.md](../uniswap-demo.md)). The optional `eth.bellwether.refund-converter` ENS record was cut. After the Uniswap review ([docs/security/uniswap-review.md](../security/uniswap-review.md), U-1 and U-3), the swap no longer uses `MIN_SQRT_PRICE + 1` (§2.4 step 6): its price limit is `priceLimit(amountIn, minOut)`, the price at which the buyer's signed `minOut` would still be met (a bounded number of ticks below the current price when `minOut` is 0). An out-of-gas swap reverts the order (`LowGas`) instead of falling back, and `convert` refuses a caller inside its own PoolManager unlock (`PoolManagerUnlocked`). On Arbitrum Sepolia, WETH is the bridged aeWETH, so the unwrap logs a `Transfer` to `0x0`, not a `Withdrawal`.

## 1. Goal

A buyer that was refunded by a Bellwether vault can choose to take that refund in native ETH (or WETH9) instead of USDC. It signs one gasless message. A relayer submits it, and a small new contract swaps exactly that refund through a Uniswap v4 pool that we create and seed. The buyer pays no gas and approves nothing.

The vaults do not change. A refund always lands in the buyer's wallet as USDC first, exactly as today, so no Uniswap failure can lose, block, delay or redirect a refund. Conversion is a second step the buyer opts into.

Why ETH: it is the asset a buyer agent needs to act on chain. Gas is paid in ETH, and the claim bond that opens a class action (`min(k, n) × arbitrationCost`, 0.00405 ETH for class C) is paid in ETH. An x402 buyer holds only USDC (`packages/buyers/scripts/fund.ts` funds "USDC only"). Pitch line: "Refunds always land in USDC first, so a pool problem can never stand between a buyer and its money. A buyer that wants ETH, the asset its next claim bond is paid in, signs one gasless message and its refund is swapped on Uniswap v4."

Prize requirements this meets: a deployed contract that drives the v4 PoolManager directly (`unlock`, `swap`, `sync`, `settle`, `take`); our own hookless v4 pool created and seeded on chain; the v4 Quoter for pricing and StateView for the dashboard; a public repo; `FEEDBACK.md`; README pointers to exact contracts and lines; the feedback form (a human task for Wei Wei).

## 2. Design

### 2.1 Why not swap inside `distribute`

`BellwetherVault.distribute` (`packages/contracts/src/BellwetherVault.sol:785-817`) pushes USDC to `sale.buyer` through `_tryTransfer` (`:852-858`) and credits `owed` on failure; `claimOwed` (`:820-828`) pays only `msg.sender`. The runtime is 24,501 bytes, 75 bytes under EIP-170. A router hook fits only if four views are removed from a new class D vault, which means changing the contract that runs a real Kleros case on Sat 5 Dec at 13:00 UTC, giving a new contract a standing max USDC allowance over all held revenue, and putting an external call with a gas floor into the refund loop. It also does nothing for the vaults that hold the real history (cases 226-239). The vault stays as it is.

### 2.2 The three parts

1. **`BellwetherRefundConverter`**, a new contract with no owner. It pulls exactly one refund's USDC from the buyer with Circle's `receiveWithAuthorization` (EIP-3009, bytes-signature variant, selector `0x88b7ab63`, present in the live USDC implementation). The buyer's whole order (vault, sale, output asset, minimum output, expiry) is hashed into the EIP-3009 nonce, so the signature commits to it. The contract checks on chain, from the vault's own state, that the amount is the refund the vault paid for that sale. It then swaps through the PoolManager and pays the buyer native ETH, or WETH9 if asked. If the swap fails for any reason, it returns the USDC to the buyer in the same transaction.
2. **Our own hookless v4 pool**: USDC/WETH9, fee 100 (0.01%), tick spacing 1, hooks 0. USDC is currency0. Pool id `0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754`, still uninitialized at 01:00 UTC (StateView `getSlot0` returns 0). It is seeded single-sided with WETH only, just below the current price, so it costs 0 USDC.
3. **`convert-refunds`**, an off-chain script in the buyer kit that runs as its own process, never inside the keeper. It finds paid refunds, reads each buyer's preference, prices the swap, has the buyer key sign, and relays the orders in one `convertBatch` transaction paid by a dedicated relayer key.

### 2.3 Price reference: Chainlink, not the v3 pools

The fact sheet called the v3 USDC/WETH9 0.01% pool "near market" at 2,476 USDC/ETH. It is not. Chainlink ETH/USD on Arbitrum Sepolia (`0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`, "ETH / USD", 8 decimals) read 1,610.81 at block 334,830,991, updated seconds before the read. The v3 0.01% pool (tick 198,174) is therefore about 54% above market, and the stranger's hookless v4 ETH/USDC pool (fee 2345, tick spacing 25, about 1,632) is about 1% from it. We seed our pool at the Chainlink price read at seed time, and the signer refuses to sign when the v4 quote is more than 5% worse for the buyer than the Chainlink price. The feed address was found on chain; confirm it on docs.chain.link before citing it in the README.

### 2.4 Flow

0. **Setup, once (deployer, Friday night).**
   - Deploy `BellwetherRefundConverter(PoolManager, USDC, WETH9, 100, 1)`.
   - Read Chainlink. Compute `sqrtPriceX96 = sqrt(1e12 / px) × 2^96`. At 1,610.81 that is about `1974046712059932011330696317501440`, tick about 202,475.
   - Call `PoolManager.initialize((USDC, WETH9, 100, 1, 0), sqrtPriceX96)` directly. This avoids `PositionManager.initializePool`, whose try/catch swallowed an out-of-gas failure under auto-estimated gas on the fork. Still pass an explicit gas limit.
   - `WETH9.deposit{value: 0.001 ether}`, `WETH9.approve(Permit2)`, `Permit2.approve(WETH9, PositionManager, max, expiry)`.
   - `PositionManager.modifyLiquidities(abi.encode(0x020d, [MINT_POSITION(key, tick − 500, tick, L, 0, amount1Max, deployer, ""), SETTLE_PAIR(USDC, WETH9)]), deadline)` with an explicit gas limit. A range from 500 ticks below the price up to the price holds only WETH9. 0.001 WETH over 500 ticks gives L ≈ 1.6e12, about 1.6 USDC of conversion capacity (all refunds to date total 2.30 USDC, and class C's 61 refunds total 0.976 USDC), and about 0.05% price impact on a 0.016 USDC swap. The deployer receives the LP NFT, which judges can see.
   - Optional, if the operator controls the resolver of `bellwether.eth`: set the text record `eth.bellwether.refund-converter = eip155:421614:<converter>`, so the signer finds the converter by name, not by a hard-coded address.
1. **The vault refunds as it does today.** `distribute(e, n)` pushes `amount × liable / decided` USDC and emits `Refund(epoch, index, buyer, amount, pushed)`. Nothing changes.
2. **Preference.** The signer reads each buyer's preference in this order: the ENSIP-31 `payment-preference` on the buyer's own ENS name, if it has one (only the watchdog could, see open question 2), with WETH9@421614 as the first non-USDC entry meaning WETH; then `packages/buyers/data/refund-prefs.json` (`"eth" | "weth" | "usdc"` per wallet); then the default, which is to keep USDC and do nothing.
3. **Checks before signing.** Skip a refund with `amount == 0`. Skip `pushed == false` until `OwedClaimed` shows the buyer pulled it. Skip when `converter.converted(vault, buyer, saleNonce)` is true. Skip with reason `spent` when `USDC.balanceOf(buyer) < refund`. Quote with the v4 Quoter (`0x421A00F1d80D41a8904Ba6079A92A848696f331E`, `quoteExactInputSingle`, zeroForOne = true). Skip with reason `price` if the quote is more than 5% worse than the Chainlink-implied amount; getting more ETH than the oracle implies is fine for the buyer. Set `minOut = quote × 0.99`.
4. **Sign.** Build `Order{vault, buyer, saleNonce, assetOut (0 = ETH, or WETH9), minOut, validAfter 0, validBefore now + 1 h}`. Sign EIP-712 `ReceiveWithAuthorization(from = buyer, to = converter, value = refund, validAfter, validBefore, nonce = converter.orderNonce(order))` over the USDC domain ("USD Coin", "2", 421614, USDC), the same domain `@x402/evm` already signs `TransferWithAuthorization` in. Recompute the nonce off chain and check it against the contract view. Write `{order, sig}` to `packages/buyers/data/refund-orders/<vault>-<epoch>.jsonl`. The file holds no secrets.
5. **Relay.** The relayer simulates `convertBatch(orders, sigs)` with `eth_call`, then sends it in chunks of 10 with a gas limit of 350k per order plus 50k. Its key is a new gas-only `REFUNDER` key loaded through `packages/ops/lib/keys.ts` and funded with about 0.001 ETH. It must not be the keeper's key: the keeper daemon runs at the same time, and sharing a key causes nonce clashes.
6. **On chain, per order, in one transaction.** Check the asset and that the sale is not already converted; compute `refundOf` from the vault; require a refund above 0 and `gasleft() ≥ 400k`; `receiveWithAuthorization` for exactly the refund; `try this.swapExactIn(refund, minOut)`. In the unlock callback: `swap(key, (zeroForOne true, −refund, MIN_SQRT_PRICE + 1))`; revert `PartialFill` unless the whole refund was swapped; revert `Slippage` if out is below minOut; `sync(USDC)`, transfer the USDC to the PoolManager, `settle()`, `take(WETH9, this, out)`. On success: mark the sale converted, unwrap and send ETH (or send WETH9; re-wrap and send WETH9 if the buyer rejects ETH), and emit `RefundConverted`. On catch: return the USDC to the buyer and emit `ConversionFellBack(reason)`. The sale is not marked, so the buyer can sign a new order.
7. **Read side.** The dashboard joins `RefundConverted` and `ConversionFellBack` to the vault's `Refund` by (vault, epoch, index, buyer).

## 3. Contracts

The vaults: no change, 0 bytes. One new contract.

### 3.1 `packages/contracts/src/uniswap/BellwetherRefundConverter.sol`

Start from the prototype (a scratch `RefundConverter.sol` written before this spec and not committed, about 170 lines, 8,325 bytes of runtime; the result is `packages/contracts/src/uniswap/BellwetherRefundConverter.sol`) and make these changes: remove the owner and `allowVault`; add `convertBatch`; use SafeERC20 for every token transfer; import Uniswap's own types from v4-core v1.0.2 (`IPoolManager`, `IUnlockCallback`, `PoolKey`, `Currency`, `BalanceDelta`, and `SwapParams` from `PoolOperation.sol`) pinned in `setup-libs.sh`, so judges see real Uniswap imports. If the import fights the build for more than 30 minutes, keep the prototype's ABI-compatible declarations and say so in the README. Solidity 0.8.30, cancun, OpenZeppelin 5.4 (`ReentrancyGuardTransient`, `SafeERC20`).

```solidity
contract BellwetherRefundConverter is IUnlockCallback, ReentrancyGuardTransient {
    struct Order {
        address vault;       // a BellwetherVault (any; the dashboard and relayer allowlist known vaults)
        address buyer;       // the refunded buyer, EIP-3009 `from`
        bytes32 saleNonce;   // x402 nonce of the refunded sale
        address assetOut;    // address(0) = native ETH, or WETH9
        uint256 minOut;      // buyer-signed floor
        uint256 validAfter;
        uint256 validBefore;
    }

    uint256 public constant MIN_GAS = 400_000;
    IPoolManager public immutable poolManager;   // 0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317
    IUSDC3009 public immutable usdc;              // 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d
    IWETH9 public immutable weth;                 // 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73
    uint24 public immutable fee;                  // 100
    int24 public immutable tickSpacing;           // 1

    mapping(address vault => mapping(address buyer => mapping(bytes32 saleNonce => bool))) public converted;

    constructor(IPoolManager pm, IUSDC3009 usdc_, IWETH9 weth_, uint24 fee_, int24 tickSpacing_);
        // requires address(usdc_) < address(weth_), so USDC is currency0

    function poolKey() public view returns (PoolKey memory);    // (USDC, WETH9, fee, tickSpacing, hooks 0)
    function poolId() external view returns (bytes32);          // keccak256(abi.encode(poolKey()))
    function orderNonce(Order calldata o) public view returns (bytes32);
        // keccak256(abi.encode(block.chainid, address(this), o))
    function refundOf(address vault, address buyer, bytes32 saleNonce)
        public view returns (uint256 epoch, uint256 index, uint256 refund);
        // saleOf → epochView → salesPage; 0 unless decided > 0 && distributeCursor > index;
        // refund = amount × liable / decided, the formula in distribute
    function convert(Order calldata o, bytes calldata sig)
        external nonReentrant returns (bool swapped, uint256 amountOut);
    function convertBatch(Order[] calldata os, bytes[] calldata sigs)
        external returns (uint256 nConverted, uint256 nFellBack, uint256 nSkipped);
        // per item: try this.convert(os[i], sigs[i]); a revert emits OrderSkipped and moves on
    function swapExactIn(uint256 amountIn, uint256 minOut) external returns (uint256 out);  // only this contract
    function unlockCallback(bytes calldata data) external returns (bytes memory);         // only the PoolManager
    receive() external payable;                                                          // only WETH9 (withdraw)

    event RefundConverted(address indexed vault, uint256 indexed epoch, address indexed buyer,
        uint256 saleIndex, uint256 usdcIn, address assetOut, uint256 amountOut);
    event ConversionFellBack(address indexed vault, uint256 indexed epoch, address indexed buyer,
        uint256 saleIndex, uint256 usdcReturned, bytes reason);
    event OrderSkipped(address indexed buyer, bytes32 indexed orderNonce, bytes reason);

    error BadAsset(); error AlreadyConverted(); error NotRefunded(); error LowGas();
    error OnlyPoolManager(); error OnlySelf(); error PartialFill(); error Slippage(uint256 out, uint256 minOut);
}
```

The README points to these lines: `unlockCallback` (the swap, sync, settle and take), the try/catch in `convert`, `refundOf`, and `orderNonce`. It also points to `BellwetherVault.sol:785-817` to show that `distribute` stayed pure USDC, and why.

`IBellwetherVaultView` copies the `Epoch` and `SaleEntry` struct layouts verbatim from `BellwetherVault.sol`; a wrong layout would decode garbage, so a fork test reads live vault A through it.

### 3.2 Seed script: `packages/ops/scripts/uniswap-seed.ts`

Ported from an earlier fork script, `v4seed.sh`, with the changes in §2.4 step 0: Chainlink price, direct `PoolManager.initialize`, single-sided WETH9 range `[tick − 500, tick]`, explicit gas limits on every call, `--fork` and `--network arbitrumSepolia` modes, and a JSON record of every tx in `packages/ops/deployments/uniswap-<network>.json` (converter, pool id, initialize tx, mint tx, token id, seed price, Chainlink round). It never prints keys. A `--recenter` mode withdraws the position and mints a new range at the current Chainlink price, for use only if ETH moves more than 5% before Sat 5 Dec.

## 4. Off-chain changes

- **`packages/buyers/scripts/convert-refunds.ts`** (about 150 lines, viem). Flags: `--network arbitrumSepolia|fork --vault A|D --epoch N --index-range 3000-3004 [--asset eth|weth] [--slippage-bps 100] [--min-out-override N] [--sign-only | --relay-only] [--once | --loop]`. It does steps 2 to 5 of §2.4. `--min-out-override` exists only to stage the fallback demo. `--loop` polls `Refund` logs every 60 s for vault D on Sat 5 Dec. It writes `packages/buyers/data/refunder-status.json` with one row per refund and a decision: `converted`, `fell-back`, `skip:spent`, `skip:price`, `skip:already`, `skip:owed`, or `keep`.
- **`packages/buyers/src/refund.ts`** (about 80 lines): `signConversion(account, order, converter)`, `orderNonce(order, converter, chainId)` computed off chain, `loadRefundPrefs()`, and `planRefund(...)`, a pure function that returns the decision above and is unit-tested like `keeper/src/plan.ts`.
- **`packages/buyers/data/refund-prefs.json`**: the disclosed demo mix. Class C: HD indices 3000-3004 take ETH; everything else keeps USDC. Class D: about 20 of 60 swarm wallets take ETH and the rest keep USDC.
- **Untouched**: the vault, the keeper, the facilitator, the seller, the watchdog, and the stock `@x402/fetch` payment path. This is a hard rule. Nothing in this spec runs in the class D court path.
- **ENS (optional, about 20 minutes)**: the `eth.bellwether.refund-converter` record on `bellwether.eth` (§2.4 step 0). The signer resolves it through the Universal Resolver and falls back to `deployments/uniswap-arbitrumSepolia.json` only when the name is unavailable, and logs which source it used.
- **Docs**: correct `prizes.md`, `architecture.md` §6b and `PLAN-UPDATES.md` "Uniswap" (they promise a swap inside `distribute` and the v3 0.3% pool); add a "Taking a refund in ETH" section to TESTING.md with the 30-line signer snippet a third-party x402 agent would run; add the Uniswap section to the README and the converter and pool to the "What is live" table.

## 5. Dashboard changes (`packages/web`)

- `generated/site.json`: `converter`, `converterDeployBlock`, `poolId`, and the seed and mint tx hashes.
- `lib/chain.ts`: `conversionsOf(vault, epoch)` reads `RefundConverted` and `ConversionFellBack` from the converter, filtered by the indexed vault and epoch. A row is shown only if the vault is a known vault, a paid `Refund` with the same index and buyer exists, and `usdcIn` equals that refund. Add `conversions: Map<index, ConversionRow>` to `EpochData`. For each conversion, read the Chainlink round at that block and compute the effective price against it.
- `DotGrid`: a refunded dot that was converted gets an outer ring. Legend: "refund taken in ETH via Uniswap v4".
- `SalePanel`: "Refunded 0.016000 USDC (tx) → 0.0000099 ETH via Uniswap v4, pool 0xad77…7754 (tx). Effective price 1,608 USDC/ETH; Chainlink 1,611." A fallback reads "Kept in USDC: the swap failed (Slippage). The refund was returned in the same transaction."
- `EpochView` summary line: "5 of 61 buyers took their refund in ETH via Uniswap v4, after the refund." Label class C honestly: "converted on 4 Dec, after the refund was paid".
- `Home` totals: "Refunds taken in ETH via Uniswap: N (X USDC → Y ETH)".
- `BuyerLookup` (`/me`): conversions per wallet.
- `/mechanism`: a small "Uniswap" card with the pool's live price and liquidity from StateView (`0x9d467fa9062b6e9b1a46e26007ad82db116c67cb`, `getSlot0`, `getLiquidity`), next to Chainlink, with links to the initialize and mint txs, and one paragraph saying that refunds always settle in USDC first.
- Tests: `web/test/uniswap.test.ts` for the join and the known-vault filter (a `RefundConverted` from an unknown vault, or with `usdcIn` different from the refund, is never shown).

## 6. Security and fallbacks

- **A refund can never be lost or blocked.** The vault never calls the converter. `distribute`, `claimOwed` and `release` are unchanged, and the vault invariants (vault-v0 §8) hold with zero bytecode change. A converter that is broken, drained or never called only means the buyer keeps its USDC.
- **Every converter path ends in one of three states.** (a) The buyer holds ETH or WETH and the sale is marked converted. (b) The swap failed inside the `try`, the USDC went back to the buyer in the same transaction, and `ConversionFellBack` was emitted. This covers slippage, a partial fill when the pool is out of range or drained, an empty pool, and any PoolManager error. (c) Anything outside the `try` failed (a bad signature, an expired order, a blacklisted address, a failed return transfer, a buyer contract that burns gas on receiving ETH), and the whole transaction reverted. The buyer still holds its USDC, the authorization is unused, and it expires at `validBefore`. In `convertBatch`, case (c) becomes `OrderSkipped` for that order only.
- **The order cannot be changed.** The order hash is the EIP-3009 nonce, so the relayer cannot change the vault, sale, asset, minimum output, expiry, recipient or amount. `receiveWithAuthorization` requires `msg.sender == to`, so only the converter can consume the signature. `transferWithAuthorization` would let anyone strand the USDC in the converter, so it is not used. The recipient is always `o.buyer`, the `from` of the authorization.
- **Amount pinned to the vault.** `refundOf` recomputes the refund from vault state, so the converter never pulls more than that sale's refund. A fake vault contract can only let a buyer swap its own USDC under its own signed terms. The relayer and dashboard allowlist the known vaults (smoke, A, B, D), so a fake vault cannot plant labels.
- **Replays and double conversion.** `converted[vault][buyer][saleNonce]` plus the single-use EIP-3009 nonce.
- **Slippage.** The buyer signs `minOut` (v4 Quoter minus 1%). The signer refuses when the quote is more than 5% worse than Chainlink. `PartialFill` rejects a swap that stops at the price limit.
- **Griefing.** `gasleft() ≥ 400k` stops a low-gas relay from forcing the fallback path. Anyone can drain our 0.001 WETH with about 1.6 USDC; conversions then fall back to USDC and refunds are unaffected. Arbitrum's sequencer is first-come-first-served with no public mempool, and a 0.016 USDC swap is not worth sandwiching; the signed `minOut` caps the loss anyway. `nonReentrant` covers the ETH send.
- **Approvals.** Buyers grant no standing approval, only a one-shot, exact-amount authorization that expires in 1 h. The converter has no owner, no admin, no sweep, no upgrade path, no Permit2 and no router allowances; it settles with transfer plus `settle`. It holds no funds between transactions (tested on every path). Tokens sent to it by mistake stay stuck, by design. Only the seeding wallet (the deployer) grants Permit2 an allowance for WETH9, the standard v4 LP flow.
- **Hooks.** The pool has none. The hooked USDC/WETH9 pools on chain run unknown code (the Quoter reverts on hook `0x524b…60c0`) and are not used.
- **Keys.** The relayer key holds only gas ETH and is separate from the keeper's. Buyer keys stay in the buyer kit and are loaded through `ops/lib/keys.ts`. Nothing reads or prints the secrets directory.
- **Known limits, stated in the README.** Conversion happens after the refund and is opt-in; `distribute` itself does not route through Uniswap. Refunds credited to `owed` must be pulled by the buyer with `claimOwed` first. The pool's price is whatever we seeded, since nobody arbitrages it on testnet; we seed at Chainlink and show both prices. At demo scale a conversion costs about as much gas as it delivers (about 280k gas, roughly 5.6e12 wei at 0.02 gwei plus the L1 data fee, for about 9.9e12 wei out); the production fix is one aggregated swap per epoch split pro rata, or a relayer fee taken from the output, and is not built. The demo buyers are operator-held HD wallets, so "the buyer signs" is scripted.

## 7. Test plan

1. **Unit tests** (`test/RefundConverter.t.sol`, no network): a mock PoolManager that can return a full fill, a partial fill, a low output or a revert, and a mock vault. Check every path: success to ETH, success to WETH, each fallback, each revert, `convertBatch` with one bad order among good ones, a buyer that rejects ETH, `OnlySelf`, `OnlyPoolManager`, and that the converter holds 0 USDC, 0 WETH and 0 ETH after every path.
2. **Fork tests against the real Uniswap contracts** (`test/RefundConverter.fork.t.sol`, runs only when `FORK_RPC_URL` is set). Real PoolManager, PositionManager, Permit2, StateView, Quoter, Circle USDC, WETH9 and live vault A. The setup seeds the pool exactly as the seed script does: Chainlink price, direct `initialize`, single-sided WETH9 range. Fund test wallets by impersonating a USDC holder; `deal` is unreliable on FiatToken v2.2. Cases: the 8 prototype tests, adapted to the ownerless contract (live vault A class C `refundOf` = 16,000; convert to ETH; convert to WETH; `minOut` too high falls back, then a fresh order succeeds; pool pushed out of range gives `PartialFill` and a fallback; not refunded yet reverts `NotRefunded`; 300k gas reverts `LowGas`; an ETH-rejecting EIP-1271 buyer gets WETH), plus: `convertBatch` with 5 good orders and 1 bad one gives 5 conversions and 1 `OrderSkipped`; the effective price of a 0.016 USDC swap is within 0.5% of the Chainlink price used to seed; the seeded position holds 0 USDC; `orderNonce` matches the TypeScript implementation for a fixed order. Gas for one conversion and for a batch of 5 is logged.
3. **Anvil fork end-to-end** (`packages/buyers/scripts/convert-refunds-fork.sh` in this plan; built as `packages/uniswap/scripts/rehearse-fork.sh`). Start `anvil --fork-url https://sepolia-rollup.arbitrum.io/rpc`. Run `uniswap-seed.ts --fork`, then `convert-refunds.ts --network fork --vault A --epoch 1 --index-range 3000-3004 --asset eth` with the real HD class C buyer keys, against live vault A state. Check each buyer goes from 0.016 USDC and 0 ETH to 0 USDC and about 9.9e12 wei; run one order with `--min-out-override` and check `ConversionFellBack` and that the buyer still holds 0.016 USDC; rerun the script and check it skips everything (`skip:already`). Nothing is sent to a real network.
4. **TypeScript tests**: `planRefund` decisions, nonce recomputation, the price check, and the web join and filter.
5. **Live rehearsal**: one buyer, one order on Arbitrum Sepolia, read back on Arbiscan, before the batch of 5.

## 8. Demo beat

- **Friday night, no new court case needed.** Deploy, seed, then convert the refunds of 5 class C buyers (HD 3000-3004 on vault A epoch 1, cases 235-239). Each holds exactly 0.016 USDC and 0 ETH today, checked on chain; each ends with about 0.0000099 ETH and never paid gas. Then one order with an unreachable `minOut`: Arbiscan shows `ConversionFellBack`, and the buyer still holds 0.016 USDC. Keep these txs as the recorded set in case the pool state on Sat 5 Dec goes wrong.
- **Sat 5 Dec, class D (after 13:00 UTC, court 8).** `convert-refunds.ts --loop --vault D` runs next to the keeper. About 20 of 60 swarm buyers take their refunds in ETH within minutes of `distribute`, with nobody at the controls.
- **What a judge clicks:** (1) the dashboard epoch page for vault A epoch 1 (https://weiwei-ooi.github.io/bellwether/vault/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179/epoch/1/) and for class D, with ringed dots and the sale panel showing USDC → ETH, the effective price and Chainlink; (2) a convert tx on Arbiscan, whose logs read in order: USDC `AuthorizationUsed`, the PoolManager `Swap` for pool `0xad77…7754`, WETH `Withdrawal`, `RefundConverted`; (3) the pool's initialize and mint txs and the LP NFT; (4) the README Uniswap section with line links and `FEEDBACK.md`; (5) `forge test --match-path test/RefundConverter.fork.t.sol` with `FORK_RPC_URL` set.

## 9. FEEDBACK.md outline

1. **What we built and which parts of the stack we used**: PoolManager `unlock`, `swap`, `sync`, `settle` and `take` from a contract; `PoolManager.initialize`; PositionManager `modifyLiquidities` with `MINT_POSITION` and `SETTLE_PAIR`; Permit2; the v4 Quoter; StateView; v4-core 1.0.2 types.
2. **What worked well**: flash accounting made a no-allowance, single-transaction swap with a clean fallback possible in a few dozen lines; StateView made the dashboard card trivial. Before writing this item, check from the fork logs whether the v4 Quoter matched the executed output.
3. **Docs vs chain on Arbitrum Sepolia**: ReservesLens `0x0000001b173C3bbF3984D417d8614E3eed34865B` is listed in the v4 deployments page but has no code; the Trading API does not support Arbitrum Sepolia (only Unichain Sepolia, Base Sepolia and Ethereum Sepolia among testnets).
4. **SDK and router version mismatch**: the single-hop swapping guide passes `URVersion.V2_1_1` (a 6-field struct with `minHopPriceX36`), but the Universal Router deployed on Arbitrum Sepolia takes the 5-field struct; with `@uniswap/v4-sdk` 2.4.7, the default `URVersion.V2_0` is what works. The docs do not say which router version is deployed on which chain.
5. **`PositionManager.initializePool` swallows failures**: it wraps `initialize` in try/catch, so under auto-estimated gas the inner call ran out of gas silently and the next mint reverted with `PoolNotInitialized` (`0x486aa307`). Suggest a docs warning, or returning a sentinel that the SDK checks.
6. **Testnet liquidity**: every hookless v4 USDC/WETH9 pool on Arbitrum Sepolia was initialized at a nonsense price (1:1 raw, or the max price) with zero liquidity; the v3 USDC/WETH9 pools range from about 54% above market (0.01%) to about 14x (0.3% and 1%) against Chainlink. A maintained reference pool per testnet, or a docs note, would save every team the scan we did (all `Initialize` logs for Circle USDC).
7. **Hooked pools**: several USDC/WETH9 pools with liquidity use unknown hooks, and the Quoter reverts on one (`0x524b…60c0`). A way to tell an integrator which pools are hookless and live would help.
8. **Small requests**: a single page per chain listing every deployed contract with its version. Add anything else hit during the build (for example import paths in v4-core 1.0.2, where `SwapParams` lives in `PoolOperation.sol`) only if it actually cost us time.

## 10. Effort

About 7.5 hours, against about 10 available, leaving about 2.5 hours of slack.

| Work | Hours |
|---|---|
| Contract from the prototype: ownerless, `convertBatch`, SafeERC20, v4-core imports | 1.25 |
| Unit and fork tests | 1.5 |
| Seed script, anvil fork rehearsal, live deploy and seed | 1 |
| `convert-refunds.ts` and `refund.ts` (sign, check, relay, status), anvil e2e | 1.5 |
| Class C conversions live (Friday) | 0.25 |
| Dashboard | 1.25 |
| README section, FEEDBACK.md, TESTING.md snippet, doc corrections | 0.75 |

Order: Fri 4 Dec the contract, tests, seed and the class C conversions; Sat 5 Dec the dashboard and the class D loop; Sun 6 Dec morning the docs and the feedback form. If class D or the ENS work slips, this work stops first. Cut order if time runs short: the `bellwether.eth` converter record, then the `/mechanism` card, then `--loop` for class D (convert class D once by hand instead), then dashboard polish. The fallback tests are never cut.

Budget: about 0.001 WETH of pool capital (recoverable with `decreaseLiquidity`), about 0.001 ETH to the relayer, and deploy and seed gas. Roughly 0.0025 ETH in all out of the deployer's 0.0146 ETH, which leaves the 0.0045 ETH class D needs for court fees and VRF. 0 USDC.

## 11. What's cut

- **A swap inside `distribute`** and the class D vault v0.2 with a refund router. The story is stronger ("paid in", not "converted after"), but it changes the contract that runs the real court case on Sat 5 Dec, gives a new contract a max allowance over held revenue, needs four views removed to fit EIP-170, adds an oracle dependency to the refund loop, costs about 12 hours, and does nothing for the vaults that hold cases 226-239.
- **A v4 hook.** None is needed. An oracle-band `beforeSwap` hook is the only one that would mean something here, and it needs a mined CREATE2 address and a new audit surface.
- **A Universal Router path** for buyers that hold gas. The fork-verified encoding stays in the fact sheet and in FEEDBACK.md.
- **Seller-side `swapAndFundFees`** (swap released USDC to ETH and call `vault.fundFees`). An ordinary wallet swap with little that is Bellwether-specific.
- **The Trading API** (no Arbitrum Sepolia) and the **v3 pools** (all far off market).
- **On-chain oracle checks** in the converter. The buyer's signed `minOut` is the guarantee; the oracle check stays in the signer.
- **ENS names for swarm buyers.** Each would need its own PermissionedResolver. Only the watchdog is a candidate (open question 2).
- **Aggregated per-epoch swaps** and relayer fees. Described as the production fix, not built.
- **Any change to the keeper, vault, facilitator, seller or x402 path.**

## Appendix: how the three candidates scored

Each criterion out of 10.

| Design | Prize fit | Story fit (Bellwether, ENS) | Safety | Effort vs ~10 h | Demo clarity | Total |
|---|---|---|---|---|---|---|
| 1. RefundConverter beside the vaults, our WETH9 pool, prototype passing | 7 | 6 | 9 | 8 | 8 | 38 |
| 2. ENSIP-31 preference, swap inside `distribute` (vault v0.2 + router) | 9 | 9 | 5 | 3 | 6 | 32 |
| 3. Ownerless swapper plus refund agent, native ETH pool | 7 | 5 | 9 | 6 | 7 | 34 |

Design 1 wins: it already runs on the fork against the real PoolManager and live vault A, it changes nothing in the class D path, and it shows real conversions of court-ordered refunds on Friday night. From design 2 it takes the Chainlink price correction, direct `PoolManager.initialize`, the single-sided WETH seed (0 USDC), the effective-price-vs-oracle display, and the ENSIP-31 buyer preference as an option. From design 3 it takes the ownerless contract, `convertBatch` with per-order isolation, a relayer that runs outside the keeper with its own key, the "ETH pays the claim bond" pitch, the pre-sign skip checks, and the honest "after the refund" labels.
