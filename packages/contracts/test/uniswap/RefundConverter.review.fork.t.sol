// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, Vm} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

import {BellwetherRefundConverter} from "../../src/uniswap/BellwetherRefundConverter.sol";
import {IUSDC3009, IWETH9} from "../../src/uniswap/IRefundConverterDeps.sol";
import {
    RefundConverterForkTest, IStateView, IPermit2, IPositionManager, IAggregatorV3, forkTestFee
} from "./RefundConverter.fork.t.sol";
import {UnlockGriefer} from "./RefundConverterMocks.sol";

/// Moves the price of an empty region for free: an exact-input oneForZero swap of 1 wei with no active liquidity.
contract PricePusher is IUnlockCallback {
    IPoolManager constant PM = IPoolManager(0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317);
    PoolKey key;
    int128 public d0;
    int128 public d1;

    function push(PoolKey memory k, uint160 limit) external {
        key = k;
        PM.unlock(abi.encode(limit));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        BalanceDelta d = PM.swap(key, SwapParams(false, -1, abi.decode(data, (uint160))), "");
        d0 = d.amount0();
        d1 = d.amount1();
        return "";
    }
}

/// Regression tests for docs/security/uniswap-review.md (U-1, U-3, U-4, U-6), against the real v4 deployment and live
/// vault A on an Arbitrum Sepolia fork. Run with FORK_RPC_URL set (an anvil fork is fastest):
///   FORK_RPC_URL=http://127.0.0.1:8600 forge test --match-path test/uniswap/RefundConverter.review.fork.t.sol -vv
contract RefundConverterReviewForkTest is RefundConverterForkTest {
    function _batch(uint256 from, uint256 n, uint256 minOut)
        internal
        returns (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss)
    {
        os = new BellwetherRefundConverter.Order[](n);
        ss = new bytes[](n);
        for (uint256 i; i < n; ++i) {
            os[i] = _order(_s(from + i), address(0), minOut);
            _wallet(os[i].buyer, false);
            ss[i] = _sign(os[i], REFUND);
        }
    }

    function _cool(address buyer) internal {
        vm.cool(address(conv));
        vm.cool(VAULT_A);
        vm.cool(USDC);
        vm.cool(WETH);
        vm.cool(PM);
        vm.cool(buyer);
        // the USDC and WETH implementations behind their proxies
        vm.cool(address(uint160(uint256(vm.load(USDC, 0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3)))));
        vm.cool(address(uint160(uint256(vm.load(WETH, 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)))));
    }

    function _calldataGas(bytes memory cd) internal pure returns (uint256 g) {
        for (uint256 i; i < cd.length; ++i) g += cd[i] == 0 ? 4 : 16;
    }

    /// U-1: a free push of the price 12,000 ticks above the seeded range no longer blocks conversions. Before the fix
    /// the limit was max(minOut price, tick - 10,000), which then sat above every unit of liquidity: each order fell
    /// back PartialFill while the Quoter still quoted the full output. Now the floored limit ignores the pushed tick,
    /// the first swap scans back down through the empty ticks (no token cost) and every order fills at the seed price,
    /// within the relayer's gas.
    function test_review_U1_freePricePush_ordersStillConvert() public forked {
        uint256 q = _quote(REFUND);
        uint256 minOut = (q * 99) / 100; // what the signer signs
        PricePusher p = new PricePusher();
        p.push(conv.poolKey(), TickMath.getSqrtPriceAtTick(seedTick + 12_000));
        (, int24 t,,) = IStateView(STATE_VIEW).getSlot0(poolId);
        assertGe(t, seedTick + 11_999, "pushed");
        assertEq(p.d0(), 0, "push cost 0 USDC");
        assertEq(p.d1(), 0, "push cost 0 WETH");
        assertEq(_quote(REFUND), q, "the Quoter still quotes the full output");

        (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss) = _batch(0, 3, minOut);
        _cool(os[0].buyer);
        uint256 g = gasleft();
        // the relayer's execution gas for 3 orders (350k x n + 300k), minus intrinsic and calldata gas
        bytes memory cd = abi.encodeCall(BellwetherRefundConverter.convertBatch, (os, ss));
        (uint256 c, uint256 f, uint256 s) =
            conv.convertBatch{gas: 350_000 * 3 + 300_000 - 21_000 - _calldataGas(cd)}(os, ss);
        emit log_named_uint("gas convertBatch(3) after a 12,000-tick push", g - gasleft());
        assertEq(c, 3, "all converted");
        assertEq(f + s, 0);
        for (uint256 i; i < 3; ++i) assertGe(os[i].buyer.balance, minOut);
        (, int24 t2,,) = IStateView(STATE_VIEW).getSlot0(poolId);
        assertLe(t2, seedTick, "the price is back in the seeded range");
        _assertEmpty();
    }

    /// U-1/U-3: a push far enough that the scan needs more gas than the caller gave makes the order revert (state (c),
    /// OrderSkipped in a batch): its authorization stays unused, so it converts once a relay brings enough gas.
    function test_review_U1_farPush_outOfGas_isSkippedNotBurned() public forked {
        uint256 minOut = (_quote(REFUND) * 99) / 100;
        PricePusher p = new PricePusher();
        p.push(conv.poolKey(), TickMath.getSqrtPriceAtTick(seedTick + 60_000));
        (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss) = _batch(0, 1, minOut);
        (uint256 c, uint256 f, uint256 s) = conv.convertBatch{gas: 650_000}(os, ss);
        assertEq(c + f, 0);
        assertEq(s, 1);
        assertFalse(IUSDC3009(USDC).authorizationState(os[0].buyer, conv.orderNonce(os[0])), "authorization unused");
        assertEq(IUSDC3009(USDC).balanceOf(os[0].buyer), REFUND);
        uint256 g = gasleft();
        (c,,) = conv.convertBatch{gas: 8_000_000}(os, ss);
        emit log_named_uint("gas convertBatch(1) after a 60,000-tick push", g - gasleft());
        assertEq(c, 1, "converts with enough gas");
        _assertEmpty();
    }

    /// U-3: calling convert from inside one's own PoolManager unlock no longer forces the fallback (it reverts
    /// PoolManagerUnlocked); the authorization stays unused and the order converts when relayed normally.
    function test_review_U3_convertInsideUnlock_reverts() public forked {
        uint256 minOut = (_quote(REFUND) * 99) / 100;
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), minOut);
        _wallet(o.buyer, false);
        bytes memory sig = _sign(o, REFUND);
        UnlockGriefer g = new UnlockGriefer(IPoolManager(PM));
        vm.expectRevert(BellwetherRefundConverter.PoolManagerUnlocked.selector);
        g.grief(conv, o, sig);
        assertFalse(IUSDC3009(USDC).authorizationState(o.buyer, conv.orderNonce(o)));
        (bool swapped,) = conv.convert(o, sig);
        assertTrue(swapped);
        _assertEmpty();
    }

    /// U-4: a one-order chunk under the relayer's new gas rule converts even after a large Arbitrum L1 poster charge.
    /// The tx limit is 350k x 1 + 300k execution (plus 1.5x the NodeInterface L1 estimate, not counted here); call gas
    /// is that minus intrinsic, calldata and 60,000 poster gas (about 5x the 12,624 measured on 4 Dec), with every
    /// touched account cold. The old rule (a 500k limit) skips it LowGas at 25,000 poster gas.
    function test_review_U4_singleOrderChunk_gasRule() public forked {
        (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss) = _batch(0, 1, 1);
        uint256 cdGas = _calldataGas(abi.encodeCall(BellwetherRefundConverter.convertBatch, (os, ss)));

        uint256 snap = vm.snapshotState();
        _cool(os[0].buyer);
        (uint256 c, uint256 f, uint256 s) = conv.convertBatch{gas: 500_000 - 21_000 - cdGas - 25_000}(os, ss);
        assertEq(c, 0, "old rule: not converted");
        assertEq(f, 0);
        assertEq(s, 1, "old rule: skipped LowGas");
        vm.revertToState(snap);

        _cool(os[0].buyer);
        (c, f, s) = conv.convertBatch{gas: 350_000 + 300_000 - 21_000 - cdGas - 60_000}(os, ss);
        assertEq(c, 1, "new rule: converted");
        assertEq(f + s, 0);
        _assertEmpty();
    }

    /// U-6: a buyer that rejects ETH is paid WETH9, and RefundConverted now says WETH9 (it said native ETH).
    function test_review_U6_rejectEth_eventNamesWeth() public forked {
        BellwetherRefundConverter.Order memory o = _order(_s(0), address(0), 1);
        _wallet(o.buyer, true);
        vm.recordLogs();
        (, uint256 out) = conv.convert(o, _sign(o, REFUND));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        address logged = address(1);
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(conv) && logs[i].topics[0] == BellwetherRefundConverter.RefundConverted.selector) {
                (,, logged,) = abi.decode(logs[i].data, (uint256, uint256, address, uint256));
            }
        }
        assertEq(logged, WETH, "event names WETH9");
        assertEq(IWETH9(WETH).balanceOf(o.buyer), out);
        _assertEmpty();
    }
}

