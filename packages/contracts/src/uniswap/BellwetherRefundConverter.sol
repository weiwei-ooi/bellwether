// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IBellwetherVaultView, IUSDC3009, IWETH9} from "./IRefundConverterDeps.sol";

/// @title BellwetherRefundConverter
/// @notice Opt-in conversion of a Bellwether USDC refund into native ETH (or WETH9), after the refund was paid,
///         through one hookless Uniswap v4 pool (USDC/WETH9). It sits beside the vaults: no vault ever calls it, so
///         it can neither block, delay nor redirect a refund. Spec: docs/spec/uniswap-refunds.md.
///
///         The buyer signs one EIP-3009 `ReceiveWithAuthorization` for exactly its refund, whose nonce is the hash of
///         its whole order (vault, sale, output asset, minimum output, validity window), so a relayer can submit it
///         but cannot change any of it. The amount is recomputed here from the vault's own state. If the swap fails
///         for any reason, the USDC goes back to the buyer in the same transaction.
///
///         No owner, no admin, no upgrade, no sweep, no standing allowances (it settles with transfer + `settle`).
///         It holds no funds between transactions; tokens sent to it by mistake stay stuck, by design.
contract BellwetherRefundConverter is IUnlockCallback, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using TransientStateLibrary for IPoolManager;

    struct Order {
        address vault; // a BellwetherVault (any: the relayer and the dashboard allowlist the known vaults)
        address buyer; // the refunded buyer: EIP-3009 `from`, and always the recipient
        bytes32 saleNonce; // x402 nonce of the refunded sale
        address assetOut; // address(0) = native ETH, or WETH9
        uint256 minOut; // buyer-signed floor on the output
        uint256 validAfter;
        uint256 validBefore;
    }

    /// @notice A convert must start with at least this much gas, so a low-gas relay cannot force the fallback path.
    uint256 public constant MIN_GAS = 400_000;
    /// @notice Gas forwarded with the native ETH payment. A buyer that rejects ETH, or needs more gas than this to
    ///         accept it, is paid WETH9 instead, so one buyer cannot burn a whole batch's gas.
    uint256 public constant ETH_SEND_GAS = 100_000;
    /// @notice For an order with `minOut == 0` only: the swap never moves the price more than this many ticks below
    ///         the current one (a factor of about 0.37), so an empty pool costs a bounded tick scan and ends in
    ///         `PartialFill`, not an out-of-gas. An order with a floor is bounded by its floor instead (`priceLimit`).
    int24 public constant MAX_TICK_MOVE = 10_000;

    IPoolManager public immutable poolManager;
    IUSDC3009 public immutable usdc;
    IWETH9 public immutable weth;
    uint24 public immutable fee;
    int24 public immutable tickSpacing;

    /// @notice vault => buyer => saleNonce => converted. Set only on a successful swap.
    mapping(address vault => mapping(address buyer => mapping(bytes32 saleNonce => bool))) public converted;

    event RefundConverted(
        address indexed vault,
        uint256 indexed epoch,
        address indexed buyer,
        uint256 saleIndex,
        uint256 usdcIn,
        address assetOut,
        uint256 amountOut
    );
    event ConversionFellBack(
        address indexed vault, uint256 indexed epoch, address indexed buyer, uint256 saleIndex, uint256 usdcReturned, bytes reason
    );
    event OrderSkipped(address indexed buyer, bytes32 indexed orderNonce, bytes reason);

    error BadAsset();
    error AlreadyConverted();
    error NotRefunded();
    error LowGas();
    error OnlyPoolManager();
    error OnlySelf();
    error OnlyWeth();
    error PartialFill();
    error Slippage(uint256 out, uint256 minOut);
    error LengthMismatch();
    error BadConfig();
    error PoolManagerUnlocked();

    constructor(IPoolManager pm, IUSDC3009 usdc_, IWETH9 weth_, uint24 fee_, int24 tickSpacing_) {
        // USDC must be currency0 (v4 sorts currencies by address), so a USDC -> WETH swap is zeroForOne.
        if (address(usdc_) >= address(weth_) || address(pm) == address(0) || tickSpacing_ <= 0) revert BadConfig();
        poolManager = pm;
        usdc = usdc_;
        weth = weth_;
        fee = fee_;
        tickSpacing = tickSpacing_;
    }

    /// @dev Only WETH9 sends ETH here (on `withdraw`); the ETH leaves in the same call.
    receive() external payable {
        if (msg.sender != address(weth)) revert OnlyWeth();
    }

    // ---------------------------------------------------------------------------------------- views

    /// @notice The hookless USDC/WETH9 pool every conversion uses.
    function poolKey() public view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(usdc)),
            currency1: Currency.wrap(address(weth)),
            fee: fee,
            tickSpacing: tickSpacing,
            hooks: IHooks(address(0))
        });
    }

    /// @notice keccak256(abi.encode(poolKey())), the v4 PoolId.
    function poolId() external view returns (bytes32) {
        return PoolId.unwrap(poolKey().toId());
    }

    /// @notice The EIP-3009 nonce the buyer signs: binds this chain, this converter and every order field.
    function orderNonce(Order calldata o) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), o));
    }

    /// @notice The refund `vault` paid (or credited) for the sale (buyer, saleNonce), from vault state only, with the
    ///         formula of `BellwetherVault.distribute`: amount × liable / decided. 0 while not refunded yet.
    function refundOf(address vault, address buyer, bytes32 saleNonce)
        public
        view
        returns (uint256 epoch, uint256 index, uint256 refund)
    {
        IBellwetherVaultView v = IBellwetherVaultView(vault);
        (uint128 e, uint128 ip1) = v.saleOf(buyer, saleNonce);
        if (ip1 == 0) return (0, 0, 0);
        epoch = e;
        index = ip1 - 1;
        IBellwetherVaultView.Epoch memory ep = v.epochView(epoch);
        if (ep.decided == 0 || ep.distributeCursor <= index) return (epoch, index, 0);
        IBellwetherVaultView.SaleEntry[] memory page = v.salesPage(epoch, index, 1);
        if (page.length != 1 || page[0].buyer != buyer || page[0].nonce != saleNonce) return (epoch, index, 0);
        refund = (uint256(page[0].amount) * ep.liable) / ep.decided;
    }

    // ---------------------------------------------------------------------------------------- convert

    /// @notice Converts one refund. Ends in one of three states: (a) swapped, the buyer holds ETH or WETH9 and the
    ///         sale is marked converted; (b) the swap failed, the USDC went back to the buyer in this transaction and
    ///         `ConversionFellBack` was emitted; (c) anything outside the swap failed and the call reverted (the
    ///         buyer keeps its USDC and the authorization stays unused until `validBefore`).
    function convert(Order calldata o, bytes calldata sig)
        external
        nonReentrant
        returns (bool swapped, uint256 amountOut)
    {
        if (o.assetOut != address(0) && o.assetOut != address(weth)) revert BadAsset();
        if (converted[o.vault][o.buyer][o.saleNonce]) revert AlreadyConverted();
        (uint256 epoch, uint256 index, uint256 refund) = refundOf(o.vault, o.buyer, o.saleNonce);
        if (refund == 0) revert NotRefunded();
        if (gasleft() < MIN_GAS) revert LowGas();
        // A caller inside its own PoolManager unlock would make the swap fail AlreadyUnlocked and so force the fallback,
        // burning the buyer's authorization: refuse instead (state (c), the authorization stays unused).
        if (poolManager.isUnlocked()) revert PoolManagerUnlocked();

        // Pull exactly this sale's refund. Only this contract can submit it (USDC requires msg.sender == to), and the
        // nonce commits to the order, so no field can be changed.
        usdc.receiveWithAuthorization(o.buyer, address(this), refund, o.validAfter, o.validBefore, orderNonce(o), sig);

        try this.swapExactIn(refund, o.minOut) returns (uint256 out) {
            converted[o.vault][o.buyer][o.saleNonce] = true;
            address paid = o.assetOut;
            if (o.assetOut == address(0)) {
                weth.withdraw(out);
                (bool ok,) = o.buyer.call{value: out, gas: ETH_SEND_GAS}("");
                if (!ok) {
                    // the buyer rejects ETH: re-wrap and pay WETH9
                    weth.deposit{value: out}();
                    IERC20(address(weth)).safeTransfer(o.buyer, out);
                    paid = address(weth);
                }
            } else {
                IERC20(address(weth)).safeTransfer(o.buyer, out);
            }
            // assetOut is the asset actually paid: WETH9 when the order asked for ETH and the buyer rejected it
            emit RefundConverted(o.vault, epoch, o.buyer, index, refund, paid, out);
            return (true, out);
        } catch (bytes memory reason) {
            // Out of gas (empty revert data) says nothing about the pool, and the caller chose the gas: revert the whole
            // convert instead of falling back, so the authorization stays unused (state (c)).
            if (reason.length == 0) revert LowGas();
            // fallback: the buyer ends with its USDC refund, unchanged, and can sign a new order
            IERC20(address(usdc)).safeTransfer(o.buyer, refund);
            emit ConversionFellBack(o.vault, epoch, o.buyer, index, refund, reason);
            return (false, 0);
        }
    }

    /// @notice Converts many refunds, each isolated: an order that reverts (state (c) of `convert`) emits
    ///         `OrderSkipped` and the batch moves on.
    function convertBatch(Order[] calldata os, bytes[] calldata sigs)
        external
        returns (uint256 nConverted, uint256 nFellBack, uint256 nSkipped)
    {
        if (os.length != sigs.length) revert LengthMismatch();
        for (uint256 i; i < os.length; ++i) {
            try this.convert(os[i], sigs[i]) returns (bool swapped, uint256) {
                if (swapped) ++nConverted;
                else ++nFellBack;
            } catch (bytes memory reason) {
                ++nSkipped;
                emit OrderSkipped(os[i].buyer, orderNonce(os[i]), reason);
            }
        }
    }

    // ---------------------------------------------------------------------------------------- swap

    /// @notice The swap's sqrtPriceLimitX96. With a floor (`minOut > 0`): the price at which the marginal unit would
    ///         still meet `minOut / amountIn`, whatever the current price. It does not depend on the current price, so a
    ///         price pushed far above the liquidity (free while that region is empty) is swapped back down through
    ///         the empty ticks, at no token cost, and the order still fills at the seeded price; the scan costs gas,
    ///         and running out of it reverts the convert (state (c)). Without a floor: MAX_TICK_MOVE ticks below the
    ///         current price, a bounded scan. A swap that would have to go past the limit stops there and fails
    ///         `PartialFill`; a pool already below it fails in the PoolManager (PriceLimitAlreadyExceeded). Both land
    ///         in the fallback, as does the overflow revert of an absurd minOut.
    function priceLimit(uint256 amountIn, uint256 minOut) public view returns (uint160 limit) {
        if (minOut > 0) {
            // sqrt(minOut / amountIn) in Q64.96. mulDiv reverts past 2^256, so the root is below 2^128 < MAX_SQRT_PRICE;
            // with minOut >= 1 and amountIn < 2^96 it is at least 2^48 > MIN_SQRT_PRICE.
            // casting to 'uint160' is safe because the root is below 2^128
            // forge-lint: disable-next-line(unsafe-typecast)
            return uint160(Math.sqrt(Math.mulDiv(minOut, 1 << 192, amountIn)));
        }
        (, int24 tick,,) = poolManager.getSlot0(poolKey().toId());
        int24 floorTick = tick - MAX_TICK_MOVE;
        if (floorTick <= TickMath.MIN_TICK) floorTick = TickMath.MIN_TICK + 1;
        limit = TickMath.getSqrtPriceAtTick(floorTick);
    }

    /// @dev External only so `convert` can try/catch it. Callable only by this contract.
    function swapExactIn(uint256 amountIn, uint256 minOut) external returns (uint256 out) {
        if (msg.sender != address(this)) revert OnlySelf();
        out = abi.decode(poolManager.unlock(abi.encode(amountIn, minOut)), (uint256));
    }

    /// @notice v4 flash accounting: swap exactly `amountIn` USDC for WETH9, pay the USDC (sync, transfer, settle),
    ///         take the WETH9. Any revert here unwinds the whole unlock and lands in `convert`'s catch.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (uint256 amountIn, uint256 minOut) = abi.decode(data, (uint256, uint256));
        PoolKey memory key = poolKey();
        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: true,
                // negative: exact input. amountIn is one sale's refund (at most a uint96), so the cast is safe.
                // forge-lint: disable-next-line(unsafe-typecast)
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: priceLimit(amountIn, minOut)
            }),
            ""
        );
        int128 d0 = delta.amount0();
        int128 d1 = delta.amount1();
        // The whole refund must be swapped: a swap that stopped at the price limit (pool out of range or drained).
        // casting to 'uint256' is safe because d0 < 0 and d1 >= 0 are checked first
        // forge-lint: disable-next-line(unsafe-typecast)
        if (d0 >= 0 || d1 < 0 || uint256(-int256(d0)) != amountIn) revert PartialFill();
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 out = uint256(int256(d1));
        if (out == 0 || out < minOut) revert Slippage(out, minOut);
        poolManager.sync(key.currency0);
        IERC20(address(usdc)).safeTransfer(address(poolManager), amountIn);
        poolManager.settle();
        poolManager.take(key.currency1, address(this), out);
        return abi.encode(out);
    }
}
