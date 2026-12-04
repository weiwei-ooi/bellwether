// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {BellwetherVault} from "../../src/BellwetherVault.sol";
import {BellwetherEscrowVault} from "../../src/escrow/BellwetherEscrowVault.sol";
import {BellwetherEscrowOperator} from "../../src/escrow/BellwetherEscrowOperator.sol";
import {PaymentInfo, IAuthCaptureEscrow} from "../../src/escrow/IAuthCaptureEscrow.sol";
import {IArbitratorV2} from "../../src/interfaces/IArbitratorV2.sol";
import {IEIP3009} from "../../src/interfaces/IEIP3009.sol";
import {MockArbitrator} from "../../src/mocks/MockArbitrator.sol";
import {MockUSDC} from "../../src/mocks/MockUSDC.sol";
import {MockVRFCoordinator} from "../../src/mocks/MockVRFCoordinator.sol";
import {MockUSDC3009} from "./utils/MockUSDC3009.sol";
import {EscrowVaultFixture} from "./utils/EscrowVaultFixture.sol";

/// @dev Stand-in for BellwetherEscrowVault with a settable outcome, so the operator's split can be fuzzed over the
///      whole price range it accepts (uint120) and any (liable, decided), on the real vendored escrow.
contract OutcomeVault {
    address public recorder;
    address public seller;
    uint256 public price;
    uint64 public constant epochDuration = 1 hours;
    uint64 public constant holdback = 2 hours;
    uint64 public constant COMMIT_GRACE = 10 minutes;
    uint256 public constant VRF_TIMEOUT = 7 days;
    uint256 public constant COURT_TIMEOUT = 30 days;
    uint256 public currentEpoch;
    uint64 internal openedAt;
    bool internal fin;
    uint256 internal liable;
    uint256 internal decided;

    constructor(address recorder_, address seller_, uint256 price_) {
        (recorder, seller, price, openedAt) = (recorder_, seller_, price_, uint64(block.timestamp));
    }

    function setOutcome(uint256 l, uint256 d) external {
        (fin, liable, decided) = (true, l, d);
    }

    function epochView(uint256) external view returns (BellwetherEscrowVault.Epoch memory ep) {
        ep.openedAt = openedAt;
    }

    function closeEpoch() external {
        currentEpoch++;
        openedAt = uint64(block.timestamp);
    }

    function recordSale(address, uint256, bytes32) external view returns (uint256, uint256) {
        require(msg.sender == recorder, "recorder");
        return (currentEpoch, 0);
    }

    function outcome(uint256) external view returns (bool, uint256, uint256) {
        return (fin, liable, decided);
    }

    function release(uint256) external pure {
        revert("not releasable");
    }

    function isAudited(uint256) external pure returns (bool) {
        return true;
    }
}

