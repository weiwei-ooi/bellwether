// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {BellwetherVault} from "../../src/BellwetherVault.sol";
import {IArbitratorV2} from "../../src/interfaces/IArbitratorV2.sol";
import {IEIP3009} from "../../src/interfaces/IEIP3009.sol";
import {MockArbitrator} from "../../src/mocks/MockArbitrator.sol";
import {MockUSDC} from "../../src/mocks/MockUSDC.sol";
import {MockVRFCoordinator} from "../../src/mocks/MockVRFCoordinator.sol";
import {StandardMerkleTree} from "./StandardMerkleTree.sol";

/// @notice Shared deployment and flow helpers for the vault tests.
abstract contract VaultFixture is Test {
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

    MockUSDC internal usdc;
    MockArbitrator internal arb;
    MockVRFCoordinator internal vrf;
    BellwetherVault internal vault;

    address internal seller = makeAddr("seller");
    address internal signer;
    uint256 internal signerPk;
    address[NB] internal buyers;
    uint256[NB] internal buyerPks;
    address internal relayer = makeAddr("facilitator");

    // per-vault bookkeeping of what the seller committed
    mapping(bytes32 => bytes32) internal respOf; // nonce => responseHash
    bytes32[] internal leaves;

    function setUp() public virtual {
        vm.warp(1_000_000);
        (signer, signerPk) = makeAddrAndKey("signer");
        for (uint256 i; i < NB; ++i) {
            (buyers[i], buyerPks[i]) = makeAddrAndKey(string.concat("buyer", vm.toString(i)));
        }
        usdc = new MockUSDC();
        arb = new MockArbitrator(COST);
        vrf = new MockVRFCoordinator();
        vault = _deploy(_cfg());
        for (uint256 i; i < NB; ++i) {
            usdc.mint(buyers[i], 1_000e6);
        }
    }

    function _cfg() internal view returns (BellwetherVault.Config memory c) {
        c.arbitrator = IArbitratorV2(address(arb));
        c.arbitratorExtraData = abi.encode(uint256(8), uint256(3), uint256(1));
        c.legacyDisputeRequest = false;
        c.usdc = IEIP3009(address(usdc));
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

    function _deploy(BellwetherVault.Config memory c) internal returns (BellwetherVault v) {
        v = new BellwetherVault(c);
        v.setTemplateId(0); // v0.1 F2: fileDisputes needs a template (0 is a valid registry id)
        delete leaves;
    }

    // ---------------------------------------------------------------- EIP-3009
    function _sign3009(uint256 pk, address from, address to, uint256 value, uint256 validBefore, bytes32 nonce)
        internal
        view
        returns (bytes memory)
    {
        bytes32 structHash = keccak256(
            abi.encode(usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), from, to, value, uint256(0), validBefore, nonce)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    /// @dev One sale by buyer b with a fresh nonce; records the committed response hash.
    function _buy(uint256 b, bytes32 nonce) internal {
        uint256 p = vault.price(); // PRICE unless a test deployed with a fuzzed price
        bytes memory sig = _sign3009(buyerPks[b], buyers[b], address(vault), p, block.timestamp + 1 hours, nonce);
        vm.prank(relayer);
        vault.settleX402(buyers[b], p, 0, block.timestamp + 1 hours, nonce, sig);
        bytes32 rh = keccak256(abi.encode("response", nonce));
        respOf[nonce] = rh;
        leaves.push(StandardMerkleTree.leafHash(buyers[b], nonce, rh));
    }

    function _nonce(uint256 i) internal view returns (bytes32) {
        return keccak256(abi.encode(address(vault), vault.currentEpoch(), i));
    }

    function _makeSales(uint256 n) internal {
        delete leaves;
        for (uint256 i; i < n; ++i) {
            _buy(i % NB, _nonce(i));
        }
    }

    function _commit() internal returns (bytes32 root) {
        root = StandardMerkleTree.root(leaves);
        uint256 e = vault.currentEpoch();
        vm.prank(signer);
        vault.commitResponses(e, root);
    }

    /// @dev Warps to the first moment requestRandomness(e) is allowed: closedAt + COMMIT_GRACE, and
    ///      holdbackEnd too when the epoch has no claim (F1: the sample stays unknown while claims are open).
    function _warpToVrf(uint256 e) internal {
        BellwetherVault.Epoch memory ep = vault.epochView(e);
        uint256 t = uint256(ep.closedAt) + vault.COMMIT_GRACE();
        if (ep.claimant == address(0) && ep.holdbackEnd > t) t = ep.holdbackEnd;
        if (block.timestamp < t) vm.warp(t);
    }

    /// @dev The seller closes the current epoch. v0.1 F7: an early close needs at least k sales, so with
    ///      fewer it first waits out epochDuration (anyone may close then; the seller still sends it).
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

    function _saleAtSlot(uint256 e, uint256 slot) internal view returns (BellwetherVault.SaleEntry memory) {
        BellwetherVault.Slot[] memory sl = vault.slotsOf(e);
        return vault.salesPage(e, sl[slot].saleIndex, 1)[0];
    }

    function _disclose(uint256 e, uint256 slot) internal {
        BellwetherVault.SaleEntry memory s = _saleAtSlot(e, slot);
        bytes32 rh = respOf[s.nonce];
        bytes32[] memory p = StandardMerkleTree.proof(leaves, StandardMerkleTree.leafHash(s.buyer, s.nonce, rh));
        bytes memory sig = _receiptSig(s.buyer, s.nonce, rh);
        vm.prank(seller); // F1: disclose is seller- or signer-only
        vault.disclose(e, slot, rh, RESP_CID, sig, p);
    }

    function _disputeOf(uint256 e, uint256 slot) internal view returns (uint256) {
        return vault.slotsOf(e)[slot].disputeId;
    }

    /// @dev Sales → commit → close → VRF (audited) → draw → file (after window). Returns the epoch.
    function _toCourt(uint256 n) internal returns (uint256 e) {
        _makeSales(n);
        _commit();
        e = _closeAndFulfil(7);
        vault.drawSample(e);
        vault.fundFees{value: COST * (K + SPARES)}();
        vm.warp(block.timestamp + WINDOW);
        vault.fileDisputes(e);
    }

    function _status(uint256 e) internal view returns (BellwetherVault.Status) {
        return vault.epochView(e).status;
    }
}
