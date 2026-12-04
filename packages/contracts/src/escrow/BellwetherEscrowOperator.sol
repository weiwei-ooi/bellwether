// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {PaymentInfo, IAuthCaptureEscrow} from "./IAuthCaptureEscrow.sol";
import {BellwetherEscrowVault} from "./BellwetherEscrowVault.sol";

/// @title BellwetherEscrowOperator (escrow rail)
/// @notice The AuthCaptureEscrow operator for one Bellwether escrow seller. Spec: docs/spec/escrow-rail.md §4.2.
///         Buyers' USDC is authorized into Coinbase's commerce-payments v1.1 AuthCaptureEscrow (as deployed by
///         Diogo's kleros-x402 on Arbitrum Sepolia) with this contract as `operator`, and never reaches the seller
///         or Bellwether until the seller's BellwetherEscrowVault epoch has a final outcome. Then each payment is
///         split exactly like BellwetherVault.distribute: the buyer gets `floor(price × liable / decided)` back by
///         `void`, straight from escrow, and the seller receives the rest by `capture`.
///
///         Keyless: no owner, no admin, no upgrade, no other path to `capture` or `void`, never holds USDC.
///         Every function is permissionless and fully determined by the buyer's signed PaymentInfo, the vault's
///         outcome and the clock. If everything Bellwether runs stalls, the buyer calls `escrow.reclaim` after
///         `authorizationExpiry` (at most `maxHold` after the sale) and gets 100% back.
///
///         Pattern after Diogo's kleros-x402 `KlerosCaptureAuthorizer` (collect-only "custom" operator: the x402
///         auth-capture facilitator relays only `authorize`; every capture/void is the operator's own call).
contract BellwetherEscrowOperator is ReentrancyGuardTransient {
    /// @notice Time left after the longest court path (VRF and court timeouts) for anyone to call `settle`.
    uint256 public constant SETTLE_SLACK = 3 days;
    /// @notice Width of the accepted authorizationExpiry window: [now + minHold, now + minHold + HOLD_WINDOW].
    uint256 public constant HOLD_WINDOW = 1 days;

    IAuthCaptureEscrow public immutable escrow;
    /// @notice The only token collector accepted (ERC3009PaymentCollector, pinned at deploy).
    address public immutable collector;
    address public immutable token;
    BellwetherEscrowVault public immutable vault;
    /// @notice = PaymentInfo.receiver of every payment: the only address `capture` can pay.
    address public immutable seller;
    uint256 public immutable price;
    /// @notice authorizationExpiry must be in [now + minHold, now + maxHold] at authorize time (§4.3).
    uint256 public immutable minHold;
    uint256 public immutable maxHold;

    enum PayState {
        None,
        Held,
        VoidPending,
        Done
    }

    struct Pay {
        uint64 epochPlus1;
        PayState state;
    }

    mapping(bytes32 paymentHash => Pay) public pays;

    event EscrowSale(bytes32 indexed paymentHash, uint256 indexed epoch, uint256 index, address indexed payer);
    event EscrowSettled(
        bytes32 indexed paymentHash, uint256 indexed epoch, uint256 captured, uint256 voided, bool voidOk
    );
    event VoidRetried(bytes32 indexed paymentHash, uint256 voided);

    error ZeroAddress();
    error NoCode();
    error RecorderMismatch();
    error BadPrice();
    error BadPayment();
    error Unknown();
    error AlreadySettled();
    error NotVoidPending();
    error AuthorizeMismatch();

    constructor(IAuthCaptureEscrow escrow_, address collector_, address token_, BellwetherEscrowVault vault_) {
        if (
            address(escrow_) == address(0) || collector_ == address(0) || token_ == address(0)
                || address(vault_) == address(0)
        ) revert ZeroAddress();
        if (address(escrow_).code.length == 0 || collector_.code.length == 0 || token_.code.length == 0) {
            revert NoCode();
        }
        if (vault_.recorder() != address(this)) revert RecorderMismatch();
        uint256 p = vault_.price();
        if (p == 0 || p > type(uint120).max) revert BadPrice();
        escrow = escrow_;
        collector = collector_;
        token = token_;
        vault = vault_;
        seller = vault_.seller();
        price = p;
        uint256 minH = uint256(vault_.epochDuration()) + vault_.COMMIT_GRACE() + vault_.holdback()
            + vault_.VRF_TIMEOUT() + vault_.COURT_TIMEOUT() + SETTLE_SLACK;
        minHold = minH;
        maxHold = minH + HOLD_WINDOW;
    }

    // =============================================================================================
    // Collect (relayed by the x402 auth-capture facilitator as a "custom" operator)
    // =============================================================================================

    /// @notice Authorizes the buyer's payment into escrow and records it as a sale of the vault's current
    ///         epoch, in one transaction. Permissionless: the buyer's ERC-3009 signature (nonce = payer-agnostic
    ///         payment hash) fixes every PaymentInfo field, so the caller cannot change anything.
    function authorize(PaymentInfo calldata p, uint256 amount, address tokenCollector, bytes calldata collectorData)
        external
        nonReentrant
    {
        if (
            p.operator != address(this) || tokenCollector != collector || p.token != token || p.receiver != seller
                || amount != price || p.maxAmount != price || p.minFeeBps != 0 || p.maxFeeBps != 0
                || p.feeReceiver != address(0) || p.refundExpiry < p.authorizationExpiry
                || p.authorizationExpiry < block.timestamp + minHold || p.authorizationExpiry > block.timestamp + maxHold
        ) revert BadPayment();

        // Auto-roll: never record into an overdue epoch, so the hold bound holds from the sale time.
        uint256 cur = vault.currentEpoch();
        if (block.timestamp >= uint256(vault.epochView(cur).openedAt) + vault.epochDuration()) vault.closeEpoch();

        escrow.authorize(p, amount, tokenCollector, collectorData);
        bytes32 h = escrow.getHash(p);
        (, uint120 capturable,) = escrow.paymentState(h);
        if (capturable != amount) revert AuthorizeMismatch();

        (uint256 e, uint256 i) = vault.recordSale(p.payer, amount, h);
        // forge-lint: disable-next-line(unsafe-typecast)
        pays[h] = Pay({epochPlus1: uint64(e + 1), state: PayState.Held}); // e < 2^64: one epoch per sale at most
        emit EscrowSale(h, e, i, p.payer);
    }

    // =============================================================================================
    // Settle (anyone)
    // =============================================================================================

    /// @notice Splits one held payment by its epoch's final outcome: capture `amount − refund` to the seller,
    ///         void `refund = floor(amount × liable / decided)` back to the buyer. An unaudited, unclaimed epoch
    ///         past holdback is first frozen as released (r = 0). After `authorizationExpiry` capture is no
    ///         longer possible and the whole hold is voided (same result as the vault's `expire`).
    function settle(PaymentInfo calldata p) public nonReentrant {
        bytes32 h = escrow.getHash(p);
        Pay storage pay = pays[h];
        if (pay.state == PayState.None) revert Unknown();
        if (pay.state != PayState.Held) revert AlreadySettled();
        uint256 e = pay.epochPlus1 - 1;

        bool expired = block.timestamp >= p.authorizationExpiry;
        uint256 liable;
        uint256 decided;
        if (!expired) {
            bool fin;
            (fin, liable, decided) = vault.outcome(e);
            if (!fin) {
                vault.release(e); // reverts unless releasable (closed, word set, unclaimed, unaudited, past holdback)
                (fin, liable, decided) = vault.outcome(e);
            }
        }

        (, uint120 cap,) = escrow.paymentState(h); // price, or 0 once the buyer reclaimed after expiry
        uint256 refund;
        uint256 capture;
        if (expired) {
            refund = cap;
        } else {
            refund = (uint256(cap) * liable) / decided; // floor, as BellwetherVault.distribute
            capture = cap - refund;
        }

        pay.state = PayState.Done;
        if (capture > 0) escrow.capture(p, capture, 0, address(0)); // blacklisted seller: reverts, retry later
        bool voidOk = true;
        if (refund > 0) {
            // A blacklisted payer (or a caller starving this call of gas) must not block the seller's capture.
            try escrow.void(p) {}
            catch {
                voidOk = false;
                pay.state = PayState.VoidPending;
            }
        }
        emit EscrowSettled(h, e, capture, refund, voidOk);
    }

    /// @notice Settles several payments; one bad entry reverts the whole batch (the keeper simulates first).
    function settleBatch(PaymentInfo[] calldata ps) external {
        for (uint256 i; i < ps.length; ++i) {
            settle(ps[i]);
        }
    }

    /// @notice Retries a void that failed inside `settle`. Reverts if it still fails.
    function retryVoid(PaymentInfo calldata p) external nonReentrant {
        bytes32 h = escrow.getHash(p);
        Pay storage pay = pays[h];
        if (pay.state != PayState.VoidPending) revert NotVoidPending();
        pay.state = PayState.Done;
        (, uint120 cap,) = escrow.paymentState(h);
        if (cap > 0) escrow.void(p); // cap == 0: the buyer already reclaimed after expiry
        emit VoidRetried(h, cap);
    }

    // =============================================================================================
    // Views
    // =============================================================================================

    /// @notice What `settle(p)` would move now. `ready` is false while the epoch has no outcome and is not
    ///         releasable, or when the payment is unknown or already settled.
    function preview(PaymentInfo calldata p) external view returns (uint256 capture, uint256 refund, bool ready) {
        bytes32 h = escrow.getHash(p);
        Pay memory pay = pays[h];
        if (pay.state != PayState.Held) return (0, 0, false);
        uint256 e = pay.epochPlus1 - 1;
        (, uint120 cap,) = escrow.paymentState(h);
        if (block.timestamp >= p.authorizationExpiry) return (0, cap, true);
        (bool fin, uint256 liable, uint256 decided) = vault.outcome(e);
        if (!fin) {
            if (!releasable(e)) return (0, 0, false);
            (liable, decided) = (0, 1);
        }
        refund = (uint256(cap) * liable) / decided;
        capture = cap - refund;
        ready = true;
    }

    /// @notice True when `vault.release(e)` would succeed now.
    function releasable(uint256 e) public view returns (bool) {
        BellwetherEscrowVault.Epoch memory ep = vault.epochView(e);
        return ep.status == BellwetherEscrowVault.Status.Closed && ep.wordSet && ep.claimant == address(0)
            && !vault.isAudited(e) && block.timestamp >= ep.holdbackEnd;
    }

    /// @notice The escrow's TokenStore for this operator: where every held payment sits.
    function tokenStore() external view returns (address) {
        return escrow.getTokenStore(address(this));
    }

    function paymentHash(PaymentInfo calldata p) external view returns (bytes32) {
        return escrow.getHash(p);
    }
}
