// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Commerce-payments v1.1 PaymentInfo (Coinbase AuthCaptureEscrow), as deployed by Diogo's kleros-x402 on
///         Arbitrum Sepolia at 0x3e1e17725899ce96AF5C95b9f95a9c74588cf622. Field order and types are part of the
///         EIP-712-style payment hash; do not reorder.
struct PaymentInfo {
    address operator;
    address payer;
    address receiver;
    address token;
    uint120 maxAmount;
    uint48 preApprovalExpiry;
    uint48 authorizationExpiry;
    uint48 refundExpiry;
    uint16 minFeeBps;
    uint16 maxFeeBps;
    address feeReceiver;
    uint256 salt;
}

/// @notice The subset of AuthCaptureEscrow (commerce-payments v1.1) that Bellwether's escrow operator calls.
interface IAuthCaptureEscrow {
    function authorize(PaymentInfo calldata paymentInfo, uint256 amount, address tokenCollector, bytes calldata collectorData)
        external;
    function capture(PaymentInfo calldata paymentInfo, uint256 amount, uint256 feeAmount, address feeReceiver) external;
    function void(PaymentInfo calldata paymentInfo) external;
    function reclaim(PaymentInfo calldata paymentInfo) external;
    function getHash(PaymentInfo calldata paymentInfo) external view returns (bytes32);
    function getTokenStore(address operator) external view returns (address);
    function paymentState(bytes32 paymentInfoHash)
        external
        view
        returns (bool hasCollectedPayment, uint120 capturableAmount, uint120 refundableAmount);
}
