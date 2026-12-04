// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, Vm} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {BellwetherRefundConverter} from "../../src/uniswap/BellwetherRefundConverter.sol";
import {IUSDC3009, IWETH9} from "../../src/uniswap/IRefundConverterDeps.sol";
import {
    MockUSDC3009,
    MockWETH9,
    MockPoolManager,
    MockVaultView,
    RejectingBuyer,
    GasBurningBuyer,
    ReentrantBuyer,
    UnlockGriefer
} from "./RefundConverterMocks.sol";

/// Unit tests, no network: a mock PoolManager (full fill, partial fill, low or zero output, revert), a mock vault, a
/// mock EIP-3009 USDC. Every path also checks that the converter ends holding 0 USDC, 0 WETH and 0 ETH.
contract RefundConverterTest is Test {
    // Shared with packages/uniswap/test/order.test.ts: the TypeScript order hash and EIP-712 digest must match these.
    address constant V_CONVERTER = 0x1234567890123456789012345678901234567890;
    address constant V_USDC = 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d;
    address constant V_WETH = 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73;
    address constant V_PM = 0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317;
    bytes32 constant V_ORDER_NONCE = 0x2a4e134f0a6f0d42b34e6ae576a31dc95e837f017b5836443c8b4f20c9b50276;
    bytes32 constant V_DIGEST = 0xe749d172af208c6849ab5e2f08d451b33565e8331db000a09d413367986af5f5;
    bytes32 constant V_POOL_ID = 0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754;

    uint256 constant REFUND = 16_000; // 0.016 USDC: 0.02 × 4/5
    uint256 constant RATE = 617_000_000; // WETH wei per USDC unit (~1,620 USDC/ETH)

    MockUSDC3009 usdc;
    MockWETH9 weth;
    MockPoolManager pm;
    MockVaultView vault;
    BellwetherRefundConverter conv;

    uint256 bk = uint256(keccak256("bellwether-unit-buyer"));
    address buyer;
    address relayer = makeAddr("relayer");

    function setUp() public {
        // USDC must sort below WETH (currency0): deploy until it does
        weth = new MockWETH9();
        usdc = new MockUSDC3009();
        while (address(usdc) > address(weth)) usdc = new MockUSDC3009();
        pm = new MockPoolManager();
        pm.setRate(RATE);
        vm.deal(address(this), 100 ether);
        weth.deposit{value: 10 ether}();
        weth.transfer(address(pm), 10 ether); // pool liquidity
        vault = new MockVaultView();
        conv = new BellwetherRefundConverter(IPoolManager(address(pm)), IUSDC3009(address(usdc)), IWETH9(address(weth)), 100, 1);
        buyer = vm.addr(bk);
    }

    // ------------------------------------------------------------------ helpers

    function _refunded(address b, bytes32 sn) internal returns (uint256 index) {
        index = vault.add(b, sn, 20_000);
        vault.set(4, 5, uint32(index + 1));
        usdc.mint(b, REFUND); // the vault pushed the refund
    }

    function _order(address b, bytes32 sn, address out, uint256 minOut)
        internal
        view
        returns (BellwetherRefundConverter.Order memory)
    {
        return BellwetherRefundConverter.Order(address(vault), b, sn, out, minOut, 0, block.timestamp + 3600);
    }

    function _digest(BellwetherRefundConverter.Order memory o, uint256 value) internal view returns (bytes32) {
        bytes32 sh = keccak256(
            abi.encode(usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), o.buyer, address(conv), value, o.validAfter, o.validBefore, conv.orderNonce(o))
        );
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), sh));
    }

    function _sign(BellwetherRefundConverter.Order memory o) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(bk, _digest(o, REFUND));
        return abi.encodePacked(r, s, v);
    }

    function _assertEmpty() internal view {
        assertEq(usdc.balanceOf(address(conv)), 0, "converter USDC");
        assertEq(weth.balanceOf(address(conv)), 0, "converter WETH");
        assertEq(address(conv).balance, 0, "converter ETH");
    }

    function _one(BellwetherRefundConverter.Order memory o, bytes memory s)
        internal
        pure
        returns (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss)
    {
        os = new BellwetherRefundConverter.Order[](1);
        ss = new bytes[](1);
        os[0] = o;
        ss[0] = s;
    }

    // ------------------------------------------------------------------ config and vectors

    function test_constructor_requiresUsdcCurrency0() public {
        vm.expectRevert(BellwetherRefundConverter.BadConfig.selector);
        new BellwetherRefundConverter(IPoolManager(address(pm)), IUSDC3009(address(weth)), IWETH9(address(usdc)), 100, 1);
        vm.expectRevert(BellwetherRefundConverter.BadConfig.selector);
        new BellwetherRefundConverter(IPoolManager(address(pm)), IUSDC3009(address(usdc)), IWETH9(address(weth)), 100, 0);
    }

    function test_poolKey_and_liveId() public {
        PoolKey memory k = conv.poolKey();
        assertEq(Currency.unwrap(k.currency0), address(usdc));
        assertEq(Currency.unwrap(k.currency1), address(weth));
        assertEq(k.fee, 100);
        assertEq(k.tickSpacing, 1);
        assertEq(address(k.hooks), address(0));
        assertEq(conv.poolId(), keccak256(abi.encode(k)));
        // with the live addresses, the id is the spec's pool 0xad77…7754
        BellwetherRefundConverter live = new BellwetherRefundConverter(IPoolManager(V_PM), IUSDC3009(V_USDC), IWETH9(V_WETH), 100, 1);
        assertEq(live.poolId(), V_POOL_ID);
    }

    function _vectorOrder() internal pure returns (BellwetherRefundConverter.Order memory) {
        return BellwetherRefundConverter.Order({
            vault: 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179,
            buyer: 0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447,
            saleNonce: 0x067a9814c102a59bd95a0da4ab89201c77f09eccd6fab306bbec59f4567c597a,
            assetOut: address(0),
            minOut: 9_800_000_000_000,
            validAfter: 0,
            validBefore: 1_796_400_000
        });
    }

    /// The order hash and the USDC EIP-712 digest for a fixed order, at a fixed converter address on chain 421614.
    /// packages/uniswap/test/order.test.ts asserts the same two constants from TypeScript.
    function test_orderNonce_and_digest_vector() public {
        vm.chainId(421614);
        deployCodeTo(
            "BellwetherRefundConverter.sol:BellwetherRefundConverter", abi.encode(V_PM, V_USDC, V_WETH, uint24(100), int24(1)), V_CONVERTER
        );
        BellwetherRefundConverter c = BellwetherRefundConverter(payable(V_CONVERTER));
        BellwetherRefundConverter.Order memory o = _vectorOrder();
        bytes32 n = c.orderNonce(o);
        assertEq(
            n,
            keccak256(abi.encode(uint256(421614), V_CONVERTER, o.vault, o.buyer, o.saleNonce, o.assetOut, o.minOut, o.validAfter, o.validBefore))
        );
        bytes32 ds = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("USD Coin"),
                keccak256("2"),
                uint256(421614),
                V_USDC
            )
        );
        bytes32 sh = keccak256(
            abi.encode(
                keccak256("ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"),
                o.buyer,
                V_CONVERTER,
                uint256(16_000),
                o.validAfter,
                o.validBefore,
                n
            )
        );
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", ds, sh));
        emit log_named_bytes32("vector orderNonce", n);
        emit log_named_bytes32("vector digest", d);
        assertEq(n, V_ORDER_NONCE, "orderNonce vector");
        assertEq(d, V_DIGEST, "digest vector");
        // any field change changes the nonce
        o.minOut -= 1;
        assertTrue(c.orderNonce(o) != n);
    }

    // ------------------------------------------------------------------ refundOf

    function test_refundOf_branches() public {
        (uint256 e, uint256 i, uint256 r) = conv.refundOf(address(vault), buyer, "none");
        assertEq(e + i + r, 0, "unknown sale");
        vault.add(buyer, "s0", 20_000);
        vault.add(buyer, "s1", 20_000);
        vault.set(0, 0, 0);
        (,, r) = conv.refundOf(address(vault), buyer, "s1");
        assertEq(r, 0, "not ruled");
        vault.set(4, 5, 1);
        (e, i, r) = conv.refundOf(address(vault), buyer, "s1");
        assertEq(e, 7);
        assertEq(i, 1);
        assertEq(r, 0, "cursor not past index");
        vault.set(4, 5, 2);
        (,, r) = conv.refundOf(address(vault), buyer, "s1");
        assertEq(r, REFUND);
        vault.set(0, 5, 2);
        (,, r) = conv.refundOf(address(vault), buyer, "s1");
        assertEq(r, 0, "liable 0");
        vault.set(4, 5, 2);
        vault.setLie(true);
        (,, r) = conv.refundOf(address(vault), buyer, "s1");
        assertEq(r, 0, "salesPage disagrees with saleOf");
    }

    // ------------------------------------------------------------------ success

    function test_convert_toETH() public {
        uint256 idx = _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), REFUND * RATE);
        bytes memory sig = _sign(o);
        vm.expectEmit(true, true, true, true, address(conv));
        emit BellwetherRefundConverter.RefundConverted(address(vault), 7, buyer, idx, REFUND, address(0), REFUND * RATE);
        vm.prank(relayer);
        (bool swapped, uint256 out) = conv.convert(o, sig);
        assertTrue(swapped);
        assertEq(out, REFUND * RATE);
        assertEq(buyer.balance, REFUND * RATE);
        assertEq(usdc.balanceOf(buyer), 0);
        assertEq(usdc.balanceOf(address(pm)), REFUND);
        assertTrue(conv.converted(address(vault), buyer, "s1"));
        _assertEmpty();
    }

    function test_convert_toWETH() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(weth), 1);
        conv.convert(o, _sign(o));
        assertEq(weth.balanceOf(buyer), REFUND * RATE);
        assertEq(buyer.balance, 0);
        _assertEmpty();
    }

    function test_convert_buyerRejectsETH_getsWETH() public {
        address b = address(new RejectingBuyer());
        _refunded(b, "s1");
        BellwetherRefundConverter.Order memory o = _order(b, "s1", address(0), 1);
        // review finding U-6: the event names the asset actually paid (WETH9), not the one the order asked for (ETH)
        vm.expectEmit(true, true, true, true, address(conv));
        emit BellwetherRefundConverter.RefundConverted(address(vault), 7, b, 0, REFUND, address(weth), REFUND * RATE);
        (bool swapped,) = conv.convert(o, hex"01");
        assertTrue(swapped);
        assertEq(b.balance, 0);
        assertEq(weth.balanceOf(b), REFUND * RATE);
        _assertEmpty();
    }

    function test_convert_gasBurningBuyer_getsWETH_withinBudget() public {
        address b = address(new GasBurningBuyer());
        _refunded(b, "s1");
        BellwetherRefundConverter.Order memory o = _order(b, "s1", address(0), 1);
        uint256 g = gasleft();
        conv.convert{gas: 600_000}(o, hex"01");
        assertLt(g - gasleft(), 600_000);
        assertEq(weth.balanceOf(b), REFUND * RATE);
        _assertEmpty();
    }

    // ------------------------------------------------------------------ fallbacks (USDC back, same tx)

    function _assertFellBack(BellwetherRefundConverter.Order memory o, bytes memory reason) internal {
        bytes memory sig = _sign(o);
        vm.expectEmit(true, true, true, true, address(conv));
        emit BellwetherRefundConverter.ConversionFellBack(address(vault), 7, buyer, 0, REFUND, reason);
        (bool swapped, uint256 out) = conv.convert(o, sig);
        assertFalse(swapped);
        assertEq(out, 0);
        assertEq(usdc.balanceOf(buyer), REFUND, "buyer keeps its USDC");
        assertEq(buyer.balance, 0);
        assertFalse(conv.converted(address(vault), buyer, o.saleNonce));
        assertTrue(usdc.authorizationState(buyer, conv.orderNonce(o)), "the authorization was used");
        _assertEmpty();
    }

    function test_fallback_slippage_thenFreshOrderSucceeds() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), REFUND * RATE + 1);
        _assertFellBack(o, abi.encodeWithSelector(BellwetherRefundConverter.Slippage.selector, REFUND * RATE, REFUND * RATE + 1));
        // the same signature cannot be replayed (EIP-3009 nonce used)
        bytes memory sig = _sign(o);
        vm.expectRevert("FiatTokenV2: authorization is used or canceled");
        conv.convert(o, sig);
        // a fresh order (new minOut => new nonce) converts
        o.minOut = REFUND * RATE;
        conv.convert(o, _sign(o));
        assertEq(buyer.balance, REFUND * RATE);
        _assertEmpty();
    }

    function test_fallback_partialFill() public {
        _refunded(buyer, "s1");
        pm.setMode(MockPoolManager.Mode.Partial);
        _assertFellBack(_order(buyer, "s1", address(0), 1), abi.encodeWithSelector(BellwetherRefundConverter.PartialFill.selector));
    }

    function test_fallback_poolReverts() public {
        _refunded(buyer, "s1");
        pm.setMode(MockPoolManager.Mode.Revert);
        _assertFellBack(_order(buyer, "s1", address(0), 1), abi.encodeWithSelector(MockPoolManager.PoolBroken.selector));
    }

    function test_fallback_lowOutput() public {
        _refunded(buyer, "s1");
        pm.setMode(MockPoolManager.Mode.LowOut);
        _assertFellBack(
            _order(buyer, "s1", address(weth), 1000), abi.encodeWithSelector(BellwetherRefundConverter.Slippage.selector, 1, 1000)
        );
    }

    function test_fallback_zeroOutput_evenWithMinOutZero() public {
        _refunded(buyer, "s1");
        pm.setMode(MockPoolManager.Mode.ZeroOut);
        _assertFellBack(_order(buyer, "s1", address(0), 0), abi.encodeWithSelector(BellwetherRefundConverter.Slippage.selector, 0, 0));
    }

    // ------------------------------------------------------------------ price limit (bounded tick scan)

    function test_priceLimit_fromMinOut_or_floor() public {
        int24 t = 202_494;
        uint160 sp = TickMath.getSqrtPriceAtTick(t) + 1;
        pm.setSlot0(sp, t);
        uint160 floor = TickMath.getSqrtPriceAtTick(t - 10_000);
        assertEq(conv.priceLimit(REFUND, 0), floor, "minOut 0: floor");
        assertEq(conv.priceLimit(REFUND, 1), uint160(Math.sqrt(Math.mulDiv(1, 1 << 192, REFUND))), "tiny minOut: its own price");
        uint256 minOut = 9_800_000_000_000; // ~1,633 USDC/ETH for 0.016 USDC
        uint160 want = uint160(Math.sqrt(Math.mulDiv(minOut, 1 << 192, REFUND)));
        assertGt(want, floor);
        assertLt(want, sp);
        assertEq(conv.priceLimit(REFUND, minOut), want);
        // a minOut the pool cannot meet even at its current price gives a limit above it
        assertGt(conv.priceLimit(REFUND, 1 ether), sp);
        // an absurd minOut overflows (inside convert's try, so it falls back)
        vm.expectRevert();
        conv.priceLimit(1, 2 ** 70);
    }

    /// Review finding U-1: a price pushed far above the liquidity (free while that region is empty) must not move a
    /// floored order's limit. Before the fix the limit was max(minOut price, tick - 10,000), so a push of more than
    /// 10,000 ticks put it above the liquidity and every order fell back PartialFill.
    function test_priceLimit_withFloor_ignoresPushedPrice() public {
        uint256 minOut = 9_800_000_000_000;
        int24 t = 202_494;
        pm.setSlot0(TickMath.getSqrtPriceAtTick(t), t);
        uint160 atSeed = conv.priceLimit(REFUND, minOut);
        pm.setSlot0(TickMath.getSqrtPriceAtTick(t + 12_000), t + 12_000);
        assertEq(conv.priceLimit(REFUND, minOut), atSeed, "the push does not move the limit");
        assertLt(conv.priceLimit(REFUND, minOut), TickMath.getSqrtPriceAtTick(t), "still below the seeded price");
        pm.setSlot0(TickMath.MAX_SQRT_PRICE - 1, TickMath.MAX_TICK - 1);
        assertEq(conv.priceLimit(REFUND, minOut), atSeed);
    }

    function test_fallback_absurdMinOut_overflow() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), type(uint256).max);
        (bool swapped,) = conv.convert(o, _sign(o));
        assertFalse(swapped);
        assertEq(usdc.balanceOf(buyer), REFUND);
        _assertEmpty();
    }

    function test_convert_usesPriceLimit() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 5e12);
        conv.convert(o, _sign(o));
        assertEq(pm.lastLimit(), conv.priceLimit(REFUND, 5e12));
    }

    function test_fallback_poolPriceAlreadyBelowLimit() public {
        _refunded(buyer, "s1");
        int24 t = 200_000;
        pm.setSlot0(TickMath.getSqrtPriceAtTick(t), t);
        // the minOut implies a price above the pool's: the PoolManager refuses before swapping
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1 ether);
        uint160 lim = conv.priceLimit(REFUND, 1 ether);
        _assertFellBack(
            o,
            abi.encodeWithSelector(MockPoolManager.PriceLimitAlreadyExceeded.selector, TickMath.getSqrtPriceAtTick(t), lim)
        );
    }

    // ------------------------------------------------------------------ reverts (state (c): nothing moves)

    /// Review finding U-3: a holder of a signed order calls convert from inside its own PoolManager unlock. Before the
    /// fix the converter's unlock failed AlreadyUnlocked inside the try, so convert fell back and burned the buyer's
    /// authorization whatever the gas; now it reverts and the authorization stays unused.
    function test_revert_insideCallersUnlock_authorizationUnused() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        UnlockGriefer g = new UnlockGriefer(IPoolManager(address(pm)));
        vm.expectRevert(BellwetherRefundConverter.PoolManagerUnlocked.selector);
        g.grief(conv, o, sig);
        assertFalse(usdc.authorizationState(buyer, conv.orderNonce(o)), "authorization unused");
        assertEq(usdc.balanceOf(buyer), REFUND);
        // the order still converts when relayed normally
        (bool swapped,) = conv.convert(o, sig);
        assertTrue(swapped);
        _assertEmpty();
    }

    /// Review findings U-1/U-3: a swap that runs out of gas (a long tick scan after a price push, or a caller that
    /// chose too little gas) reverts the whole convert (state (c)) instead of falling back: the authorization stays
    /// unused. In a batch it is an OrderSkipped.
    function test_outOfGasInSwap_revertsNotFallback() public {
        _refunded(buyer, "s1");
        pm.setMode(MockPoolManager.Mode.BurnGas);
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        vm.expectRevert(BellwetherRefundConverter.LowGas.selector);
        conv.convert{gas: 2_000_000}(o, sig);
        assertFalse(usdc.authorizationState(buyer, conv.orderNonce(o)));
        (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss) = _one(o, sig);
        vm.expectEmit(true, true, false, true, address(conv));
        emit BellwetherRefundConverter.OrderSkipped(buyer, conv.orderNonce(o), abi.encodeWithSelector(BellwetherRefundConverter.LowGas.selector));
        (uint256 c, uint256 f, uint256 sk) = conv.convertBatch{gas: 5_000_000}(os, ss);
        assertEq(c + f, 0);
        assertEq(sk, 1);
        assertFalse(usdc.authorizationState(buyer, conv.orderNonce(o)));
        assertEq(usdc.balanceOf(buyer), REFUND);
        _assertEmpty();
        pm.setMode(MockPoolManager.Mode.Full);
        (bool swapped,) = conv.convert(o, sig);
        assertTrue(swapped);
    }

    function test_revert_badAsset() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(usdc), 1);
        bytes memory sig = _sign(o);
        vm.expectRevert(BellwetherRefundConverter.BadAsset.selector);
        conv.convert(o, sig);
    }

    function test_revert_notRefundedYet() public {
        vault.add(buyer, "s1", 20_000);
        vault.set(4, 5, 0);
        usdc.mint(buyer, REFUND);
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        vm.expectRevert(BellwetherRefundConverter.NotRefunded.selector);
        conv.convert(o, sig);
        assertEq(usdc.balanceOf(buyer), REFUND);
    }

    function test_revert_wrongSale() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s2", address(0), 1);
        bytes memory sig = _sign(o);
        vm.expectRevert(BellwetherRefundConverter.NotRefunded.selector);
        conv.convert(o, sig);
    }

    /// The buyer signed for vault X; the relayer swaps in another vault where the buyer also has a refund: the nonce
    /// no longer matches the signature.
    function test_revert_wrongVault_signatureBound() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        MockVaultView other = new MockVaultView();
        other.add(buyer, "s1", 20_000);
        other.set(4, 5, 1);
        o.vault = address(other);
        vm.expectRevert("FiatTokenV2: invalid signature");
        conv.convert(o, sig);
        // and a non-vault address reverts without pulling anything
        o.vault = address(0xBEEF);
        vm.expectRevert();
        conv.convert(o, sig);
        assertEq(usdc.balanceOf(buyer), REFUND);
    }

    /// A fake "vault" can only make a buyer swap its own USDC under its own signed terms.
    function test_fakeVault_onlySwapsBuyersOwnSignedRefund() public {
        MockVaultView fake = new MockVaultView();
        fake.add(buyer, "x", 20_000);
        fake.set(5, 5, 1); // claims a 100% refund of 0.02
        usdc.mint(buyer, 20_000);
        BellwetherRefundConverter.Order memory o =
            BellwetherRefundConverter.Order(address(fake), buyer, "x", address(0), 1, 0, block.timestamp + 3600);
        bytes32 sh = keccak256(
            abi.encode(usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), buyer, address(conv), uint256(20_000), 0, o.validBefore, conv.orderNonce(o))
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(bk, keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), sh)));
        conv.convert(o, abi.encodePacked(r, s, v));
        assertEq(buyer.balance, 20_000 * RATE);
        _assertEmpty();
    }

    function test_revert_lowGas_nothingMoves() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        vm.expectRevert(BellwetherRefundConverter.LowGas.selector);
        conv.convert{gas: 390_000}(o, sig);
        assertEq(usdc.balanceOf(buyer), REFUND);
        assertFalse(usdc.authorizationState(buyer, conv.orderNonce(o)));
    }

    function test_revert_expired() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        vm.warp(o.validBefore);
        vm.expectRevert("FiatTokenV2: authorization is expired");
        conv.convert(o, sig);
    }

    function test_revert_blacklistedBuyer_onFallback_revertsWhole() public {
        _refunded(buyer, "s1");
        pm.setMode(MockPoolManager.Mode.Revert);
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        usdc.setBlacklisted(buyer, true);
        vm.expectRevert("Blacklistable: account is blacklisted");
        conv.convert(o, sig);
    }

    // ------------------------------------------------------------------ replay and front-running

    function test_replay_afterSuccess() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), 1);
        bytes memory sig = _sign(o);
        conv.convert(o, sig);
        vm.expectRevert(BellwetherRefundConverter.AlreadyConverted.selector);
        conv.convert(o, sig);
        // a fresh order for the same sale is refused too, even if the buyer was given more USDC
        usdc.mint(buyer, REFUND);
        o.validBefore += 1;
        bytes memory sig2 = _sign(o);
        vm.expectRevert(BellwetherRefundConverter.AlreadyConverted.selector);
        conv.convert(o, sig2);
    }

    /// A third party who sees the signature can neither consume it on USDC directly nor redirect it; submitting it
    /// to the converter first just executes the buyer's own order, and the relayer's copy is skipped.
    function test_frontRun_thirdParty() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), REFUND * RATE);
        bytes memory sig = _sign(o);
        address mallory = makeAddr("mallory");
        bytes32 n = conv.orderNonce(o);

        vm.startPrank(mallory);
        // receiveWithAuthorization: only the payee (the converter) may submit it
        vm.expectRevert("FiatTokenV2: caller must be the payee");
        usdc.receiveWithAuthorization(buyer, address(conv), REFUND, 0, o.validBefore, n, sig);
        // the same signature does not verify as a TransferWithAuthorization (different typehash)
        vm.expectRevert("FiatTokenV2: invalid signature");
        usdc.transferWithAuthorization(buyer, address(conv), REFUND, 0, o.validBefore, n, sig);
        vm.expectRevert("FiatTokenV2: invalid signature");
        usdc.transferWithAuthorization(buyer, mallory, REFUND, 0, o.validBefore, n, sig);
        // a low-gas submission cannot force the fallback
        vm.expectRevert(BellwetherRefundConverter.LowGas.selector);
        conv.convert{gas: 380_000}(o, sig);
        // a full submission executes the buyer's order exactly
        conv.convert(o, sig);
        vm.stopPrank();
        assertEq(buyer.balance, REFUND * RATE);
        assertEq(mallory.balance, 0);

        // the relayer's batch now skips it
        (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss) = _one(o, sig);
        vm.expectEmit(true, true, false, true, address(conv));
        emit BellwetherRefundConverter.OrderSkipped(buyer, n, abi.encodeWithSelector(BellwetherRefundConverter.AlreadyConverted.selector));
        vm.prank(relayer);
        (uint256 c, uint256 f, uint256 s) = conv.convertBatch(os, ss);
        assertEq(c + f, 0);
        assertEq(s, 1);
        _assertEmpty();
    }

    // ------------------------------------------------------------------ batch isolation

    function test_batch_fiveGood_oneBad() public {
        uint256 n = 6;
        BellwetherRefundConverter.Order[] memory os = new BellwetherRefundConverter.Order[](n);
        bytes[] memory ss = new bytes[](n);
        uint256[] memory keys = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            keys[i] = uint256(keccak256(abi.encode("batch-buyer", i)));
            address b = vm.addr(keys[i]);
            vault.add(b, bytes32(i + 1), 20_000);
            usdc.mint(b, REFUND);
        }
        vault.set(4, 5, uint32(n));
        for (uint256 i; i < n; ++i) {
            address b = vm.addr(keys[i]);
            os[i] = _order(b, bytes32(i + 1), i % 2 == 0 ? address(0) : address(weth), 1);
            bytes32 sh = keccak256(
                abi.encode(usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), b, address(conv), REFUND, 0, os[i].validBefore, conv.orderNonce(os[i]))
            );
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[i], keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), sh)));
            ss[i] = abi.encodePacked(r, s, v);
        }
        // order 3 is bad: its signature belongs to order 2
        ss[3] = ss[2];
        vm.recordLogs();
        vm.prank(relayer);
        (uint256 c, uint256 f, uint256 sk) = conv.convertBatch(os, ss);
        assertEq(c, 5);
        assertEq(f, 0);
        assertEq(sk, 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 skipped;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == BellwetherRefundConverter.OrderSkipped.selector) {
                ++skipped;
                assertEq(address(uint160(uint256(logs[i].topics[1]))), os[3].buyer);
            }
        }
        assertEq(skipped, 1);
        for (uint256 i; i < n; ++i) {
            address b = os[i].buyer;
            if (i == 3) {
                assertEq(usdc.balanceOf(b), REFUND, "bad order: USDC untouched");
                assertFalse(conv.converted(address(vault), b, bytes32(i + 1)));
            } else if (i % 2 == 0) {
                assertEq(b.balance, REFUND * RATE);
            } else {
                assertEq(weth.balanceOf(b), REFUND * RATE);
            }
        }
        _assertEmpty();
    }

    function test_batch_countsFallback() public {
        _refunded(buyer, "s1");
        BellwetherRefundConverter.Order memory o = _order(buyer, "s1", address(0), type(uint256).max);
        (BellwetherRefundConverter.Order[] memory os, bytes[] memory ss) = _one(o, _sign(o));
        (uint256 c, uint256 f, uint256 s) = conv.convertBatch(os, ss);
        assertEq(c, 0);
        assertEq(f, 1);
        assertEq(s, 0);
        assertEq(usdc.balanceOf(buyer), REFUND);
        _assertEmpty();
    }

    function test_batch_lengthMismatch() public {
        vm.expectRevert(BellwetherRefundConverter.LengthMismatch.selector);
        conv.convertBatch(new BellwetherRefundConverter.Order[](2), new bytes[](1));
    }

    function test_batch_lowGasTail_isSkippedNotFellBack() public {
        // two orders, gas for about one: the second is skipped (LowGas), never forced into the fallback
        BellwetherRefundConverter.Order[] memory os = new BellwetherRefundConverter.Order[](2);
        bytes[] memory ss = new bytes[](2);
        _refunded(buyer, "s1");
        os[0] = _order(buyer, "s1", address(0), 1);
        ss[0] = _sign(os[0]);
        uint256 k2 = uint256(keccak256("second"));
        address b2 = vm.addr(k2);
        vault.add(b2, "s2", 20_000);
        vault.set(4, 5, 2);
        usdc.mint(b2, REFUND);
        os[1] = _order(b2, "s2", address(0), 1);
        bytes32 sh = keccak256(
            abi.encode(usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), b2, address(conv), REFUND, 0, os[1].validBefore, conv.orderNonce(os[1]))
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(k2, keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), sh)));
        ss[1] = abi.encodePacked(r, s, v);
        (uint256 c, uint256 f, uint256 sk) = conv.convertBatch{gas: 600_000}(os, ss);
        assertEq(c, 1);
        assertEq(f, 0);
        assertEq(sk, 1);
        assertEq(usdc.balanceOf(b2), REFUND);
        assertFalse(usdc.authorizationState(b2, conv.orderNonce(os[1])));
    }

    // ------------------------------------------------------------------ reentrancy and access

    function _reentrant(uint8 how) internal returns (ReentrantBuyer rb, BellwetherRefundConverter.Order memory o2) {
        rb = new ReentrantBuyer();
        vault.add(address(rb), "r1", 20_000);
        vault.add(address(rb), "r2", 20_000);
        vault.set(4, 5, 2);
        usdc.mint(address(rb), 2 * REFUND);
        BellwetherRefundConverter.Order memory o1 = _order(address(rb), "r1", address(0), 1);
        o2 = _order(address(rb), "r2", address(0), 1);
        rb.arm(conv, o2, hex"01", how);
        conv.convert(o1, hex"01");
        assertTrue(conv.converted(address(vault), address(rb), "r1"));
        _assertEmpty();
    }

    function test_reentrancy_payeeReentersConvert_paidWETH() public {
        (ReentrantBuyer rb, ) = _reentrant(1);
        // the re-entrant convert reverted, so the ETH send failed and the buyer was paid WETH
        assertEq(address(rb).balance, 0);
        assertEq(weth.balanceOf(address(rb)), REFUND * RATE);
        assertFalse(conv.converted(address(vault), address(rb), "r2"));
        assertEq(usdc.balanceOf(address(rb)), REFUND, "second refund untouched");
    }

    function test_reentrancy_payeeReentersBatch_innerSkipped() public {
        vm.recordLogs();
        (ReentrantBuyer rb, BellwetherRefundConverter.Order memory o2) = _reentrant(2);
        assertEq(address(rb).balance, REFUND * RATE);
        assertFalse(conv.converted(address(vault), address(rb), "r2"));
        assertEq(usdc.balanceOf(address(rb)), REFUND);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool sawSkip;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == BellwetherRefundConverter.OrderSkipped.selector) {
                sawSkip = true;
                assertEq(logs[i].topics[2], conv.orderNonce(o2));
            }
        }
        assertTrue(sawSkip);
    }

    function test_reentrancy_payeeCallsSwapExactIn_onlySelf() public {
        (ReentrantBuyer rb, ) = _reentrant(3);
        assertEq(rb.seen(), abi.encodeWithSelector(BellwetherRefundConverter.OnlySelf.selector));
        assertEq(address(rb).balance, REFUND * RATE);
    }

    function test_reentrancy_payeeCallsUnlockCallback_onlyPoolManager() public {
        (ReentrantBuyer rb, ) = _reentrant(4);
        assertEq(rb.seen(), abi.encodeWithSelector(BellwetherRefundConverter.OnlyPoolManager.selector));
    }

    function test_access_onlySelf_onlyPoolManager_onlyWeth() public {
        vm.expectRevert(BellwetherRefundConverter.OnlySelf.selector);
        conv.swapExactIn(1, 0);
        vm.expectRevert(BellwetherRefundConverter.OnlyPoolManager.selector);
        conv.unlockCallback(abi.encode(uint256(1), uint256(0)));
        vm.expectRevert(BellwetherRefundConverter.OnlyWeth.selector);
        (bool ok,) = address(conv).call{value: 1}("");
        ok;
    }

    // ------------------------------------------------------------------ fuzz: no funds stay behind

    function testFuzz_neverHoldsFunds(uint96 amount, uint32 liable, uint32 decided, uint256 minOut, uint8 mode, bool toWeth) public {
        decided = uint32(bound(decided, 1, 50));
        liable = uint32(bound(liable, 0, decided));
        amount = uint96(bound(amount, 1, 1e12));
        pm.setMode(MockPoolManager.Mode(bound(mode, 0, 4)));
        vault.add(buyer, "f", amount);
        vault.set(liable, decided, 1);
        uint256 refund = (uint256(amount) * liable) / decided;
        usdc.mint(buyer, refund);
        BellwetherRefundConverter.Order memory o = _order(buyer, "f", toWeth ? address(weth) : address(0), minOut);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(bk, _digest(o, refund));
        if (refund == 0) {
            vm.expectRevert(BellwetherRefundConverter.NotRefunded.selector);
            conv.convert(o, abi.encodePacked(r, s, v));
            return;
        }
        (bool swapped, uint256 out) = conv.convert(o, abi.encodePacked(r, s, v));
        _assertEmpty();
        if (swapped) {
            assertGe(out, minOut);
            assertEq(usdc.balanceOf(buyer), 0);
            assertEq(toWeth ? weth.balanceOf(buyer) : buyer.balance, out);
        } else {
            assertEq(usdc.balanceOf(buyer), refund);
        }
    }
}
