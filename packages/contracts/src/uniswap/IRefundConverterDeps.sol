// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title IBellwetherVaultView
/// @notice The read surface of the deployed BellwetherVault that the refund converter uses. The `Status`, `Epoch` and
///         `SaleEntry` layouts are copied verbatim from `BellwetherVault.sol` (a wrong layout would decode garbage;
///         `test/uniswap/RefundConverter.fork.t.sol` reads live vault A through this interface).
interface IBellwetherVaultView {
    enum Status {
        None,
        Open,
        Closed,
        InCourt,
        Ruled,
        Settled
    }

    struct Epoch {
        uint64 openedAt;
        uint64 closedAt;
        uint64 holdbackEnd;
        uint64 sampledAt;
        Status status;
        bytes32 responseRoot;
        uint256 revenue;
        uint256 vrfRequestId;
        uint256 word;
        bool audited;
        address claimant;
        uint32 liable;
        uint32 decided;
        uint32 distributeCursor;
        uint256 paidOut;
        uint64 requestedAt;
        bool wordSet;
        bool released;
    }

    struct SaleEntry {
        address buyer;
        uint96 amount;
        bytes32 nonce;
    }

    function saleOf(address buyer, bytes32 nonce) external view returns (uint128 epoch, uint128 indexPlus1);
    function epochView(uint256 epochId) external view returns (Epoch memory);
    function salesPage(uint256 epochId, uint256 from, uint256 count) external view returns (SaleEntry[] memory);
}

/// @title IUSDC3009
/// @notice Circle FiatToken v2.2: EIP-3009 `receiveWithAuthorization`, bytes-signature variant (selector 0x88b7ab63;
///         EOA and ERC-1271 signers). It requires `msg.sender == to`, so only the payee can consume the signature.
interface IUSDC3009 is IERC20 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) external;

    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
}

/// @title IWETH9
interface IWETH9 is IERC20 {
    function deposit() external payable;
    function withdraw(uint256 wad) external;
}
