// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Test.sol";
import {BellwetherEscrowVault} from "../../src/escrow/BellwetherEscrowVault.sol";
import {BellwetherEscrowOperator} from "../../src/escrow/BellwetherEscrowOperator.sol";
import {PaymentInfo, IAuthCaptureEscrow} from "../../src/escrow/IAuthCaptureEscrow.sol";
import {AuthCaptureEscrow} from "./vendor/commerce-payments/AuthCaptureEscrow.sol";
import {EscrowVaultFixture} from "./utils/EscrowVaultFixture.sol";

/// @notice Unit tests for the escrow rail's operator and the v0.2E vault's new surface (spec §9.1), on the vendored
///         commerce-payments v1.1 escrow + ERC3009 collector and a USDC mock with receiveWithAuthorization.
contract BellwetherEscrowOperatorTest is EscrowVaultFixture {
    uint256 internal constant START = 1_000e6;

    // ---------------------------------------------------------------- small-court deployment
    /// @dev k = 3, no spares, every epoch audited: rulings map straight to (liable, decided).
    function _smallCourt(uint16 auditBps) internal {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.k = 3;
        c.spares = 0;
        c.auditBps = auditBps;
        vault = _deploy(c);
    }

    function _payN(uint256 n) internal returns (PaymentInfo[] memory ps) {
        ps = new PaymentInfo[](n);
        for (uint256 i; i < n; ++i) {
            (ps[i],,) = _pay(buyerPks[i % NB], uint256(keccak256(abi.encode("pay", i, address(op)))));
        }
    }

    /// @dev Close (seller, k sales), VRF word, draw, file after the window, give `rulings`, finalize.
    function _rule(uint256[] memory rulings) internal returns (uint256 e) {
        e = _closeAndFulfil(7);
        vault.drawSample(e);
        vault.fundFees{value: COST * 3}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        for (uint256 i; i < rulings.length; ++i) {
            arb.giveRuling(_disputeOf(e, i), rulings[i]);
        }
        vault.finalize(e);
    }

    function _r(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory r) {
        r = new uint256[](3);
        (r[0], r[1], r[2]) = (a, b, c);
    }

    function _bal(address a) internal view returns (uint256) {
        return usdc.balanceOf(a);
    }

    function _state(PaymentInfo memory p) internal view returns (BellwetherEscrowOperator.PayState s) {
        (, s) = op.pays(_hashOf(p));
    }

    function _capturable(PaymentInfo memory p) internal view returns (uint256 c) {
        (, c,) = escrow.paymentState(_hashOf(p));
    }

    function _noUsdcInOurContracts() internal view {
        assertEq(_bal(address(op)), 0, "operator holds USDC");
        assertEq(_bal(address(vault)), 0, "vault holds USDC");
    }

    // ================================================================ constructor and wiring
    function test_constructor_state() public view {
        assertEq(address(op.escrow()), address(escrow));
        assertEq(op.collector(), address(collector));
        assertEq(op.token(), address(usdc));
        assertEq(address(op.vault()), address(vault));
        assertEq(op.seller(), seller);
        assertEq(op.price(), PRICE);
        uint256 minHold = EPOCH + 10 minutes + HOLDBACK + 7 days + 30 days + 3 days;
        assertEq(op.minHold(), minHold);
        assertEq(op.maxHold(), minHold + 1 days);
        assertEq(vault.recorder(), address(op));
        assertEq(op.tokenStore(), escrow.getTokenStore(address(op)));
    }

    function test_constructor_demoConfigMinHold() public {
        BellwetherEscrowVault.Config memory c = _cfg();
        c.epochDuration = 1 hours;
        c.holdback = 2 hours;
        _deploy(c);
        assertEq(op.minHold(), 40 days + 3 hours + 10 minutes); // spec §4.3
    }

    function test_constructor_reverts() public {
        IAuthCaptureEscrow e = IAuthCaptureEscrow(address(escrow));
        // recorder mismatch: the vault names another recorder
        BellwetherEscrowVault.Config memory c = _cfg();
        c.recorder = makeAddr("someoneElse");
        BellwetherEscrowVault v = new BellwetherEscrowVault(c);
        vm.expectRevert(BellwetherEscrowOperator.RecorderMismatch.selector);
        new BellwetherEscrowOperator(e, address(collector), address(usdc), v);
        // zero addresses
        vm.expectRevert(BellwetherEscrowOperator.ZeroAddress.selector);
        new BellwetherEscrowOperator(IAuthCaptureEscrow(address(0)), address(collector), address(usdc), v);
        vm.expectRevert(BellwetherEscrowOperator.ZeroAddress.selector);
        new BellwetherEscrowOperator(e, address(0), address(usdc), v);
        vm.expectRevert(BellwetherEscrowOperator.ZeroAddress.selector);
        new BellwetherEscrowOperator(e, address(collector), address(0), v);
        vm.expectRevert(BellwetherEscrowOperator.ZeroAddress.selector);
        new BellwetherEscrowOperator(e, address(collector), address(usdc), BellwetherEscrowVault(address(0)));
        // no code at a pinned address
        vm.expectRevert(BellwetherEscrowOperator.NoCode.selector);
        new BellwetherEscrowOperator(e, makeAddr("eoaCollector"), address(usdc), v);
        vm.expectRevert(BellwetherEscrowOperator.NoCode.selector);
        new BellwetherEscrowOperator(IAuthCaptureEscrow(makeAddr("eoa")), address(collector), address(usdc), v);
        vm.expectRevert(BellwetherEscrowOperator.NoCode.selector);
        new BellwetherEscrowOperator(e, address(collector), makeAddr("eoaToken"), v);
        // the vault rejects a zero recorder
        c.recorder = address(0);
        vm.expectRevert();
        new BellwetherEscrowVault(c);
    }

    // ================================================================ authorize
    function test_authorize_happyPath_moneyIntoEscrowOnly() public {
        uint256 b0 = _bal(buyers[0]);
        (PaymentInfo memory p, bytes32 h, uint256 e) = _pay(buyerPks[0], 1);
        assertEq(e, 0);
        assertEq(_bal(buyers[0]), b0 - PRICE);
        assertEq(_bal(_store()), PRICE);
        assertEq(_bal(seller), 0);
        _noUsdcInOurContracts();
        (uint64 ep1, BellwetherEscrowOperator.PayState s) = op.pays(h);
        assertEq(ep1, 1);
        assertEq(uint256(s), uint256(BellwetherEscrowOperator.PayState.Held));
        assertEq(vault.salesCount(0), 1);
        BellwetherEscrowVault.SaleEntry memory se = vault.salesPage(0, 0, 1)[0];
        assertEq(se.buyer, buyers[0], "the real payer is the vault's buyer");
        assertEq(se.nonce, h, "the sale's nonce is the escrow payment hash");
        assertEq(se.amount, PRICE);
        assertTrue(vault.isBuyer(0, buyers[0]));
        assertEq(vault.epochView(0).revenue, PRICE);
        assertEq(_capturable(p), PRICE);
        assertEq(op.paymentHash(p), h);
    }

    function test_authorize_emitsEscrowSaleAndVaultSale() public {
        PaymentInfo memory p = _info(buyers[1], 77);
        bytes memory sig = _sigFor(buyerPks[1], p);
        bytes32 h = _hashOf(p);
        vm.expectEmit(address(vault));
        emit BellwetherEscrowVault.Sale(0, 0, buyers[1], h, PRICE);
        vm.expectEmit(address(op));
        emit BellwetherEscrowOperator.EscrowSale(h, 0, 0, buyers[1]);
        op.authorize(p, PRICE, address(collector), sig);
    }

    function test_authorize_permissionless_anyRelayer() public {
        PaymentInfo memory p = _info(buyers[2], 5);
        bytes memory sig = _sigFor(buyerPks[2], p);
        vm.prank(makeAddr("randomRelayer"));
        op.authorize(p, PRICE, address(collector), sig);
        assertEq(_bal(_store()), PRICE);
    }

    function test_authorize_gasUnder450k() public {
        PaymentInfo memory p = _info(buyers[0], 9);
        bytes memory sig = _sigFor(buyerPks[0], p);
        uint256 g = gasleft();
        op.authorize(p, PRICE, address(collector), sig);
        uint256 used = g - gasleft();
        emit log_named_uint("operator.authorize gas (first sale, cold)", used);
        assertLt(used, 450_000);
        // with the auto-roll closing an overdue epoch
        vm.warp(block.timestamp + EPOCH);
        p = _info(buyers[0], 10);
        sig = _sigFor(buyerPks[0], p);
        g = gasleft();
        op.authorize(p, PRICE, address(collector), sig);
        used = g - gasleft();
        emit log_named_uint("operator.authorize gas (with auto-roll)", used);
        assertLt(used, 450_000);
    }

    function _expectBad(PaymentInfo memory p, uint256 amount, address coll) internal {
        bytes memory sig = _sigFor(buyerPks[0], p);
        vm.expectRevert(BellwetherEscrowOperator.BadPayment.selector);
        op.authorize(p, amount, coll, sig);
    }

    function test_authorize_rejectsEveryOffSpecField() public {
        PaymentInfo memory p;
        p = _info(buyers[0], 1);
        p.operator = makeAddr("otherOperator");
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        _expectBad(p, PRICE, makeAddr("otherCollector"));
        p = _info(buyers[0], 1);
        p.token = makeAddr("otherToken");
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.receiver = makeAddr("sellerSwapsPayout");
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        _expectBad(p, PRICE - 1, address(collector)); // amount below price
        p = _info(buyers[0], 1);
        p.maxAmount = uint120(PRICE + 1); // excess-refund path not allowed
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.maxAmount = uint120(PRICE + 1);
        _expectBad(p, PRICE + 1, address(collector));
        p = _info(buyers[0], 1);
        p.minFeeBps = 1;
        p.maxFeeBps = 1;
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.maxFeeBps = 100;
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.feeReceiver = makeAddr("feeTaker");
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.refundExpiry = p.authorizationExpiry - 1;
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.authorizationExpiry = uint48(block.timestamp + op.minHold() - 1); // too short for the court
        p.refundExpiry = p.authorizationExpiry;
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.authorizationExpiry = uint48(block.timestamp + op.maxHold() + 1); // locks the buyer too long
        p.refundExpiry = p.authorizationExpiry;
        _expectBad(p, PRICE, address(collector));
        p = _info(buyers[0], 1);
        p.authorizationExpiry = type(uint48).max; // Diogo-style "never" deadline
        p.refundExpiry = type(uint48).max;
        _expectBad(p, PRICE, address(collector));
        // nothing moved
        assertEq(_bal(buyers[0]), START);
        assertEq(_bal(_store()), 0);
        assertEq(vault.salesCount(0), 0);
    }

    function test_authorize_expiryBoundsInclusive() public {
        PaymentInfo memory p = _info(buyers[0], 1);
        p.authorizationExpiry = uint48(block.timestamp + op.minHold());
        p.refundExpiry = p.authorizationExpiry;
        op.authorize(p, PRICE, address(collector), _sigFor(buyerPks[0], p));
        p = _info(buyers[0], 2);
        p.authorizationExpiry = uint48(block.timestamp + op.maxHold());
        p.refundExpiry = uint48(block.timestamp + op.maxHold() + 5 days); // refundExpiry may be later
        op.authorize(p, PRICE, address(collector), _sigFor(buyerPks[0], p));
        assertEq(vault.salesCount(0), 2);
    }

    function test_authorize_forbiddenPayers() public {
        // signer as buyer
        usdc.mint(signer, 1e6);
        PaymentInfo memory p = _info(signer, 1);
        bytes memory sig = _sigFor(signerPk, p);
        vm.expectRevert(BellwetherEscrowVault.ForbiddenPayer.selector);
        op.authorize(p, PRICE, address(collector), sig);
        // seller as buyer (a seller with a key)
        (address s2, uint256 s2pk) = makeAddrAndKey("sellerWithKey");
        BellwetherEscrowVault.Config memory c = _cfg();
        c.seller = s2;
        vault = _deploy(c);
        usdc.mint(s2, 1e6);
        p = _info(s2, 1);
        sig = _sigFor(s2pk, p);
        vm.expectRevert(BellwetherEscrowVault.ForbiddenPayer.selector);
        op.authorize(p, PRICE, address(collector), sig);
        assertEq(_bal(s2), 1e6);
        // payer = 0, vault, operator: recordSale rejects them even from the recorder
        vm.startPrank(address(op));
        vm.expectRevert(BellwetherEscrowVault.ForbiddenPayer.selector);
        vault.recordSale(address(0), PRICE, bytes32(uint256(1)));
        vm.expectRevert(BellwetherEscrowVault.ForbiddenPayer.selector);
        vault.recordSale(address(vault), PRICE, bytes32(uint256(1)));
        vm.expectRevert(BellwetherEscrowVault.ForbiddenPayer.selector);
        vault.recordSale(address(op), PRICE, bytes32(uint256(1)));
        vm.expectRevert(BellwetherEscrowVault.WrongPrice.selector);
        vault.recordSale(buyers[0], PRICE + 1, bytes32(uint256(1)));
        vault.recordSale(buyers[0], PRICE, bytes32(uint256(1)));
        vm.expectRevert(BellwetherEscrowVault.DuplicateSale.selector);
        vault.recordSale(buyers[0], PRICE, bytes32(uint256(1)));
        vm.stopPrank();
    }

    function test_recordSale_recorderOnly() public {
        vm.expectRevert(BellwetherEscrowVault.NotRecorder.selector);
        vault.recordSale(buyers[0], PRICE, bytes32(uint256(1)));
        vm.prank(seller);
        vm.expectRevert(BellwetherEscrowVault.NotRecorder.selector);
        vault.recordSale(buyers[0], PRICE, bytes32(uint256(1)));
        vm.prank(address(escrow));
        vm.expectRevert(BellwetherEscrowVault.NotRecorder.selector);
        vault.recordSale(buyers[0], PRICE, bytes32(uint256(1)));
    }

    function test_authorize_duplicateReverts() public {
        PaymentInfo memory p = _info(buyers[0], 1);
        bytes memory sig = _sigFor(buyerPks[0], p);
        op.authorize(p, PRICE, address(collector), sig);
        vm.expectRevert(abi.encodeWithSelector(AuthCaptureEscrow.PaymentAlreadyCollected.selector, _hashOf(p)));
        op.authorize(p, PRICE, address(collector), sig);
        assertEq(_bal(buyers[0]), START - PRICE);
        assertEq(vault.salesCount(0), 1);
    }

    function test_authorize_afterPreApprovalExpiryReverts() public {
        PaymentInfo memory p = _info(buyers[0], 1);
        bytes memory sig = _sigFor(buyerPks[0], p);
        vm.warp(p.preApprovalExpiry);
        vm.expectRevert(
            abi.encodeWithSelector(
                AuthCaptureEscrow.AfterPreApprovalExpiry.selector, uint48(block.timestamp), p.preApprovalExpiry
            )
        );
        op.authorize(p, PRICE, address(collector), sig);
    }

    function test_authorize_tamperedFieldBreaksSignature() public {
        PaymentInfo memory p = _info(buyers[0], 1);
        bytes memory sig = _sigFor(buyerPks[0], p);
        p.salt = 2; // relayer changes a field the buyer signed (through the payer-agnostic nonce)
        vm.expectRevert();
        op.authorize(p, PRICE, address(collector), sig);
        p.salt = 1;
        p.payer = buyers[1]; // replay another buyer's signature on someone else's account
        vm.expectRevert();
        op.authorize(p, PRICE, address(collector), sig);
        assertEq(_bal(buyers[1]), START);
    }

    function test_authorize_autoRollsOverdueEpoch() public {
        _pay(buyerPks[0], 1);
        vm.warp(block.timestamp + EPOCH); // epoch 0 overdue
        (,, uint256 e) = _pay(buyerPks[1], 2);
        assertEq(e, 1, "landed in the fresh epoch");
        assertEq(vault.currentEpoch(), 1);
        assertEq(uint256(_status(0)), uint256(BellwetherEscrowVault.Status.Closed));
        assertEq(vault.epochView(0).closedAt, block.timestamp);
        assertEq(vault.salesCount(0), 1);
        assertEq(vault.salesCount(1), 1);
        // just before the end: no roll
        vm.warp(uint256(vault.epochView(1).openedAt) + EPOCH - 1);
        (,, e) = _pay(buyerPks[2], 3);
        assertEq(e, 1);
    }

    function test_authorize_autoRollEmptyEpochIsSettled() public {
        vm.warp(block.timestamp + EPOCH);
        (,, uint256 e) = _pay(buyerPks[0], 1);
        assertEq(e, 1);
        assertEq(uint256(_status(0)), uint256(BellwetherEscrowVault.Status.Settled)); // empty epoch
    }

    // ================================================================ settle: outcomes
    function _settleAllAndCheck(PaymentInfo[] memory ps, uint256 liable, uint256 decided) internal {
        uint256 refund = PRICE * liable / decided;
        uint256 s0 = _bal(seller);
        uint256[] memory b0 = new uint256[](ps.length);
        for (uint256 i; i < ps.length; ++i) {
            b0[i] = _bal(ps[i].payer);
        }
        op.settleBatch(ps);
        assertEq(_bal(seller) - s0, ps.length * (PRICE - refund), "seller share");
        // a buyer may appear several times: check the sum per address
        for (uint256 i; i < ps.length; ++i) {
            uint256 times;
            for (uint256 j; j < ps.length; ++j) {
                if (ps[j].payer == ps[i].payer) times++;
            }
            assertEq(_bal(ps[i].payer) - b0[i], times * refund, "buyer refund from escrow");
            assertEq(uint256(_state(ps[i])), uint256(BellwetherEscrowOperator.PayState.Done));
            assertEq(_capturable(ps[i]), 0);
        }
        assertEq(_bal(_store()), 0, "nothing left in escrow");
        _noUsdcInOurContracts();
    }

    function test_settle_r0_fullCapture() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(5);
        _rule(_r(2, 2, 2));
        (bool fin, uint256 l, uint256 d) = vault.outcome(0);
        assertTrue(fin);
        assertEq(l, 0);
        assertEq(d, 3);
        _settleAllAndCheck(ps, 0, 3);
    }

    function test_settle_rThird() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(6);
        _rule(_r(1, 2, 2));
        _settleAllAndCheck(ps, 1, 3); // refund 6666, seller 13334 each
    }

    function test_settle_rHalf_refusedSlotNotCounted() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(4);
        _rule(_r(1, 2, 0)); // one refused, no spares: decided = 2
        (, uint256 l, uint256 d) = vault.outcome(0);
        assertEq(l, 1);
        assertEq(d, 2);
        _settleAllAndCheck(ps, 1, 2);
    }

    function test_settle_rOne_voidOnly() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 1, 1));
        _settleAllAndCheck(ps, 1, 1);
        assertEq(_bal(seller), 0);
    }

    function test_settle_allRefused_failSafeFullRefund() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(0, 0, 0));
        (, uint256 l, uint256 d) = vault.outcome(0);
        assertEq(l, 1);
        assertEq(d, 1);
        _settleAllAndCheck(ps, 1, 1);
    }

    function test_settle_emitsEscrowSettled() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 2, 2));
        vm.expectEmit(address(op));
        emit BellwetherEscrowOperator.EscrowSettled(_hashOf(ps[0]), 0, PRICE - PRICE / 3, PRICE / 3, true);
        op.settle(ps[0]);
    }

    function test_settle_unaudited_releasesAndCapturesAll() public {
        _smallCourt(0);
        PaymentInfo[] memory ps = _payN(3);
        uint256 e = _closeAndFulfil(7);
        assertFalse(vault.isAudited(e));
        (bool fin,,) = vault.outcome(e);
        assertFalse(fin);
        assertTrue(op.releasable(e));
        (uint256 cap, uint256 ref, bool ready) = op.preview(ps[0]);
        assertEq(cap, PRICE);
        assertEq(ref, 0);
        assertTrue(ready);
        vm.expectEmit(address(vault));
        emit BellwetherEscrowVault.Released(e, 3 * PRICE);
        op.settle(ps[0]); // releases the epoch, then captures 100%
        assertEq(uint256(_status(e)), uint256(BellwetherEscrowVault.Status.Settled));
        (fin,,) = vault.outcome(e);
        assertTrue(fin);
        PaymentInfo[] memory rest = new PaymentInfo[](2);
        (rest[0], rest[1]) = (ps[1], ps[2]);
        op.settleBatch(rest); // no second release
        assertEq(_bal(seller), 3 * PRICE);
        assertEq(_bal(_store()), 0);
    }

    function test_settle_unaudited_beforeHoldbackReverts() public {
        _smallCourt(0);
        PaymentInfo[] memory ps = _payN(3);
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        vm.expectRevert(BellwetherEscrowVault.WordNotSet.selector);
        op.settle(ps[0]);
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e);
        vrf.fulfill(req, 7);
        // the word arrives at holdbackEnd at the earliest, so release is possible from then on
        op.settle(ps[0]);
        assertEq(_bal(seller), PRICE);
    }

    function test_settle_notFinalReverts() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector); // epoch still Open
        op.settle(ps[0]);
        uint256 e = _closeAndFulfil(7);
        vm.expectRevert(BellwetherEscrowVault.Frozen.selector); // audited: no release
        op.settle(ps[0]);
        vault.drawSample(e);
        vault.fundFees{value: COST * 3}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector); // InCourt
        op.settle(ps[0]);
        (uint256 c, uint256 r, bool ready) = op.preview(ps[0]);
        assertEq(c + r, 0);
        assertFalse(ready);
        assertEq(_bal(_store()), 3 * PRICE);
    }

    function test_settle_claimedEpochNotCapturableBeforeOutcome() public {
        _smallCourt(0); // unaudited unless claimed
        PaymentInfo[] memory ps = _payN(3);
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        vm.deal(buyers[0], 1 ether);
        vm.prank(buyers[0]); // the real payer can claim on this rail
        vault.openClaim{value: 3 * COST}(e); // bond = min(k, n) x cost
        _warpToVrf(e);
        vrf.fulfill(vault.requestRandomness(e), 7);
        vm.warp(block.timestamp + HOLDBACK);
        assertFalse(op.releasable(e));
        vm.expectRevert(BellwetherEscrowVault.Frozen.selector);
        op.settle(ps[0]);
        vm.expectRevert(BellwetherEscrowVault.Frozen.selector);
        vault.release(e);
    }

    function test_settle_unknownAndDouble() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        PaymentInfo memory ghost = _info(buyers[3], 999);
        vm.expectRevert(BellwetherEscrowOperator.Unknown.selector);
        op.settle(ghost);
        _rule(_r(1, 2, 2));
        op.settle(ps[0]);
        vm.expectRevert(BellwetherEscrowOperator.AlreadySettled.selector);
        op.settle(ps[0]);
        // one bad entry reverts the whole batch
        PaymentInfo[] memory batch = new PaymentInfo[](2);
        (batch[0], batch[1]) = (ps[1], ps[0]);
        vm.expectRevert(BellwetherEscrowOperator.AlreadySettled.selector);
        op.settleBatch(batch);
        assertEq(uint256(_state(ps[1])), uint256(BellwetherEscrowOperator.PayState.Held));
        (,, bool ready) = op.preview(ps[0]);
        assertFalse(ready);
    }

    function test_settle_permissionless() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 2, 2));
        vm.prank(buyers[0]);
        op.settle(ps[0]);
        vm.prank(seller);
        op.settle(ps[1]);
        vm.prank(makeAddr("anyone"));
        op.settle(ps[2]);
        assertEq(_bal(seller), 3 * (PRICE - PRICE / 3));
    }

    function test_preview_matchesSettle() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 2, 2));
        (uint256 c, uint256 r, bool ready) = op.preview(ps[0]);
        assertTrue(ready);
        assertEq(c, PRICE - PRICE / 3);
        assertEq(r, PRICE / 3);
        uint256 s0 = _bal(seller);
        op.settle(ps[0]);
        assertEq(_bal(seller) - s0, c);
    }

    // ================================================================ settle: expiry and reclaim
    function test_settle_afterExpiry_voidsAll_evenWhenRuledForSeller() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(2, 2, 2)); // seller wins, but nobody settles in time
        vm.warp(ps[0].authorizationExpiry);
        (uint256 c, uint256 r, bool ready) = op.preview(ps[0]);
        assertEq(c, 0);
        assertEq(r, PRICE);
        assertTrue(ready);
        op.settle(ps[0]);
        assertEq(_bal(ps[0].payer), START);
        assertEq(_bal(seller), 0);
    }

    function test_settle_afterExpiry_withoutAnyOutcome() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        vm.warp(ps[0].authorizationExpiry); // epoch still Open: everything stalled
        op.settle(ps[0]);
        assertEq(_bal(ps[0].payer), START);
        assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.Done));
    }

    function test_reclaim_byBuyerAfterExpiry_thenSettleMovesNothing() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        AuthCaptureEscrow.PaymentInfo memory q = _toEscrow(ps[0]);
        vm.prank(buyers[0]);
        vm.expectRevert(); // BeforeAuthorizationExpiry
        escrow.reclaim(q);
        vm.warp(ps[0].authorizationExpiry);
        vm.prank(buyers[1]);
        vm.expectRevert(); // only the payer
        escrow.reclaim(q);
        vm.prank(buyers[0]);
        escrow.reclaim(q);
        assertEq(_bal(buyers[0]), START);
        vm.recordLogs();
        op.settle(ps[0]);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1, "only EscrowSettled, no transfer");
        assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.Done));
        assertEq(_bal(_store()), 2 * PRICE);
    }

    function test_courtTimeout_expire_fullRefund() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        uint256 e = _closeAndFulfil(7);
        vault.drawSample(e);
        vault.fundFees{value: COST * 3}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
        vm.warp(block.timestamp + vault.COURT_TIMEOUT());
        vault.expire(e);
        assertLt(block.timestamp, ps[0].authorizationExpiry, "court timeout fits inside the hold");
        _settleAllAndCheck(ps, 1, 1);
    }

    function test_vrfTimeout_expire_fullRefundWithinHold() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        uint256 e = vault.currentEpoch();
        // worst case keeper-wise: the epoch closes only at epochDuration
        vm.warp(uint256(vault.epochView(e).openedAt) + EPOCH);
        vault.closeEpoch();
        vm.warp(uint256(vault.epochView(e).holdbackEnd) + vault.VRF_TIMEOUT());
        vault.expire(e);
        assertLt(block.timestamp, ps[0].authorizationExpiry);
        _settleAllAndCheck(ps, 1, 1);
    }

    function test_worstCasePath_leavesSettleSlack() public {
        // Sale at epoch open; close at epochDuration; VRF at the last moment before VRF_TIMEOUT; court runs to
        // COURT_TIMEOUT; expire. The hold must still have >= SETTLE_SLACK left.
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        uint256 e = vault.currentEpoch();
        vm.warp(uint256(vault.epochView(e).openedAt) + EPOCH);
        vault.closeEpoch();
        vm.warp(uint256(vault.epochView(e).holdbackEnd) + vault.VRF_TIMEOUT() - 1);
        vrf.fulfill(vault.requestRandomness(e), 7);
        vault.drawSample(e);
        vm.warp(uint256(vault.epochView(e).sampledAt) + vault.COURT_TIMEOUT());
        vault.expire(e);
        assertGe(uint256(ps[0].authorizationExpiry) - block.timestamp, op.SETTLE_SLACK());
        _settleAllAndCheck(ps, 1, 1);
    }

    // ================================================================ blacklists, gas griefing, retryVoid
    function test_blacklistedSeller_captureReverts_thenBuyerGetsAllAfterExpiry() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 2, 2));
        usdc.setBlacklisted(seller, true);
        vm.expectRevert(); // capture to a blacklisted receiver reverts the whole settle
        op.settle(ps[0]);
        assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.Held));
        assertEq(_capturable(ps[0]), PRICE);
        vm.warp(ps[0].authorizationExpiry);
        op.settle(ps[0]);
        assertEq(_bal(ps[0].payer), START);
    }

    function test_blacklistedPayer_voidPending_retryVoid() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 2, 2));
        usdc.setBlacklisted(buyers[0], true);
        vm.expectEmit(address(op));
        emit BellwetherEscrowOperator.EscrowSettled(_hashOf(ps[0]), 0, PRICE - PRICE / 3, PRICE / 3, false);
        op.settle(ps[0]);
        assertEq(_bal(seller), PRICE - PRICE / 3, "seller's capture lands");
        assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.VoidPending));
        assertEq(_capturable(ps[0]), PRICE / 3, "refund stays in escrow");
        vm.expectRevert(); // still blacklisted
        op.retryVoid(ps[0]);
        usdc.setBlacklisted(buyers[0], false);
        vm.expectEmit(address(op));
        emit BellwetherEscrowOperator.VoidRetried(_hashOf(ps[0]), PRICE / 3);
        op.retryVoid(ps[0]);
        assertEq(_bal(buyers[0]), START - PRICE + PRICE / 3);
        assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.Done));
        vm.expectRevert(BellwetherEscrowOperator.NotVoidPending.selector);
        op.retryVoid(ps[0]);
        vm.expectRevert(BellwetherEscrowOperator.NotVoidPending.selector);
        op.retryVoid(ps[1]); // Held, not pending
    }

    function test_voidPending_thenBuyerReclaims_retryMarksDone() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 2, 2));
        usdc.setBlacklisted(buyers[0], true);
        op.settle(ps[0]);
        usdc.setBlacklisted(buyers[0], false);
        vm.warp(ps[0].authorizationExpiry);
        vm.prank(buyers[0]);
        escrow.reclaim(_toEscrow(ps[0]));
        op.retryVoid(ps[0]); // nothing left: marks Done without calling void
        assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.Done));
        assertEq(_bal(buyers[0]), START - PRICE + PRICE / 3);
    }

    /// @dev The 63/64 rule: a caller who starves the inner `void` leaves the operator 1/64 of the void's gas,
    ///      too little to record VoidPending and emit, so the whole settle reverts. Starving cannot split a
    ///      payment (seller paid, buyer's void skipped) at any gas limit; `retryVoid` stays as a second line.
    function test_gasStarvedVoid_cannotSplitPayment() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        _rule(_r(1, 2, 2));
        uint256 ok;
        for (uint256 g = 60_000; g < 200_000; g += 250) {
            uint256 snap = vm.snapshotState();
            try op.settle{gas: g}(ps[0]) {
                ok++;
                assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.Done), "never VoidPending");
                assertEq(_bal(ps[0].payer), START - PRICE + PRICE / 3);
            } catch {
                assertEq(uint256(_state(ps[0])), uint256(BellwetherEscrowOperator.PayState.Held));
            }
            vm.revertToState(snap);
        }
        assertGt(ok, 0, "enough gas settles");
    }

    // ================================================================ who can move money
    function test_onlyOperatorCanCaptureOrVoid() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(3);
        AuthCaptureEscrow.PaymentInfo memory q = _toEscrow(ps[0]);
        address[3] memory who = [seller, buyers[0], relayer];
        for (uint256 i; i < 3; ++i) {
            vm.startPrank(who[i]);
            vm.expectRevert();
            escrow.capture(q, PRICE, 0, address(0));
            vm.expectRevert();
            escrow.void(q);
            vm.stopPrank();
        }
        // a third party cannot authorize straight into the escrow under our operator either
        PaymentInfo memory p = _info(buyers[1], 4242);
        bytes memory sig = _sigFor(buyerPks[1], p);
        vm.prank(relayer);
        vm.expectRevert();
        escrow.authorize(_toEscrow(p), PRICE, address(collector), sig);
        assertEq(_bal(_store()), 3 * PRICE);
    }

    function test_collectorOnlyCallableByEscrow() public {
        PaymentInfo memory p = _info(buyers[0], 1);
        bytes memory sig = _sigFor(buyerPks[0], p);
        address store = _store();
        vm.expectRevert();
        collector.collectTokens(_toEscrow(p), store, PRICE, sig);
        // and USDC's receiveWithAuthorization can only be redeemed by the collector (to == msg.sender)
        vm.expectRevert();
        usdc.receiveWithAuthorization(buyers[0], address(collector), PRICE, 0, p.preApprovalExpiry, bytes32(0), sig);
    }

    // ================================================================ vault v0.2E surface
    function test_outcome_everyStatus() public {
        _smallCourt(10_000);
        (bool f, uint256 l, uint256 d) = vault.outcome(5); // None
        assertFalse(f);
        assertEq(l + d, 0);
        _payN(3);
        (f,,) = vault.outcome(0); // Open
        assertFalse(f);
        uint256 e = _closeAndFulfil(7); // Closed
        (f,,) = vault.outcome(e);
        assertFalse(f);
        vault.drawSample(e);
        vault.fundFees{value: COST * 3}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e); // InCourt
        (f,,) = vault.outcome(e);
        assertFalse(f);
        arb.giveRuling(_disputeOf(e, 0), 1);
        arb.giveRuling(_disputeOf(e, 1), 2);
        arb.giveRuling(_disputeOf(e, 2), 2);
        vault.finalize(e); // Ruled
        (f, l, d) = vault.outcome(e);
        assertTrue(f);
        assertEq(l, 1);
        assertEq(d, 3);
        // Settled (empty epoch closed)
        vm.warp(block.timestamp + EPOCH);
        vault.closeEpoch();
        (f, l, d) = vault.outcome(1);
        assertTrue(f);
        assertEq(l, 0);
        assertEq(d, 1);
    }

    function test_release_stateOnly() public {
        _smallCourt(0);
        _payN(3);
        uint256 e = _closeAndFulfil(7);
        uint256 store = _bal(_store());
        vm.prank(makeAddr("anyone"));
        vault.release(e);
        assertEq(_bal(_store()), store, "release moves no USDC");
        assertEq(_bal(seller), 0);
        assertTrue(vault.epochView(e).released);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.release(e);
        // Settled: equivocation can no longer re-rule it
        (bool f, uint256 l,) = vault.outcome(e);
        assertTrue(f);
        assertEq(l, 0);
    }

    function test_noMoneyFunctionsOnVault() public {
        // v0's money surface is gone from v0.2E
        bytes4[6] memory gone = [
            bytes4(keccak256("distribute(uint256,uint256)")),
            bytes4(keccak256("claimOwed()")),
            bytes4(keccak256("settleX402(address,uint256,uint256,uint256,bytes32,bytes)")),
            bytes4(keccak256("surplus()")),
            bytes4(keccak256("usdc()")),
            bytes4(keccak256("owed(address)"))
        ];
        for (uint256 i; i < gone.length; ++i) {
            (bool ok,) = address(vault).call(abi.encodeWithSelector(gone[i]));
            assertFalse(ok);
        }
    }

    // ================================================================ gas report (fork numbers are in the fork suite)
    function test_gas_settle() public {
        _smallCourt(10_000);
        PaymentInfo[] memory ps = _payN(13);
        _rule(_r(1, 2, 2));
        uint256 g = gasleft();
        op.settle(ps[0]);
        emit log_named_uint("settle (capture + void), first: deploys TokenStore? no (authorize did)", g - gasleft());
        PaymentInfo[] memory b = new PaymentInfo[](12);
        for (uint256 i; i < 12; ++i) {
            b[i] = ps[i + 1];
        }
        g = gasleft();
        op.settleBatch(b);
        uint256 used = g - gasleft();
        emit log_named_uint("settleBatch 12, per payment", used / 12);
        assertLt(used / 12, 120_000);
    }
}
