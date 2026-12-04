// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, Vm} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

import {BellwetherRefundConverter} from "../../src/uniswap/BellwetherRefundConverter.sol";
import {IBellwetherVaultView, IUSDC3009, IWETH9} from "../../src/uniswap/IRefundConverterDeps.sol";
import {MockVaultView, ReentrantBuyer} from "./RefundConverterMocks.sol";

interface IPermit2 {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

interface IPositionManager {
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
    function nextTokenId() external view returns (uint256);
    function ownerOf(uint256 id) external view returns (address);
}

interface IStateView {
    function getSlot0(bytes32 poolId) external view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee);
    function getLiquidity(bytes32 poolId) external view returns (uint128);
}

interface IV4Quoter {
    struct QuoteExactSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 exactAmount;
        bytes hookData;
    }

    function quoteExactInputSingle(QuoteExactSingleParams memory params) external returns (uint256 amountOut, uint256 gasEstimate);
}

interface IDomain {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

interface IAggregatorV3 {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// The v4 PoolId of the hookless USDC/WETH9 pool with this fee and tick spacing 1.
function usdcWethPoolId(address usdc, address weth, uint24 fee) pure returns (bytes32) {
    return keccak256(abi.encode(PoolKey(Currency.wrap(usdc), Currency.wrap(weth), fee, 1, IHooks(address(0)))));
}

/// The fee of the pool the fork tests create and seed. The live pool (fee 100) while it is still uninitialized on the
/// fork, as it was before the live run (block 334,842,302); once it exists (it is live and seeded, and its price moves
/// with every real conversion), the first uninitialized hookless USDC/WETH9 pool with tick spacing 1 and a fee within
/// 5 pips of 100. Same PoolManager, same tokens, same converter code: only the fee pips and the pool id differ, so the
/// tests keep their exact starting state (no liquidity, price at Chainlink) whatever the live pool has done since.
function forkTestFee(address stateView, address usdc, address weth) view returns (uint24) {
    for (uint24 i; i <= 10; ++i) {
        uint24 fee = i % 2 == 0 ? 100 + i / 2 : 100 - (i + 1) / 2; // 100, 99, 101, 98, 102, ...
        (uint160 sp,,,) = IStateView(stateView).getSlot0(usdcWethPoolId(usdc, weth, fee));
        if (sp == 0) return fee;
    }
    revert("fork: no uninitialized USDC/WETH9 test pool near fee 100");
}

/// A smart-wallet buyer: ERC-1271 accepts only signatures by its owner key. Etched over a live class C buyer's
/// address, so the real vault A sale and the real USDC balance belong to a wallet the test can sign for.
contract OwnedWallet {
    address public immutable owner;
    bool public immutable rejectEth;

    constructor(address o, bool r) {
        owner = o;
        rejectEth = r;
    }

    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        (address got, ECDSA.RecoverError err,) = ECDSA.tryRecover(h, sig);
        return err == ECDSA.RecoverError.NoError && got == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    receive() external payable {
        require(!rejectEth, "no ETH");
    }
}

/// Fork tests against the real Uniswap v4 deployment on Arbitrum Sepolia (PoolManager, PositionManager, Permit2,
/// StateView, V4Quoter), Circle USDC, WETH9, Chainlink ETH/USD and live vault A (class C, epoch 1: 65 sales, 4 of 5
/// ruled liable, every buyer refunded 0.016 USDC). Each test creates and seeds its own pool on the fork (see
/// forkTestFee: the live pool before it existed, a sibling pool with a neighbouring fee since) and converts the refunds
/// of class C sales that the live converter has not converted, whose 0.016 USDC is still in the buyer's wallet.
/// Runs only when FORK_RPC_URL is set:
///   FORK_RPC_URL=https://sepolia-rollup.arbitrum.io/rpc forge test --match-path test/uniswap/RefundConverter.fork.t.sol -vv
contract RefundConverterForkTest is Test, IUnlockCallback {
    address constant USDC = 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d;
    address constant WETH = 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73;
    address constant PM = 0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317;
    address constant POSM = 0xAc631556d3d4019C95769033B5E719dD77124BAc;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant STATE_VIEW = 0x9D467FA9062b6e9B1a46E26007aD82db116c67cB;
    address constant QUOTER = 0x421A00F1d80D41a8904Ba6079A92A848696f331E;
    address constant CHAINLINK_ETH_USD = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;
    address constant USDC_HOLDER = 0x66EEAB70aC52459Dd74C6AD50D578Ef76a441bbf;
    address constant VAULT_A = 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179;
    address constant VAULT_SMOKE = 0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9;
    address constant WATCHDOG = 0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95;
    address constant LIVE_CONVERTER = 0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3;
    /// the live pool: USDC/WETH9, fee 100, tick spacing 1, hookless
    bytes32 constant POOL_ID = 0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754;
    bytes32 constant RWA_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    uint256 constant CLASS_C_EPOCH = 1;
    uint256 constant REFUND = 16_000;
    uint256 constant SEED_WETH = 0.001 ether;
    int24 constant RANGE_TICKS = 500;

    BellwetherRefundConverter conv;
    uint256 ownerKey = uint256(keccak256("bellwether-fork-wallet-owner"));
    address owner;
    int256 clPrice; // Chainlink ETH/USD, 8 decimals, read at seed time
    int24 seedTick;
    uint128 seedL;
    uint256 seedUsdcIn; // USDC the seeding mint paid (must be 0)
    bytes32 poolId; // the pool these tests seed: POOL_ID while it is uninitialized, else a sibling (forkTestFee)
    uint256[] freshSales; // class C sale indices found by _s, in order
    uint256 scanNext; // the next sale index _s examines
    bool skipAll;

    function setUp() public {
        string memory rpc = vm.envOr("FORK_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            skipAll = true;
            return;
        }
        vm.createSelectFork(rpc);
        owner = vm.addr(ownerKey);
        assertEq(usdcWethPoolId(USDC, WETH, 100), POOL_ID, "the live configuration");
        uint24 fee = forkTestFee(STATE_VIEW, USDC, WETH);
        conv = new BellwetherRefundConverter(IPoolManager(PM), IUSDC3009(USDC), IWETH9(WETH), fee, 1);
        poolId = conv.poolId();
        assertEq(poolId, usdcWethPoolId(USDC, WETH, fee));
        _seed();
    }

    modifier forked() {
        vm.skip(skipAll);
        _;
    }

    // ------------------------------------------------------------------ the seed, exactly as packages/uniswap/scripts/pool.ts

    /// sqrtPriceX96 = sqrt(1e12 / px) × 2^96 with px = answer / 1e8, i.e. sqrt((1e20 << 128) / answer) << 32.
    function _sqrtPriceFromChainlink(int256 answer) internal pure returns (uint160) {
        return uint160(Math.sqrt((uint256(1e20) << 128) / uint256(answer)) << 32);
    }

    function _seed() internal {
        (, clPrice,,,) = IAggregatorV3(CHAINLINK_ETH_USD).latestRoundData();
        PoolKey memory key = conv.poolKey();
        (uint160 sp,,,) = IStateView(STATE_VIEW).getSlot0(poolId);
        assertEq(sp, 0, "the test pool starts uninitialized");
        IPoolManager(PM).initialize{gas: 1_000_000}(key, _sqrtPriceFromChainlink(clPrice));
        int24 tick;
        (sp, tick,,) = IStateView(STATE_VIEW).getSlot0(poolId);
        seedTick = tick;
        // single-sided WETH9: [tick - 500, tick] lies at or below the price, so it holds only token1
        uint160 sL = TickMath.getSqrtPriceAtTick(tick - RANGE_TICKS);
        uint160 sU = TickMath.getSqrtPriceAtTick(tick);
        seedL = uint128((SEED_WETH << 96) / (sU - sL));
        address lp = makeAddr("lp");
        vm.deal(lp, 1 ether);
        vm.startPrank(lp);
        IWETH9(WETH).deposit{value: SEED_WETH}();
        IWETH9(WETH).approve(PERMIT2, SEED_WETH);
        IPermit2(PERMIT2).approve(WETH, POSM, uint160(SEED_WETH), uint48(block.timestamp + 3600));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(key, tick - RANGE_TICKS, tick, uint256(seedL), uint128(0), uint128(SEED_WETH), lp, bytes(""));
        params[1] = abi.encode(Currency.wrap(USDC), Currency.wrap(WETH));
        uint256 pmUsdc = IUSDC3009(USDC).balanceOf(PM);
        uint256 id = IPositionManager(POSM).nextTokenId();
        uint256 g = gasleft();
        IPositionManager(POSM).modifyLiquidities{gas: 1_500_000}(abi.encode(hex"020d", params), block.timestamp + 600);
        emit log_named_uint("gas seed mint", g - gasleft());
        seedUsdcIn = IUSDC3009(USDC).balanceOf(PM) - pmUsdc;
        vm.stopPrank();
        assertEq(IPositionManager(POSM).ownerOf(id), lp, "LP NFT");
    }

    // ------------------------------------------------------------------ helpers

    /// Etch a smart wallet owned by `owner` over a live buyer address (keeps its USDC and its vault A sale).
    function _wallet(address at, bool rejectEth) internal {
        vm.etch(at, address(new OwnedWallet(owner, rejectEth)).code);
        if (IUSDC3009(USDC).balanceOf(at) < REFUND) {
            vm.prank(USDC_HOLDER);
            IUSDC3009(USDC).transfer(at, REFUND);
        }
    }

    /// The k-th class C sale (by index) whose refund is still the buyer's to convert: not converted by the live
    /// converter (no RefundConverted for it), not the watchdog's (its five were), and the buyer still holds exactly the
    /// 0.016 USDC. Picked from the chain, not hard-coded, because the live converter keeps converting.
    function _s(uint256 k) internal returns (uint256) {
        while (freshSales.length <= k) {
            require(scanNext < 65, "fork: fewer unconverted class C refunds than this test needs");
            uint256 i = scanNext++;
            IBellwetherVaultView.SaleEntry memory s = _sale(i);
            if (s.buyer == WATCHDOG) continue;
            if (LIVE_CONVERTER.code.length > 0) {
                if (BellwetherRefundConverter(payable(LIVE_CONVERTER)).converted(VAULT_A, s.buyer, s.nonce)) continue;
            }
            if (IUSDC3009(USDC).balanceOf(s.buyer) != REFUND) continue;
            freshSales.push(i);
        }
        return freshSales[k];
    }

    function _sale(uint256 index) internal view returns (IBellwetherVaultView.SaleEntry memory) {
        return IBellwetherVaultView(VAULT_A).salesPage(CLASS_C_EPOCH, index, 1)[0];
    }

    function _order(uint256 index, address assetOut, uint256 minOut) internal view returns (BellwetherRefundConverter.Order memory) {
        IBellwetherVaultView.SaleEntry memory s = _sale(index);
        return BellwetherRefundConverter.Order(VAULT_A, s.buyer, s.nonce, assetOut, minOut, 0, block.timestamp + 3600);
    }

    function _sign(BellwetherRefundConverter.Order memory o, uint256 value) internal view returns (bytes memory) {
        bytes32 sh = keccak256(abi.encode(RWA_TYPEHASH, o.buyer, address(conv), value, o.validAfter, o.validBefore, conv.orderNonce(o)));
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", IDomain(USDC).DOMAIN_SEPARATOR(), sh));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, d);
        return abi.encodePacked(r, s, v);
    }

    function _quote(uint256 amountIn) internal returns (uint256 out) {
        (out,) = IV4Quoter(QUOTER).quoteExactInputSingle(IV4Quoter.QuoteExactSingleParams(conv.poolKey(), true, uint128(amountIn), ""));
    }

    function _assertEmpty() internal view {
        assertEq(IUSDC3009(USDC).balanceOf(address(conv)), 0, "converter USDC");
        assertEq(IWETH9(WETH).balanceOf(address(conv)), 0, "converter WETH");
        assertEq(address(conv).balance, 0, "converter ETH");
    }

    /// USDC per ETH, 1e8 fixed point, implied by a swap of `usdcIn` (6 dp) for `out` wei.
    function _effPrice(uint256 usdcIn, uint256 out) internal pure returns (uint256) {
        return (usdcIn * 1e12 * 1e8) / out;
    }

    // ------------------------------------------------------------------ live vault A through the interface

    function test_fork_vaultLayout_liveVaultA() public forked {
        IBellwetherVaultView.Epoch memory ep = IBellwetherVaultView(VAULT_A).epochView(CLASS_C_EPOCH);
        assertEq(uint8(ep.status), uint8(IBellwetherVaultView.Status.Settled));
        assertEq(ep.liable, 4);
        assertEq(ep.decided, 5);
        assertEq(ep.distributeCursor, 65);
        assertEq(ep.paidOut, 65 * REFUND);
        assertEq(ep.revenue, 65 * 20_000);
        assertTrue(ep.claimant == WATCHDOG);
        assertTrue(ep.wordSet && ep.released);
        IBellwetherVaultView.SaleEntry memory s = _sale(60);
        assertEq(s.buyer, WATCHDOG);
        assertEq(s.amount, 20_000);
    }

    function test_fork_refundOf_liveVaultA_classC() public forked {
        for (uint256 i; i < 65; i += 16) {
            IBellwetherVaultView.SaleEntry memory s = _sale(i);
            (uint256 e, uint256 idx, uint256 r) = conv.refundOf(VAULT_A, s.buyer, s.nonce);
            assertEq(e, CLASS_C_EPOCH);
            assertEq(idx, i);
            assertEq(r, REFUND);
        }
        // the same sale through the wrong vault, and an unknown nonce
        IBellwetherVaultView.SaleEntry memory s0 = _sale(0);
        (,, uint256 r0) = conv.refundOf(VAULT_SMOKE, s0.buyer, s0.nonce);
        assertEq(r0, 0);
        (,, r0) = conv.refundOf(VAULT_A, s0.buyer, keccak256("nope"));
        assertEq(r0, 0);
    }

    // ------------------------------------------------------------------ the seed

    function test_fork_seed_priceAndPosition() public forked {
        (uint160 sp, int24 tick,, uint24 lpFee) = IStateView(STATE_VIEW).getSlot0(poolId);
        assertEq(lpFee, conv.fee());
        emit log_named_uint("test pool fee (pips)", lpFee);
        assertEq(sp, _sqrtPriceFromChainlink(clPrice));
        assertEq(IStateView(STATE_VIEW).getLiquidity(poolId), 0, "range ends at the price: not active until the first swap");
        assertEq(seedUsdcIn, 0, "seeded position holds 0 USDC");
        emit log_named_int("chainlink ETH/USD (1e8)", clPrice);
        emit log_named_int("seed tick", tick);
        emit log_named_uint("seed L", seedL);
        assertGt(seedL, 1e12);
    }

    // ------------------------------------------------------------------ conversions of live class C refunds

    function test_fork_convert_toETH_effectivePrice_quoterMatches() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 0);
        _wallet(o.buyer, false);
        uint256 q = _quote(REFUND);
        o.minOut = (q * 99) / 100;
        bytes memory sig = _sign(o, REFUND);
        uint256 usdc0 = IUSDC3009(USDC).balanceOf(o.buyer);
        uint256 eth0 = o.buyer.balance;
        uint256 g = gasleft();
        (bool swapped, uint256 out) = conv.convert(o, sig);
        emit log_named_uint("gas convert -> ETH", g - gasleft());
        assertTrue(swapped);
        assertEq(out, q, "V4Quoter quote == executed output");
        assertEq(o.buyer.balance - eth0, out);
        assertEq(usdc0 - IUSDC3009(USDC).balanceOf(o.buyer), REFUND);
        assertTrue(conv.converted(VAULT_A, o.buyer, o.saleNonce));
        uint256 eff = _effPrice(REFUND, out);
        emit log_named_uint("ETH out (wei)", out);
        emit log_named_uint("effective USDC/ETH (1e8)", eff);
        // within 0.5% of the Chainlink price the pool was seeded at (the buyer pays the 0.01% fee and a little impact)
        assertApproxEqRel(eff, uint256(clPrice), 0.005e18);
        _assertEmpty();
    }

