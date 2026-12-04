// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, console2} from "forge-std/Test.sol";
import {BellwetherEscrowVault} from "../../src/escrow/BellwetherEscrowVault.sol";
import {BellwetherEscrowOperator} from "../../src/escrow/BellwetherEscrowOperator.sol";
import {PaymentInfo, IAuthCaptureEscrow} from "../../src/escrow/IAuthCaptureEscrow.sol";
import {IArbitratorV2} from "../../src/interfaces/IArbitratorV2.sol";
import {MockArbitrator} from "../../src/mocks/MockArbitrator.sol";
import {MockVRFCoordinator} from "../../src/mocks/MockVRFCoordinator.sol";

interface IFiatToken {
    function balanceOf(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function blacklister() external view returns (address);
    function blacklist(address) external;
    function unBlacklist(address) external;
    function name() external view returns (string memory);
    function version() external view returns (string memory);
}

interface ICollector {
    function authCaptureEscrow() external view returns (address);
}

interface IEscrowConst {
    function PAYMENT_INFO_TYPEHASH() external view returns (bytes32);
}

/// @notice Escrow rail against the real contracts on an Arbitrum Sepolia fork (spec §9.4): Diogo's kleros-x402
///         deployment of commerce-payments v1.1 AuthCaptureEscrow, the ERC3009PaymentCollector and Circle's USDC.
///         Buyers sign real ERC-3009 ReceiveWithAuthorization payloads. Court: MockArbitrator, except one case that
///         files on the real KlerosCore (court 8) and rules as KlerosCore. VRF: mock coordinator.
///         Skipped unless ESCROW_FORK_URL is set (an anvil fork, ports 8700-8799). Never broadcasts.
contract EscrowRailForkTest is Test {
    IAuthCaptureEscrow constant ESCROW = IAuthCaptureEscrow(0x3e1e17725899ce96AF5C95b9f95a9c74588cf622);
    address constant COLLECTOR = 0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3;
    IFiatToken constant USDC = IFiatToken(0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d);
    address constant KLEROS_CORE = 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479;
    bytes32 constant RWA_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    uint256 constant PRICE = 20_000; // 0.02 USDC
    uint256 constant FUND = 1e6;

    bool internal skipAll;
    address internal seller = makeAddr("escrow-seller");
    address internal signerAddr;
    uint256 internal signerPk;
    address internal facilitator = makeAddr("escrow-facilitator");
    MockArbitrator internal arb;
    MockVRFCoordinator internal vrf;
    BellwetherEscrowVault internal vault;
    BellwetherEscrowOperator internal op;
    uint256 internal salt;

    function setUp() public {
        (signerAddr, signerPk) = makeAddrAndKey("escrow-signer");
        string memory rpc = vm.envOr("ESCROW_FORK_URL", string(""));
        if (bytes(rpc).length == 0) {
            skipAll = true;
            return;
        }
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 421614, "Arbitrum Sepolia fork");
    }

    modifier fork() {
        vm.skip(skipAll);
        _;
    }

    // ---------------------------------------------------------------- deployment and payments
    function _deploy(uint16 auditBps, address arbitrator) internal {
        if (address(arb) == address(0)) {
            arb = new MockArbitrator(1e15);
            vrf = new MockVRFCoordinator();
        }
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        BellwetherEscrowVault.Config memory c = BellwetherEscrowVault.Config({
            arbitrator: IArbitratorV2(arbitrator == address(0) ? address(arb) : arbitrator),
            arbitratorExtraData: abi.encode(uint256(8), uint256(3), uint256(1)),
            legacyDisputeRequest: false,
            recorder: predicted,
            vrfCoordinator: address(vrf),
            vrfKeyHash: bytes32(uint256(1)),
            vrfSubId: 1,
            seller: seller,
            signer: signerAddr,
            agreementCid: "QmYJMW4saX7NTEF39VKSJGr5YNFupMAQGVq9d7PSGSNj4m",
            sellerName: "Sage Research API - escrow",
            price: PRICE,
            epochDuration: 1 hours,
            holdback: 2 hours,
            disclosureWindow: 10 minutes,
            auditBps: auditBps,
            k: 3,
            spares: 0
        });
        vault = new BellwetherEscrowVault(c);
        op = new BellwetherEscrowOperator(ESCROW, COLLECTOR, address(USDC), vault);
        assertEq(address(op), predicted);
        vault.setTemplateId(205);
        vault.fundFees{value: 1 ether}();
    }

