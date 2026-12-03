// SPDX-License-Identifier: MIT
// Minimal subset inlined from @chainlink/contracts 1.5.0, src/v0.8/vrf/dev/interfaces/IVRFCoordinatorV2Plus.sol
// (file licensed MIT by SmartContract ChainLink Limited SEZC). Only requestRandomWords is kept; the
// IVRFSubscriptionV2Plus parent is dropped. See docs/CREDITS.md.
pragma solidity ^0.8.0;

import {VRFV2PlusClient} from "../libraries/VRFV2PlusClient.sol";

interface IVRFCoordinatorV2Plus {
    /// @notice Request a set of random words. See the Chainlink source for the full field documentation.
    /// @return requestId A unique identifier of the request, matched in rawFulfillRandomWords.
    function requestRandomWords(VRFV2PlusClient.RandomWordsRequest calldata req) external returns (uint256 requestId);
}