    function test_fork_convert_toWETH() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), WETH, 1);
        _wallet(o.buyer, false);
        uint256 g = gasleft();
        conv.convert(o, _sign(o, REFUND));
        emit log_named_uint("gas convert -> WETH", g - gasleft());
        assertGt(IWETH9(WETH).balanceOf(o.buyer), 9e12);
        _assertEmpty();
    }

    function test_fork_receiverRejectsETH_getsWETH() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 1);
        _wallet(o.buyer, true);
        uint256 eth0 = o.buyer.balance;
        conv.convert(o, _sign(o, REFUND));
        assertEq(o.buyer.balance, eth0);
        assertGt(IWETH9(WETH).balanceOf(o.buyer), 9e12);
        _assertEmpty();
    }

    function test_fork_slippage_fallsBack_thenFreshOrderSucceeds() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 1 ether);
        _wallet(o.buyer, false);
        uint256 usdc0 = IUSDC3009(USDC).balanceOf(o.buyer);
        vm.recordLogs();
        uint256 g = gasleft();
        (bool swapped,) = conv.convert(o, _sign(o, REFUND));
        emit log_named_uint("gas fallback (slippage)", g - gasleft());
        assertFalse(swapped);
        assertEq(IUSDC3009(USDC).balanceOf(o.buyer), usdc0, "buyer still holds its 0.016 USDC");
        assertFalse(conv.converted(VAULT_A, o.buyer, o.saleNonce));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool fell;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(conv) && logs[i].topics[0] == BellwetherRefundConverter.ConversionFellBack.selector) fell = true;
        }
        assertTrue(fell);
        _assertEmpty();
        o.minOut = 1;
        o.validBefore += 1;
        (swapped,) = conv.convert(o, _sign(o, REFUND));
        assertTrue(swapped);
    }

    function test_fork_poolOutOfRange_partialFill_fallsBack() public forked {
        // the signer's floor for this sale, quoted before the pool is drained
        uint256 minOut = (_quote(REFUND) * 99) / 100;
        // drain the WETH side: swap 50 USDC through the pool with a limit 10 ticks below the seeded range; the swap
        // stops there, leaving the price out of range with no liquidity below it
        vm.prank(USDC_HOLDER);
        IUSDC3009(USDC).transfer(address(this), 50_000_000);
        IPoolManager(PM).unlock(abi.encode(uint256(50_000_000), TickMath.getSqrtPriceAtTick(seedTick - RANGE_TICKS - 10)));
        (uint160 sp, int24 t,,) = IStateView(STATE_VIEW).getSlot0(poolId);
        assertEq(sp, TickMath.getSqrtPriceAtTick(seedTick - RANGE_TICKS - 10));
        // the price sits exactly on the limit's tick boundary; v4 reports that tick or the one below it
        assertLe(t, seedTick - RANGE_TICKS - 10);
        assertGe(t, seedTick - RANGE_TICKS - 11);

        // a floored order: the pool is already below its limit, the PoolManager refuses at once (no scan)
        uint256 i0 = _s(0);
        BellwetherRefundConverter.Order memory o = _order(i0, address(0), minOut);
        _wallet(o.buyer, false);
        uint256 usdc0 = IUSDC3009(USDC).balanceOf(o.buyer);
        vm.expectEmit(true, true, true, true, address(conv));
        emit BellwetherRefundConverter.ConversionFellBack(
            VAULT_A,
            CLASS_C_EPOCH,
            o.buyer,
            i0,
            REFUND,
            abi.encodeWithSignature("PriceLimitAlreadyExceeded(uint160,uint160)", sp, conv.priceLimit(REFUND, minOut))
        );
        uint256 g = gasleft();
        conv.convert{gas: 500_000}(o, _sign(o, REFUND));
        emit log_named_uint("gas fallback (out of range, floored order)", g - gasleft());
        assertEq(IUSDC3009(USDC).balanceOf(o.buyer), usdc0);
        _assertEmpty();

        // an order without a floor: MAX_TICK_MOVE bounds the scan, nothing fills, PartialFill
        uint256 i1 = _s(1);
        BellwetherRefundConverter.Order memory z = _order(i1, address(0), 0);
        _wallet(z.buyer, false);
        vm.expectEmit(true, true, true, true, address(conv));
        emit BellwetherRefundConverter.ConversionFellBack(
            VAULT_A, CLASS_C_EPOCH, z.buyer, i1, REFUND, abi.encodeWithSelector(BellwetherRefundConverter.PartialFill.selector)
        );
        g = gasleft();
        conv.convert{gas: 500_000}(z, _sign(z, REFUND));
        emit log_named_uint("gas fallback (out of range, minOut 0, bounded scan)", g - gasleft());
        _assertEmpty();
    }

    /// The test contract as a plain v4 swapper (used only to push the pool out of range).
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == PM);
        (uint256 amt, uint160 limit) = abi.decode(data, (uint256, uint160));
        PoolKey memory key = conv.poolKey();
        BalanceDelta d = IPoolManager(PM).swap(key, SwapParams(true, -int256(amt), limit), "");
        IPoolManager(PM).sync(key.currency0);
        IUSDC3009(USDC).transfer(PM, uint256(-int256(d.amount0())));
        IPoolManager(PM).settle();
        IPoolManager(PM).take(key.currency1, address(this), uint256(int256(d.amount1())));
        return "";
    }

    function test_fork_notRefundedYet_reverts() public forked {
        MockVaultView mv = new MockVaultView();
        mv.add(owner, "s1", 20_000);
        mv.set(4, 5, 0);
        BellwetherRefundConverter.Order memory o =
            BellwetherRefundConverter.Order(address(mv), owner, "s1", address(0), 1, 0, block.timestamp + 3600);
        bytes memory sig = _sign(o, REFUND);
        vm.expectRevert(BellwetherRefundConverter.NotRefunded.selector);
        conv.convert(o, sig);
    }

    function test_fork_wrongVault_and_wrongSale() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 1);
        _wallet(o.buyer, false);
        bytes memory sig = _sign(o, REFUND);
        BellwetherRefundConverter.Order memory w = o;
        w.vault = VAULT_SMOKE;
        vm.expectRevert(BellwetherRefundConverter.NotRefunded.selector);
        conv.convert(w, sig);
        w = _order(_s(0), address(0), 1);
        w.saleNonce = _sale(_s(1)).nonce; // someone else's sale
        vm.expectRevert(BellwetherRefundConverter.NotRefunded.selector);
        conv.convert(w, sig);
        assertEq(IUSDC3009(USDC).balanceOf(o.buyer), REFUND);
    }

    function test_fork_lowGas_reverts_nothingMoves() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 1);
        _wallet(o.buyer, false);
        bytes memory sig = _sign(o, REFUND);
        vm.expectRevert(BellwetherRefundConverter.LowGas.selector);
        conv.convert{gas: 300_000}(o, sig);
        assertEq(IUSDC3009(USDC).balanceOf(o.buyer), REFUND);
    }

    function test_fork_replayedAuthorization() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 1);
        _wallet(o.buyer, false);
        bytes memory sig = _sign(o, REFUND);
        conv.convert(o, sig);
        vm.expectRevert(BellwetherRefundConverter.AlreadyConverted.selector);
        conv.convert(o, sig);
        // after a fallback, the used authorization cannot be replayed on USDC either
        BellwetherRefundConverter.Order memory f = _order(_s(1), address(0), 1 ether);
        _wallet(f.buyer, false);
        bytes memory fs = _sign(f, REFUND);
        conv.convert(f, fs);
        vm.expectRevert("FiatTokenV2: authorization is used or canceled");
        conv.convert(f, fs);
    }

    function test_fork_frontRunReceiveWithAuthorization() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 1);
        _wallet(o.buyer, false);
        bytes memory sig = _sign(o, REFUND);
        bytes32 n = conv.orderNonce(o);
        address mallory = makeAddr("mallory");
        vm.startPrank(mallory);
        vm.expectRevert("FiatTokenV2: caller must be the payee");
        IUSDC3009(USDC).receiveWithAuthorization(o.buyer, address(conv), REFUND, 0, o.validBefore, n, sig);
        (bool ok,) = USDC.call(
            abi.encodeWithSignature(
                "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)",
                o.buyer,
                mallory,
                REFUND,
                0,
                o.validBefore,
                n,
                sig
            )
        );
        assertFalse(ok, "the signature is not a TransferWithAuthorization");
        vm.expectRevert(BellwetherRefundConverter.LowGas.selector);
        conv.convert{gas: 350_000}(o, sig);
        conv.convert(o, sig); // executes the buyer's own order, paying the buyer
        vm.stopPrank();
        assertGt(o.buyer.balance, 9e12);
        assertEq(IWETH9(WETH).balanceOf(mallory) + mallory.balance + IUSDC3009(USDC).balanceOf(mallory), 0);
        // the relayer's batch skips it
        BellwetherRefundConverter.Order[] memory os = new BellwetherRefundConverter.Order[](1);
        bytes[] memory ss = new bytes[](1);
        os[0] = o;
        ss[0] = sig;
        (uint256 c, uint256 f, uint256 s) = conv.convertBatch(os, ss);
        assertEq(c + f, 0);
        assertEq(s, 1);
    }

    function test_fork_batch_fiveLiveBuyers_oneBad() public forked {
        BellwetherRefundConverter.Order[] memory os = new BellwetherRefundConverter.Order[](6);
        bytes[] memory ss = new bytes[](6);
        for (uint256 i; i < 6; ++i) {
            os[i] = _order(_s(i), address(0), 1);
            _wallet(os[i].buyer, false);
            ss[i] = _sign(os[i], REFUND);
        }
        os[5].minOut = 2; // signed minOut was 1: the nonce no longer matches the signature
        uint256 g = gasleft();
        (uint256 c, uint256 f, uint256 s) = conv.convertBatch{gas: 6 * 350_000 + 150_000}(os, ss);
        emit log_named_uint("gas convertBatch (5 good + 1 bad)", g - gasleft());
        assertEq(c, 5);
        assertEq(f, 0);
        assertEq(s, 1);
        for (uint256 i; i < 5; ++i) assertGt(os[i].buyer.balance, 9e12);
        assertEq(IUSDC3009(USDC).balanceOf(os[5].buyer), REFUND);
        _assertEmpty();
    }

    function test_fork_batch_fiveGood_gas() public forked {
        BellwetherRefundConverter.Order[] memory os = new BellwetherRefundConverter.Order[](5);
        bytes[] memory ss = new bytes[](5);
        for (uint256 i; i < 5; ++i) {
            os[i] = _order(_s(i), address(0), 1);
            _wallet(os[i].buyer, false);
            ss[i] = _sign(os[i], REFUND);
        }
        uint256 g = gasleft();
        (uint256 c,,) = conv.convertBatch{gas: 5 * 350_000 + 150_000}(os, ss);
        emit log_named_uint("gas convertBatch (5)", g - gasleft());
        assertEq(c, 5);
        _assertEmpty();
    }

    /// The watchdog (5 class C sales) as a re-entrant payee: when paid ETH for one sale it re-enters convertBatch with
    /// an order for another of its sales. The inner order is skipped, the outer conversion completes. The live
    /// converter has converted all five of the watchdog's refunds, so the test gives it back the two it spends here
    /// (this test's converter is a fresh deploy: for it, none of the five is converted yet).
    function test_fork_reentrancyFromPayee() public forked {
        vm.etch(WATCHDOG, address(new ReentrantBuyer()).code);
        ReentrantBuyer rb = ReentrantBuyer(payable(WATCHDOG));
        uint256 have = IUSDC3009(USDC).balanceOf(WATCHDOG);
        if (have < 2 * REFUND) {
            vm.prank(USDC_HOLDER);
            IUSDC3009(USDC).transfer(WATCHDOG, 2 * REFUND - have);
        }
        BellwetherRefundConverter.Order memory o1 = _order(60, address(0), 1);
        BellwetherRefundConverter.Order memory o2 = _order(61, address(0), 1);
        rb.arm(conv, o2, hex"01", 2);
        uint256 usdc0 = IUSDC3009(USDC).balanceOf(WATCHDOG);
        conv.convert(o1, hex"01");
        assertTrue(conv.converted(VAULT_A, WATCHDOG, o1.saleNonce));
        assertFalse(conv.converted(VAULT_A, WATCHDOG, o2.saleNonce));
        assertEq(usdc0 - IUSDC3009(USDC).balanceOf(WATCHDOG), REFUND);
        _assertEmpty();
        // re-entering convert directly makes the ETH send fail: paid in WETH instead
        BellwetherRefundConverter.Order memory o3 = _order(62, address(0), 1);
        rb.arm(conv, o2, hex"01", 1);
        conv.convert(o3, hex"01");
        assertGt(IWETH9(WETH).balanceOf(WATCHDOG), 9e12);
        assertFalse(conv.converted(VAULT_A, WATCHDOG, o2.saleNonce));
        _assertEmpty();
    }
}