/// U-2: the seed's range comes from Chainlink, not from the pool's slot0. Someone initializes the public pool id first
/// at 10 USDC/ETH. pool.ts now refuses a pool more than 100 ticks from Chainlink; this test covers the second line, a
/// front-run between that check and the mint: the range [chainlink tick - 500, chainlink tick] is below the attacker's
/// price, holds only WETH9 and sells it at the Chainlink price, so buying it costs real USDC (before the fix the
/// range sat at the attacker's price and 0.001 WETH went for 0.0103 USDC). A price pushed below the range makes the
/// mint revert, since the range would then need USDC and amount0Max is 0. The live pool has existed since the live run,
/// so on a fork after it these tests play the scenario on the uninitialized sibling pool forkTestFee picks (same
/// tokens, tick spacing and PoolManager, a neighbouring fee); before it, on the live pool id itself.
contract RefundConverterSeedForkTest is Test, IUnlockCallback {
    address constant USDC = 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d;
    address constant WETH = 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73;
    address constant PM = 0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317;
    address constant POSM = 0xAc631556d3d4019C95769033B5E719dD77124BAc;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant STATE_VIEW = 0x9D467FA9062b6e9B1a46E26007aD82db116c67cB;
    address constant CHAINLINK_ETH_USD = 0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165;
    address constant USDC_HOLDER = 0x66EEAB70aC52459Dd74C6AD50D578Ef76a441bbf;
    BellwetherRefundConverter conv;
    bytes32 poolId;
    bool skipAll;

    function setUp() public {
        string memory rpc = vm.envOr("FORK_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            skipAll = true;
            return;
        }
        vm.createSelectFork(rpc);
        conv = new BellwetherRefundConverter(IPoolManager(PM), IUSDC3009(USDC), IWETH9(WETH), forkTestFee(STATE_VIEW, USDC, WETH), 1);
        poolId = conv.poolId();
        (uint160 sp,,,) = IStateView(STATE_VIEW).getSlot0(poolId);
        assertEq(sp, 0, "the pool the front-runner initializes first");
    }

    function _clTick() internal view returns (int24, int256) {
        (, int256 answer,,,) = IAggregatorV3(CHAINLINK_ETH_USD).latestRoundData();
        uint160 sp = uint160(Math.sqrt((uint256(1e20) << 128) / uint256(answer)) << 32);
        return (TickMath.getTickAtSqrtPrice(sp), answer);
    }

    /// pool.ts's mint, with the range it now computes: [min(chainlink tick, pool tick) - 500, min(...)]
    function _mint(PoolKey memory key, int24 top, bool expectFail) internal {
        uint160 sL = TickMath.getSqrtPriceAtTick(top - 500);
        uint160 sU = TickMath.getSqrtPriceAtTick(top);
        uint128 L = uint128((uint256(0.001 ether) << 96) / (sU - sL));
        address deployer = makeAddr("deployer");
        vm.deal(deployer, 1 ether);
        vm.startPrank(deployer);
        IWETH9(WETH).deposit{value: 0.001 ether}();
        IWETH9(WETH).approve(PERMIT2, 0.001 ether);
        IPermit2(PERMIT2).approve(WETH, POSM, uint160(0.001 ether), uint48(block.timestamp + 3600));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(key, top - 500, top, uint256(L), uint128(0), uint128(0.001 ether), deployer, bytes(""));
        params[1] = abi.encode(Currency.wrap(USDC), Currency.wrap(WETH));
        if (expectFail) vm.expectRevert();
        IPositionManager(POSM).modifyLiquidities{gas: 1_500_000}(abi.encode(hex"020d", params), block.timestamp + 600);
        vm.stopPrank();
    }

    function test_review_U2_preInitializedHigh_rangeFromChainlink_soldAtChainlink() public {
        vm.skip(skipAll);
        PoolKey memory key = conv.poolKey();
        (int24 cl, int256 answer) = _clTick();
        vm.prank(makeAddr("mallory"));
        IPoolManager(PM).initialize(key, uint160(Math.sqrt(uint256(1e11)) << 96)); // 10 USDC/ETH
        (, int24 poolTick,,) = IStateView(STATE_VIEW).getSlot0(poolId);
        assertGt(poolTick, cl + 40_000, "the attacker's price");
        int24 top = cl < poolTick ? cl : poolTick;
        uint256 pmUsdc = IUSDC3009(USDC).balanceOf(PM);
        _mint(key, top, false);
        assertEq(IUSDC3009(USDC).balanceOf(PM), pmUsdc, "0 USDC paid");

        vm.prank(USDC_HOLDER);
        IUSDC3009(USDC).transfer(address(this), 20_000);
        IPoolManager(PM).unlock(abi.encode(key, uint256(20_000)));
        uint256 got = IWETH9(WETH).balanceOf(address(this));
        uint256 oracle = (uint256(20_000) * 1e20) / uint256(answer);
        emit log_named_uint("WETH for 0.02 USDC", got);
        emit log_named_uint("Chainlink-implied", oracle);
        assertLe(got, (oracle * 10_002) / 10_000, "bought at the Chainlink price, not the attacker's");
        assertEq(IUSDC3009(USDC).balanceOf(address(this)), 0, "the whole 0.02 USDC was paid");
    }

    function test_review_U2_pushedBelowRange_mintReverts() public {
        vm.skip(skipAll);
        PoolKey memory key = conv.poolKey();
        (int24 cl,) = _clTick();
        IPoolManager(PM).initialize(key, TickMath.getSqrtPriceAtTick(cl - 300)); // inside the would-be range
        uint256 pmUsdc = IUSDC3009(USDC).balanceOf(PM);
        _mint(key, cl, true);
        assertEq(IUSDC3009(USDC).balanceOf(PM), pmUsdc);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, uint256 amt) = abi.decode(data, (PoolKey, uint256));
        BalanceDelta d = IPoolManager(PM).swap(key, SwapParams(true, -int256(amt), TickMath.MIN_SQRT_PRICE + 1), "");
        IPoolManager(PM).sync(key.currency0);
        IUSDC3009(USDC).transfer(PM, uint256(-int256(d.amount0())));
        IPoolManager(PM).settle();
        IPoolManager(PM).take(key.currency1, address(this), uint256(int256(d.amount1())));
        return "";
    }
}
