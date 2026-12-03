// SPDX-License-Identifier: MIT
pragma solidity >=0.8.0 <0.9.0;

import {IArbitratorV2} from "./IArbitratorV2.sol";

/// @title ILegacyDisputeRequest
/// @notice The 3-argument `DisputeRequest` event used by older Kleros v2 deployments (devnet).
/// @dev Signature from Kleros v2 IArbitrableV2 (earlier revision), MIT, Copyright (c) Kleros. See docs/CREDITS.md.
///      topic0 = keccak256("DisputeRequest(address,uint256,uint256)") = 0xee1017dc...
interface ILegacyDisputeRequest {
    event DisputeRequest(IArbitratorV2 indexed _arbitrator, uint256 indexed _arbitratorDisputeID, uint256 _templateId);
}