    function _info(address payer) internal returns (PaymentInfo memory p) {
        uint48 exp = uint48(block.timestamp + op.minHold() + 12 hours);
        p = PaymentInfo(
            address(op), payer, seller, address(USDC), uint120(PRICE), uint48(block.timestamp + 120), exp, exp, 0, 0,
            address(0), ++salt
        );
    }

    function _sig(uint256 pk, PaymentInfo memory p) internal view returns (bytes memory) {
        address payer = p.payer;
        p.payer = address(0);
        bytes32 nonce = ESCROW.getHash(p);
        p.payer = payer;
        bytes32 sh = keccak256(
            abi.encode(RWA_TYPEHASH, payer, COLLECTOR, uint256(p.maxAmount), uint256(0), uint256(p.preApprovalExpiry), nonce)
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", USDC.DOMAIN_SEPARATOR(), sh)));
        return abi.encodePacked(r, s, v);
    }

    function _pk(uint256 seed) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("bw-escrow-fork-buyer", seed)))
            % 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
    }

    function _buy(uint256 seed) internal returns (PaymentInfo memory p, uint256 gasUsed) {
        uint256 pk = _pk(seed);
        deal(address(USDC), vm.addr(pk), FUND);
        p = _info(vm.addr(pk));
        bytes memory sig = _sig(pk, p);
        vm.prank(facilitator);
        uint256 g = gasleft();
        op.authorize(p, PRICE, COLLECTOR, sig);
        gasUsed = g - gasleft();
    }

    function _buyN(uint256 n, uint256 seed0) internal returns (PaymentInfo[] memory ps) {
        ps = new PaymentInfo[](n);
        for (uint256 i; i < n; ++i) {
            (ps[i],) = _buy(seed0 + i);
        }
    }

    function _closeAndWord(uint256 word) internal returns (uint256 e) {
        e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch(); // n >= k
        vm.warp(block.timestamp + 2 hours); // past COMMIT_GRACE and holdback
        vrf.fulfill(vault.requestRandomness(e), word);
    }

    function _court(uint256 e, uint256 r0, uint256 r1, uint256 r2) internal {
        vault.drawSample(e);
        vm.warp(block.timestamp + 10 minutes);
        vault.fileDisputes(e);
        BellwetherEscrowVault.Slot[] memory sl = vault.slotsOf(e);
        arb.giveRuling(sl[0].disputeId, r0);
        arb.giveRuling(sl[1].disputeId, r1);
        arb.giveRuling(sl[2].disputeId, r2);
        vault.finalize(e);
    }

    function _receipt(address buyer, bytes32 nonce, bytes32 rh) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, vault.receiptDigest(buyer, nonce, rh));
        return abi.encodePacked(r, s, v);
    }

    function _cap(PaymentInfo memory p) internal view returns (uint256 c) {
        (, c,) = ESCROW.paymentState(ESCROW.getHash(p));
    }

    // ---------------------------------------------------------------- the deployment we build on
    function test_fork_deployedContractsAreWhatWeExpect() public fork {
        assertGt(address(ESCROW).code.length, 0);
        assertGt(COLLECTOR.code.length, 0);
        assertEq(ICollector(COLLECTOR).authCaptureEscrow(), address(ESCROW), "collector bound to Diogo's escrow");
        assertEq(USDC.name(), "USD Coin");
        assertEq(USDC.version(), "2");
        assertEq(
            IEscrowConst(address(ESCROW)).PAYMENT_INFO_TYPEHASH(),
            keccak256(
                "PaymentInfo(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)"
            )
        );
        _deploy(10_000, address(0));
        // our own hash computation (what the seller and keeper do off-chain) equals escrow.getHash
        PaymentInfo memory p = _info(address(0xB0B));
        bytes32 local = keccak256(
            abi.encode(
                block.chainid,
                address(ESCROW),
                keccak256(abi.encode(IEscrowConst(address(ESCROW)).PAYMENT_INFO_TYPEHASH(), p))
            )
        );
        assertEq(local, ESCROW.getHash(p));
        assertEq(op.paymentHash(p), local);
    }

    // ---------------------------------------------------------------- the 7 probe cases
    function test_fork_auditedEpoch_rThird_partialCaptureAndVoid() public fork {
        _deploy(10_000, address(0));
        PaymentInfo[] memory ps = new PaymentInfo[](4);
        uint256 maxGas;
        for (uint256 i; i < 4; ++i) {
            uint256 g;
            (ps[i], g) = _buy(0xB0B0 + i);
            if (g > maxGas) maxGas = g;
        }
        console2.log("fork: operator.authorize incl. recordSale, max gas", maxGas);
        assertLt(maxGas, 1_000_000, "under the facilitator's eth_simulateV1 cap");
        assertEq(USDC.balanceOf(op.tokenStore()), 4 * PRICE, "held in escrow");
        assertEq(USDC.balanceOf(address(vault)) + USDC.balanceOf(address(op)), 0, "no USDC in Bellwether contracts");
        assertEq(USDC.balanceOf(seller), 0);
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        op.settle(ps[0]);

        uint256 e = _closeAndWord(7);
        _court(e, 1, 2, 2);
        (bool fin, uint256 l, uint256 d) = vault.outcome(e);
        assertTrue(fin);
        assertEq(l, 1);
        assertEq(d, 3);

        uint256 g0 = gasleft();
        op.settle(ps[0]);
        console2.log("fork: settle one (capture + void, first outflow deploys the TokenStore)", g0 - gasleft());
        PaymentInfo[] memory rest = new PaymentInfo[](3);
        (rest[0], rest[1], rest[2]) = (ps[1], ps[2], ps[3]);
        g0 = gasleft();
        op.settleBatch(rest);
        console2.log("fork: settleBatch 3 (capture + void each)", g0 - gasleft());
        assertEq(USDC.balanceOf(seller), 4 * 13_334);
        for (uint256 i; i < 4; ++i) {
            assertEq(USDC.balanceOf(ps[i].payer), FUND - PRICE + 6_666, "buyer refund straight from escrow");
            assertEq(_cap(ps[i]), 0);
        }
        assertEq(USDC.balanceOf(op.tokenStore()), 0);
        vm.expectRevert(BellwetherEscrowOperator.AlreadySettled.selector);
        op.settle(ps[0]);
    }

    function test_fork_unaudited_fullCapture_andSettledFreezesEquivocation() public fork {
        _deploy(0, address(0));
        PaymentInfo[] memory ps = _buyN(3, 0xCAFE);
        uint256 e = _closeAndWord(7);
        op.settle(ps[0]); // releases the epoch, captures 100%
        assertEq(USDC.balanceOf(seller), PRICE);
        assertEq(uint256(vault.epochView(e).status), uint256(BellwetherEscrowVault.Status.Settled));
        // equivocation needs Closed/InCourt: the outcome is frozen for the other two payments
        bytes32 h = ESCROW.getHash(ps[1]);
        bytes memory s1 = _receipt(ps[1].payer, h, bytes32(uint256(1)));
        bytes memory s2 = _receipt(ps[1].payer, h, bytes32(uint256(2)));
        vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector);
        vault.proveEquivocation(ps[1].payer, h, bytes32(uint256(1)), s1, bytes32(uint256(2)), s2);
        PaymentInfo[] memory rest = new PaymentInfo[](2);
        (rest[0], rest[1]) = (ps[1], ps[2]);
        op.settleBatch(rest);
        assertEq(USDC.balanceOf(seller), 3 * PRICE);
    }

    function test_fork_claimedEpochNotCapturable() public fork {
        _deploy(0, address(0));
        PaymentInfo[] memory ps = _buyN(3, 0xC1A1);
        uint256 e = vault.currentEpoch();
        vm.prank(seller);
        vault.closeEpoch();
        vm.deal(ps[0].payer, 1 ether);
        vm.prank(ps[0].payer); // the real payer is the vault's buyer on this rail
        vault.openClaim{value: 3 * 1e15}(e);
        vm.warp(block.timestamp + 2 hours);
        vrf.fulfill(vault.requestRandomness(e), 7);
        vm.expectRevert(BellwetherEscrowVault.Frozen.selector);
        op.settle(ps[0]);
        assertEq(USDC.balanceOf(seller), 0);
    }

    function test_fork_expiryBeforeRuling_settleAndReclaim() public fork {
        _deploy(10_000, address(0));
        (PaymentInfo memory p,) = _buy(0xD00D);
        (PaymentInfo memory p2,) = _buy(0xD00E);
        _buy(0xD00F);
        _closeAndWord(7);
        vm.warp(p.authorizationExpiry);
        op.settle(p); // capture impossible -> void all
        assertEq(USDC.balanceOf(p.payer), FUND);
        assertEq(USDC.balanceOf(seller), 0);
        vm.prank(p2.payer); // or the buyer leaves alone, no Bellwether component needed
        ESCROW.reclaim(p2);
        assertEq(USDC.balanceOf(p2.payer), FUND);
        op.settle(p2); // nothing left: Done, no transfer
        (, BellwetherEscrowOperator.PayState st) = op.pays(ESCROW.getHash(p2));
        assertEq(uint256(st), uint256(BellwetherEscrowOperator.PayState.Done));
    }

    function test_fork_courtTimeout_fullRefund() public fork {
        _deploy(10_000, address(0));
        PaymentInfo[] memory ps = _buyN(3, 0xE0E0);
        uint256 e = _closeAndWord(7);
        vault.drawSample(e);
        vm.warp(block.timestamp + 10 minutes);
        vault.fileDisputes(e);
        vm.warp(block.timestamp + 30 days);
        vault.expire(e);
        op.settleBatch(ps);
        for (uint256 i; i < 3; ++i) {
            assertEq(USDC.balanceOf(ps[i].payer), FUND);
        }
        assertEq(USDC.balanceOf(seller), 0);
    }

    function test_fork_blacklistedPayer_doesNotBlockSeller_retryVoid() public fork {
        _deploy(10_000, address(0));
        PaymentInfo[] memory ps = _buyN(3, 0xBAD0);
        uint256 e = _closeAndWord(7);
        _court(e, 1, 2, 0); // 1/2
        vm.prank(USDC.blacklister());
        USDC.blacklist(ps[0].payer);
        op.settle(ps[0]); // capture lands, the void is caught
        assertEq(USDC.balanceOf(seller), PRICE / 2);
        assertEq(_cap(ps[0]), PRICE / 2);
        (, BellwetherEscrowOperator.PayState st) = op.pays(ESCROW.getHash(ps[0]));
        assertEq(uint256(st), uint256(BellwetherEscrowOperator.PayState.VoidPending));
        vm.expectRevert();
        op.retryVoid(ps[0]);
        vm.prank(USDC.blacklister());
        USDC.unBlacklist(ps[0].payer);
        op.retryVoid(ps[0]);
        assertEq(USDC.balanceOf(ps[0].payer), FUND - PRICE / 2);
    }

    function test_fork_rejects_badPayments_andRecorderOnly() public fork {
        _deploy(10_000, address(0));
        uint256 pk = _pk(0x5E7);
        deal(address(USDC), vm.addr(pk), FUND);
        PaymentInfo memory p = _info(vm.addr(pk));
        p.receiver = address(0xBEEF); // seller swaps payout
        bytes memory sig = _sig(pk, p);
        vm.expectRevert(BellwetherEscrowOperator.BadPayment.selector);
        op.authorize(p, PRICE, COLLECTOR, sig);
        p = _info(vm.addr(pk));
        p.authorizationExpiry = uint48(block.timestamp + 1 days); // too short for the court
        p.refundExpiry = p.authorizationExpiry;
        sig = _sig(pk, p);
        vm.expectRevert(BellwetherEscrowOperator.BadPayment.selector);
        op.authorize(p, PRICE, COLLECTOR, sig);
        p = _info(vm.addr(pk));
        p.authorizationExpiry = type(uint48).max; // Diogo-style "never" deadline
        p.refundExpiry = type(uint48).max;
        sig = _sig(pk, p);
        vm.expectRevert(BellwetherEscrowOperator.BadPayment.selector);
        op.authorize(p, PRICE, COLLECTOR, sig);
        vm.expectRevert(BellwetherEscrowVault.NotRecorder.selector);
        vault.recordSale(address(this), PRICE, bytes32(uint256(1)));
        assertEq(USDC.balanceOf(vm.addr(pk)), FUND);
    }

    // ---------------------------------------------------------------- added cases
    function test_fork_thirdPartyCannotCaptureOrVoid_orAuthorizeDirectly() public fork {
        _deploy(10_000, address(0));
        (PaymentInfo memory p,) = _buy(0x7A7A);
        address[3] memory who = [seller, p.payer, facilitator];
        for (uint256 i; i < 3; ++i) {
            vm.startPrank(who[i]);
            vm.expectRevert();
            ESCROW.capture(p, PRICE, 0, address(0));
            vm.expectRevert();
            ESCROW.void(p);
            vm.stopPrank();
        }
        uint256 pk = _pk(0x7A7B);
        deal(address(USDC), vm.addr(pk), FUND);
        PaymentInfo memory q = _info(vm.addr(pk));
        bytes memory sig = _sig(pk, q);
        vm.prank(facilitator);
        vm.expectRevert();
        ESCROW.authorize(q, PRICE, COLLECTOR, sig); // only info.operator (our contract) may authorize
        assertEq(USDC.balanceOf(op.tokenStore()), PRICE);
    }

    function test_fork_authorizeAfterPreApprovalExpiry_andReplay() public fork {
        _deploy(10_000, address(0));
        uint256 pk = _pk(0x9E9E);
        deal(address(USDC), vm.addr(pk), FUND);
        PaymentInfo memory p = _info(vm.addr(pk));
        bytes memory sig = _sig(pk, p);
        vm.warp(p.preApprovalExpiry);
        vm.expectRevert();
        op.authorize(p, PRICE, COLLECTOR, sig);
        vm.warp(p.preApprovalExpiry - 1);
        op.authorize(p, PRICE, COLLECTOR, sig);
        vm.expectRevert(); // PaymentAlreadyCollected
        op.authorize(p, PRICE, COLLECTOR, sig);
        assertEq(USDC.balanceOf(vm.addr(pk)), FUND - PRICE);
    }

    function test_fork_settleBatch40_under3M() public fork {
        _deploy(10_000, address(0));
        PaymentInfo[] memory ps = _buyN(40, 0x4000);
        uint256 e = _closeAndWord(7);
        _court(e, 1, 2, 2);
        PaymentInfo[] memory one = new PaymentInfo[](1);
        one[0] = ps[0];
        op.settleBatch(one); // first outflow deploys the TokenStore clone
        PaymentInfo[] memory b = new PaymentInfo[](39);
        for (uint256 i; i < 39; ++i) {
            b[i] = ps[i + 1];
        }
        uint256 g = gasleft();
        op.settleBatch(b);
        uint256 used = g - gasleft();
        console2.log("fork: settleBatch 39, total", used);
        console2.log("fork: settleBatch 39, per payment", used / 39);
        assertLt(used, 3_000_000);
        assertEq(USDC.balanceOf(seller), 40 * 13_334);
        assertEq(USDC.balanceOf(op.tokenStore()), 0);
    }

    /// Files on the real KlerosCore (court 8, real arbitrationCost), then rules as KlerosCore.
    function test_fork_realKlerosCore_fileAndRule() public fork {
        vrf = new MockVRFCoordinator();
        arb = MockArbitrator(address(0)); // not used
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        BellwetherEscrowVault.Config memory c = BellwetherEscrowVault.Config({
            arbitrator: IArbitratorV2(KLEROS_CORE),
            arbitratorExtraData: abi.encode(uint256(8), uint256(3), uint256(1)),
            legacyDisputeRequest: false,
            recorder: predicted,
            vrfCoordinator: address(vrf),
            vrfKeyHash: bytes32(uint256(1)),
            vrfSubId: 1,
            seller: seller,
            signer: signerAddr,
            agreementCid: "QmYJMW4saX7NTEF39VKSJGr5YNFupMAQGVq9d7PSGSNj4m",
            sellerName: "Sage Research API - escrow",
            price: PRICE,
            epochDuration: 1 hours,
            holdback: 2 hours,
            disclosureWindow: 10 minutes,
            auditBps: 10_000,
            k: 3,
            spares: 0
        });
        vault = new BellwetherEscrowVault(c);
        op = new BellwetherEscrowOperator(ESCROW, COLLECTOR, address(USDC), vault);
        vault.setTemplateId(205);
        uint256 cost = IArbitratorV2(KLEROS_CORE).arbitrationCost(c.arbitratorExtraData);
        console2.log("fork: KlerosCore court 8 arbitrationCost (wei)", cost);
        vault.fundFees{value: 3 * cost}();
        PaymentInfo[] memory ps = _buyN(4, 0x6060);
        uint256 e = _closeAndWord(11);
        vault.drawSample(e);
        vm.warp(block.timestamp + 10 minutes);
        vault.fileDisputes(e);
        BellwetherEscrowVault.Slot[] memory sl = vault.slotsOf(e);
        uint256[3] memory r = [uint256(1), 1, 2];
        for (uint256 i; i < 3; ++i) {
            vm.prank(KLEROS_CORE);
            vault.rule(sl[i].disputeId, r[i]);
        }
        vm.prank(makeAddr("notKleros"));
        vm.expectRevert();
        vault.rule(sl[0].disputeId, 2);
        vault.finalize(e);
        (bool fin, uint256 l, uint256 d) = vault.outcome(e);
        assertTrue(fin);
        assertEq(l, 2);
        assertEq(d, 3);
        op.settleBatch(ps);
        uint256 refund = PRICE * 2 / 3; // 13333
        assertEq(USDC.balanceOf(seller), 4 * (PRICE - refund));
        for (uint256 i; i < 4; ++i) {
            assertEq(USDC.balanceOf(ps[i].payer), FUND - PRICE + refund);
        }
    }
}
