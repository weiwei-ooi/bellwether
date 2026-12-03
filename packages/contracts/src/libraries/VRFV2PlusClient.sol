// SPDX-License-Identifier: MIT
// Inlined from @chainlink/contracts 1.5.0, src/v0.8/vrf/dev/libraries/VRFV2PlusClient.sol
// (file licensed MIT by SmartContract ChainLink Limited SEZC). See docs/CREDITS.md.
pragma solidity ^0.8.4;

// End consumer library.
library VRFV2PlusClient {
    // extraArgs will evolve to support new features
    bytes4 public constant EXTRA_ARGS_V1_TAG = bytes4(keccak256("VRF ExtraArgsV1"));

    struct ExtraArgsV1 {
        bool nativePayment;
    }

    struct RandomWordsRequest {
        bytes32 keyHash;
        uint256 subId;
        uint16 requestConfirmations;
        uint32 callbackGasLimit;
        uint32 numWords;
        bytes extraArgs;
    }

    function _argsToBytes(ExtraArgsV1 memory extraArgs) internal pure returns (bytes memory bts) {
        return abi.encodeWithSelector(EXTRA_ARGS_V1_TAG, extraArgs);
    }
}