/// @notice Fuzz tests for the escrow rail (spec §9.2 differential fuzz, §9.3 arithmetic fuzz).
contract EscrowFuzzTest is EscrowVaultFixture {
    // ================================================================ §9.3: the split, any price and r̂
    /// forge-config: default.fuzz.runs = 2000
    function testFuzz_split_conservesAndMatchesDistribute(uint256 price, uint256 l, uint256 d, uint256 pk) public {
        price = bound(price, 1, type(uint120).max);
        d = bound(d, 1, 64);
        l = bound(l, 0, d);
        pk = bound(pk, 1, 1e30);
        address payer = vm.addr(pk);
        vm.assume(payer != seller);

        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        OutcomeVault ov = new OutcomeVault(predicted, seller, price);
        op = new BellwetherEscrowOperator(
            IAuthCaptureEscrow(address(escrow)), address(collector), address(usdc), BellwetherEscrowVault(address(ov))
        );
        assertEq(op.minHold(), 40 days + 3 hours + 10 minutes);

        usdc.mint(payer, price);
        (PaymentInfo memory p,,) = _pay(pk, 1);
        assertEq(usdc.balanceOf(_store()), price);
        ov.setOutcome(l, d);
        (uint256 c, uint256 r, bool ready) = op.preview(p);
        assertTrue(ready);
        op.settle(p);

        uint256 refund = price * l / d; // BellwetherVault.distribute
        assertEq(r, refund);
        assertEq(c, price - refund);
        assertEq(usdc.balanceOf(payer), refund, "buyer refund from escrow");
        assertEq(usdc.balanceOf(seller), price - refund, "seller capture");
        assertEq(usdc.balanceOf(seller) + usdc.balanceOf(payer), price, "conservation");
        assertEq(usdc.balanceOf(_store()), 0);
        assertEq(usdc.balanceOf(address(op)), 0);
        (, BellwetherEscrowOperator.PayState st) = op.pays(_hashOf(p));
        assertEq(uint256(st), uint256(BellwetherEscrowOperator.PayState.Done));
    }

    // ================================================================ §9.2: v0 vs v0.2E, same everything
    MockUSDC internal usdc0;
    MockArbitrator internal arb0;
    MockVRFCoordinator internal vrf0;
    BellwetherVault internal v0;
    uint256 internal bits;

    function _next3() internal returns (uint256 r) {
        r = bits % 3;
        bits /= 3;
    }

    function _sign0(uint256 pk, address from, bytes32 nonce) internal view returns (bytes memory) {
        bytes32 sh = keccak256(
            abi.encode(
                usdc0.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), from, address(v0), PRICE, uint256(0), block.timestamp + 1 hours, nonce
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", usdc0.DOMAIN_SEPARATOR(), sh)));
        return abi.encodePacked(r, s, v);
    }

    function _setupV0(uint8 k, uint8 spares) internal {
        usdc0 = new MockUSDC();
        arb0 = new MockArbitrator(COST);
        vrf0 = new MockVRFCoordinator();
        BellwetherVault.Config memory c;
        c.arbitrator = IArbitratorV2(address(arb0));
        c.arbitratorExtraData = abi.encode(uint256(8), uint256(3), uint256(1));
        c.usdc = IEIP3009(address(usdc0));
        c.vrfCoordinator = address(vrf0);
        c.vrfKeyHash = KEYHASH;
        c.vrfSubId = SUBID;
        c.seller = seller;
        c.signer = signer;
        c.agreementCid = CID;
        c.sellerName = "Sage Research API";
        c.price = PRICE;
        c.epochDuration = EPOCH;
        c.holdback = HOLDBACK;
        c.disclosureWindow = WINDOW;
        c.auditBps = 10_000;
        c.k = k;
        c.spares = spares;
        v0 = new BellwetherVault(c);
        v0.setTemplateId(0);
        for (uint256 i; i < NB; ++i) {
            usdc0.mint(buyers[i], 1_000e6);
        }
        BellwetherEscrowVault.Config memory ce = _cfg();
        ce.k = k;
        ce.spares = spares;
        vault = _deploy(ce);
    }

    function _give(uint256 e, uint256 slot, uint256 ruling) internal {
        arb0.giveRuling(v0.slotsOf(e)[slot].disputeId, ruling);
        arb.giveRuling(vault.slotsOf(e)[slot].disputeId, ruling);
    }

    /// forge-config: default.fuzz.runs = 300
    function testFuzz_differential_v0VsEscrow(uint8 n8, uint256 word, uint256 rulingBits, uint256 buyerBits) public {
        uint8 k = 3;
        uint8 spares = 2;
        _setupV0(k, spares);
        uint256 n = bound(n8, k, 14);
        bits = rulingBits;

        PaymentInfo[] memory ps = new PaymentInfo[](n);
        for (uint256 i; i < n; ++i) {
            uint256 b = (buyerBits >> (2 * i)) % NB;
            bytes32 nonce = keccak256(abi.encode("diff", i));
            v0.settleX402(buyers[b], PRICE, 0, block.timestamp + 1 hours, nonce, _sign0(buyerPks[b], buyers[b], nonce));
            (ps[i],,) = _pay(buyerPks[b], uint256(nonce));
        }
        // close both (seller, n >= k), word, draw
        vm.startPrank(seller);
        v0.closeEpoch();
        vault.closeEpoch();
        vm.stopPrank();
        vm.warp(block.timestamp + HOLDBACK);
        vrf0.fulfill(v0.requestRandomness(0), word);
        vrf.fulfill(vault.requestRandomness(0), word);
        v0.drawSample(0);
        vault.drawSample(0);
        assertEq(keccak256(abi.encode(v0.sampleIndices(0))), keccak256(abi.encode(vault.sampleIndices(0))), "same sample");
        v0.fundFees{value: COST * (k + spares)}();
        vault.fundFees{value: COST * (k + spares)}();
        vm.warp(block.timestamp + WINDOW);
        v0.fileDisputes(0);
        vault.fileDisputes(0);
        for (uint256 s; s < k; ++s) {
            uint256 r = _next3();
            _give(0, s, r);
            while (r == 0) {
                try v0.replaceRefused(0, s) {
                    vault.replaceRefused(0, s);
                } catch {
                    vm.expectRevert(); // no spare left on either
                    vault.replaceRefused(0, s);
                    break;
                }
                r = _next3();
                // the active slot's new dispute is the last filed one
                arb0.giveRuling(_lastDispute0(), r);
                arb.giveRuling(_lastDisputeE(), r);
            }
        }
        v0.finalize(0);
        vault.finalize(0);
        (uint256 l0, uint256 d0) = v0.harmRate(0);
        (bool fin, uint256 l1, uint256 d1) = vault.outcome(0);
        assertTrue(fin);
        assertEq(l0, l1, "same liable");
        assertEq(d0, d1, "same decided");

        // money: v0 distribute + release vs escrow settle
        uint256[NB] memory before;
        for (uint256 i; i < NB; ++i) {
            before[i] = usdc.balanceOf(buyers[i]);
            assertEq(usdc0.balanceOf(buyers[i]), before[i], "same spend");
        }
        v0.distribute(0, n);
        v0.release(0);
        op.settleBatch(ps);
        for (uint256 i; i < NB; ++i) {
            assertEq(usdc.balanceOf(buyers[i]), usdc0.balanceOf(buyers[i]), "same refund per buyer");
        }
        assertEq(usdc.balanceOf(seller), usdc0.balanceOf(seller), "same seller payout");
        assertEq(usdc.balanceOf(_store()), 0);
        assertEq(usdc0.balanceOf(address(v0)), 0);
    }

    function _lastDispute0() internal view returns (uint256) {
        return arb0.disputeCount() - 1;
    }

    function _lastDisputeE() internal view returns (uint256) {
        return arb.disputeCount() - 1;
    }
}
