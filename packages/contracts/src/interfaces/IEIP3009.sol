// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title IEIP3009
/// @notice The subset of Circle FiatToken v2.2 (USDC) used by Bellwether: EIP-3009 transferWithAuthorization,
///         bytes-signature variant (supports EOA and ERC-1271 signers), plus authorizationState.
interface IEIP3009 is IERC20 {
    function transferWithAuthorization(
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
