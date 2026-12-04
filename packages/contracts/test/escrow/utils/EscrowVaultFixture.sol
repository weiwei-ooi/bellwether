// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {BellwetherEscrowVault} from "../../../src/escrow/BellwetherEscrowVault.sol";
import {BellwetherEscrowOperator} from "../../../src/escrow/BellwetherEscrowOperator.sol";
import {PaymentInfo, IAuthCaptureEscrow} from "../../../src/escrow/IAuthCaptureEscrow.sol";
import {IArbitratorV2} from "../../../src/interfaces/IArbitratorV2.sol";
import {MockArbitrator} from "../../../src/mocks/MockArbitrator.sol";
import {MockVRFCoordinator} from "../../../src/mocks/MockVRFCoordinator.sol";
import {StandardMerkleTree} from "../../utils/StandardMerkleTree.sol";
import {MockUSDC3009} from "./MockUSDC3009.sol";
import {AuthCaptureEscrow} from "../vendor/commerce-payments/AuthCaptureEscrow.sol";
import {ERC3009PaymentCollector} from "../vendor/commerce-payments/collectors/ERC3009PaymentCollector.sol";

/// @notice Escrow-rail twin of test/utils/VaultFixture.sol: same constants, keys and court helpers, but every
///         sale is a real escrowed x402 auth-capture payment (vendored commerce-payments v1.1 AuthCaptureEscrow +
///         ERC3009PaymentCollector, buyer-signed ERC-3009 receiveWithAuthorization) authorized through
///         BellwetherEscrowOperator, which records it in BellwetherEscrowVault. The v0 money calls map to the
///         operator: `_distribute` / `_release` settle the epoch's payments (capture seller share, void refunds).
abstract contract EscrowVaultFixture is Test {
    uint256 internal constant PRICE = 20_000; // 0.02 USDC
    uint256 internal constant COST = 0.01 ether;
    uint8 internal constant K = 5;
    uint8 internal constant SPARES = 2;
    uint64 internal constant EPOCH = 1 days;
    uint64 internal constant HOLDBACK = 1 hours;
    uint64 internal constant WINDOW = 10 minutes;
    string internal constant CID = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
    string internal constant RESP_CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
    bytes32 internal constant KEYHASH = keccak256("keyhash");
    uint256 internal constant SUBID = 42;
    uint256 internal constant NB = 4; // distinct buyers
    address internal constant MULTICALL3 = 0xcA11bde05977b3631167028862bE2a173976CA11;

    MockUSDC3009 internal usdc;
    MockArbitrator internal arb;
    MockVRFCoordinator internal vrf;
    AuthCaptureEscrow internal escrow;
    ERC3009PaymentCollector internal collector;
    BellwetherEscrowVault internal vault;
    BellwetherEscrowOperator internal op;

    address internal seller = makeAddr("seller");
    address internal signer;
    uint256 internal signerPk;
    address[NB] internal buyers;
    uint256[NB] internal buyerPks;
    address internal relayer = makeAddr("facilitator");

    mapping(bytes32 => bytes32) internal respOf; // paymentHash => responseHash
    bytes32[] internal leaves;

    // payments per operator and epoch, in sale order, with a settle cursor (the v0 distribute cursor)
    mapping(address => mapping(uint256 => PaymentInfo[])) internal _pays;
    mapping(address => mapping(uint256 => uint256)) internal _cursor;
    mapping(address => uint256) internal pkOf;
    uint256 internal saltSeq;

    function setUp() public virtual {
        vm.warp(1_000_000);
        (signer, signerPk) = makeAddrAndKey("signer");
        for (uint256 i; i < NB; ++i) {
            (buyers[i], buyerPks[i]) = makeAddrAndKey(string.concat("buyer", vm.toString(i)));
            pkOf[buyers[i]] = buyerPks[i];
        }
        usdc = new MockUSDC3009();
        arb = new MockArbitrator(COST);
        vrf = new MockVRFCoordinator();
        escrow = new AuthCaptureEscrow();
        collector = new ERC3009PaymentCollector(address(escrow), MULTICALL3);
        vault = _deploy(_cfg());
        for (uint256 i; i < NB; ++i) {
            usdc.mint(buyers[i], 1_000e6);
        }
    }

    function _cfg() internal view returns (BellwetherEscrowVault.Config memory c) {
        c.arbitrator = IArbitratorV2(address(arb));
        c.arbitratorExtraData = abi.encode(uint256(8), uint256(3), uint256(1));
        c.legacyDisputeRequest = false;
        c.recorder = address(1); // replaced by the predicted operator address in _deploy
        c.vrfCoordinator = address(vrf);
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
        c.k = K;
        c.spares = SPARES;
    }

    /// @dev Vault with the predicted operator as recorder, then the operator (constructor checks the link).
    function _deploy(BellwetherEscrowVault.Config memory c) internal returns (BellwetherEscrowVault v) {
        c.recorder = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        v = new BellwetherEscrowVault(c);
        op = new BellwetherEscrowOperator(IAuthCaptureEscrow(address(escrow)), address(collector), address(usdc), v);
        assertEq(address(op), c.recorder, "recorder prediction");
        v.setTemplateId(0);
        delete leaves;
    }

    /// @dev As _deploy but without setTemplateId (F2 tests).
    function _deployNoTemplate(BellwetherEscrowVault.Config memory c) internal returns (BellwetherEscrowVault v) {
        c.recorder = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        v = new BellwetherEscrowVault(c);
        op = new BellwetherEscrowOperator(IAuthCaptureEscrow(address(escrow)), address(collector), address(usdc), v);
        delete leaves;
    }

    // ---------------------------------------------------------------- escrow payments
    function _info(address payer, uint256 salt) internal view returns (PaymentInfo memory p) {
        uint48 exp = uint48(block.timestamp + op.minHold() + 12 hours);
        p = PaymentInfo({
            operator: address(op),
            payer: payer,
            receiver: op.seller(),
            token: address(usdc),
            maxAmount: uint120(op.price()),
            preApprovalExpiry: uint48(block.timestamp + 120),
            authorizationExpiry: exp,
            refundExpiry: exp,
            minFeeBps: 0,
            maxFeeBps: 0,
            feeReceiver: address(0),
            salt: salt
        });
    }

    /// @dev The buyer's ERC-3009 ReceiveWithAuthorization to the collector, nonce = payer-agnostic payment hash.
    function _sigFor(uint256 pk, PaymentInfo memory p) internal view returns (bytes memory) {
        address payer = p.payer;
        p.payer = address(0);
        bytes32 nonce = escrow.getHash(_toEscrow(p));
        p.payer = payer;
        bytes32 sh = keccak256(
            abi.encode(
                usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                payer,
                address(collector),
                uint256(p.maxAmount),
                uint256(0),
                uint256(p.preApprovalExpiry),
                nonce
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), sh)));
        return abi.encodePacked(r, s, v);
    }

    function _toEscrow(PaymentInfo memory p) internal pure returns (AuthCaptureEscrow.PaymentInfo memory q) {
        assembly {
            q := p
        } // identical layout (both are the commerce-payments v1.1 struct)
    }

    function _hashOf(PaymentInfo memory p) internal view returns (bytes32) {
        return escrow.getHash(_toEscrow(p));
    }

    /// @dev One escrowed sale by `payer` (key `pk`) through the operator, relayed by the facilitator.
    function _pay(uint256 pk, uint256 salt) internal returns (PaymentInfo memory p, bytes32 h, uint256 e) {
        p = _info(vm.addr(pk), salt);
        bytes memory sig = _sigFor(pk, p);
        vm.prank(relayer);
        op.authorize(p, op.price(), address(collector), sig);
        h = _hashOf(p);
        (uint64 ePlus1,) = op.pays(h);
        e = ePlus1 - 1;
        _pays[address(op)][e].push(p);
    }

    /// @dev VaultFixture-compatible: one sale by buyer b, salt derived from `nonce`; the vault's nonce is the
    ///      escrow payment hash, which is what the leaf and the receipt bind.
    function _buy(uint256 b, bytes32 nonce) internal returns (bytes32 h) {
        (, h,) = _pay(buyerPks[b], uint256(nonce));
        bytes32 rh = keccak256(abi.encode("response", h));
        respOf[h] = rh;
        leaves.push(StandardMerkleTree.leafHash(buyers[b], h, rh));
    }

    function _nonce(uint256 i) internal view returns (bytes32) {
        return keccak256(abi.encode(address(vault), vault.currentEpoch(), i, saltSeq));
    }

    function _makeSales(uint256 n) internal {
        delete leaves;
        saltSeq++;
        for (uint256 i; i < n; ++i) {
            _buy(i % NB, _nonce(i));
        }
    }

    function _paysOf(uint256 e) internal view returns (PaymentInfo[] memory) {
        return _pays[address(op)][e];
    }

    function _store() internal view returns (address) {
        return escrow.getTokenStore(address(op));
    }

    /// @dev v0 `distribute(e, maxCount)` on this rail: settle the next `maxCount` payments of epoch e. Runs as one
    ///      external self-call so `vm.expectRevert` applies to the whole batch, like the single v0 call.
    function _distribute(uint256 e, uint256 maxCount) internal {
        this.escrowSettleRange(e, maxCount);
    }

    /// @dev v0 `release(e)` on this rail: settle every remaining payment of epoch e.
    function _release(uint256 e) internal {
        this.escrowSettleRange(e, type(uint256).max);
    }

    function escrowSettleRange(uint256 e, uint256 maxCount) external {
        require(msg.sender == address(this), "fixture only");
        PaymentInfo[] storage ps = _pays[address(op)][e];
        uint256 i = _cursor[address(op)][e];
        uint256 end = maxCount > ps.length - i ? ps.length : i + maxCount;
        for (; i < end; ++i) {
            op.settle(ps[i]);
        }
        _cursor[address(op)][e] = i;
    }

    /// @dev v0 `epochView(e).paidOut` on this rail: what settled payments of e voided (or left pending for a
    ///      blacklisted buyer, which v0 credited to `owed`): price minus what the seller captured.
    function _paidOut(uint256 e) internal view returns (uint256 paid) {
        PaymentInfo[] storage ps = _pays[address(op)][e];
        for (uint256 i; i < ps.length; ++i) {
            bytes32 h = _hashOf(ps[i]);
            (, BellwetherEscrowOperator.PayState st) = op.pays(h);
            if (st == BellwetherEscrowOperator.PayState.Held) continue;
            (,, uint120 captured) = escrow.paymentState(h);
            paid += ps[i].maxAmount - captured;
        }
    }

    // ---------------------------------------------------------------- court helpers (as VaultFixture)
    function _commit() internal returns (bytes32 root) {
        root = StandardMerkleTree.root(leaves);
        uint256 e = vault.currentEpoch();
        vm.prank(signer);
        vault.commitResponses(e, root);
    }

    function _warpToVrf(uint256 e) internal {
        BellwetherEscrowVault.Epoch memory ep = vault.epochView(e);
        uint256 t = uint256(ep.closedAt) + vault.COMMIT_GRACE();
        if (ep.claimant == address(0) && ep.holdbackEnd > t) t = ep.holdbackEnd;
        if (block.timestamp < t) vm.warp(t);
    }

    function _sellerClose() internal {
        uint256 e = vault.currentEpoch();
        if (vault.salesCount(e) < vault.k()) {
            uint256 t = uint256(vault.epochView(e).openedAt) + vault.epochDuration();
            if (block.timestamp < t) vm.warp(t);
        }
        vm.prank(seller);
        vault.closeEpoch();
    }

    function _closeAndFulfil(uint256 word) internal returns (uint256 e) {
        e = vault.currentEpoch();
        _sellerClose();
        _warpToVrf(e);
        uint256 req = vault.requestRandomness(e);
        assertTrue(vrf.fulfill(req, word), "fulfil callback failed");
    }

    function _receiptSig(address buyer, bytes32 nonce, bytes32 rh) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, vault.receiptDigest(buyer, nonce, rh));
        return abi.encodePacked(r, s, v);
    }

    function _saleAtSlot(uint256 e, uint256 slot) internal view returns (BellwetherEscrowVault.SaleEntry memory) {
        BellwetherEscrowVault.Slot[] memory sl = vault.slotsOf(e);
        return vault.salesPage(e, sl[slot].saleIndex, 1)[0];
    }

    function _disclose(uint256 e, uint256 slot) internal {
        BellwetherEscrowVault.SaleEntry memory s = _saleAtSlot(e, slot);
        bytes32 rh = respOf[s.nonce];
        bytes32[] memory p = StandardMerkleTree.proof(leaves, StandardMerkleTree.leafHash(s.buyer, s.nonce, rh));
        bytes memory sig = _receiptSig(s.buyer, s.nonce, rh);
        vm.prank(seller);
        vault.disclose(e, slot, rh, RESP_CID, sig, p);
    }

    function _disputeOf(uint256 e, uint256 slot) internal view returns (uint256) {
        return vault.slotsOf(e)[slot].disputeId;
    }

    function _toCourt(uint256 n) internal returns (uint256 e) {
        _makeSales(n);
        _commit();
        e = _closeAndFulfil(7);
        vault.drawSample(e);
        vault.fundFees{value: COST * (K + SPARES)}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
    }

    function _status(uint256 e) internal view returns (BellwetherEscrowVault.Status) {
        return vault.epochView(e).status;
    }
}
