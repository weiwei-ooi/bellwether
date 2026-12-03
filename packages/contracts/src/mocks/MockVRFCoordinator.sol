// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IVRFCoordinatorV2Plus} from "../interfaces/IVRFCoordinatorV2Plus.sol";
import {VRFV2PlusClient} from "../libraries/VRFV2PlusClient.sol";

interface IVRFConsumer {
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external;
}

/// @title MockVRFCoordinator
/// @notice Records requests; `fulfill` calls the consumer back with the request's callbackGasLimit, like
///         the real coordinator (a reverting or out-of-gas callback does not revert fulfill).
contract MockVRFCoordinator is IVRFCoordinatorV2Plus {
    struct Request {
        address consumer;
        bytes32 keyHash;
        uint256 subId;
        uint16 requestConfirmations;
        uint32 callbackGasLimit;
        uint32 numWords;
        bytes extraArgs;
    }

    uint256 public nextRequestId = 1;
    mapping(uint256 => Request) public requests;

    event RandomWordsRequested(uint256 indexed requestId, address indexed consumer);
    event RandomWordsFulfilled(uint256 indexed requestId, bool success);

    function requestRandomWords(VRFV2PlusClient.RandomWordsRequest calldata req) external returns (uint256 requestId) {
        requestId = nextRequestId++;
        requests[requestId] = Request(
            msg.sender,
            req.keyHash,
            req.subId,
            req.requestConfirmations,
            req.callbackGasLimit,
            req.numWords,
            req.extraArgs
        );
        emit RandomWordsRequested(requestId, msg.sender);
    }

    function fulfill(uint256 requestId, uint256 word) external returns (bool success) {
        uint256[] memory words = new uint256[](1);
        words[0] = word;
        return fulfillWords(requestId, words);
    }

    function fulfillWords(uint256 requestId, uint256[] memory words) public returns (bool success) {
        Request memory r = requests[requestId];
        require(r.consumer != address(0), "unknown request");
        (success,) = r.consumer.call{gas: r.callbackGasLimit}(
            abi.encodeCall(IVRFConsumer.rawFulfillRandomWords, (requestId, words))
        );
        emit RandomWordsFulfilled(requestId, success);
    }

    /// @notice Test helper: deliver any words for any request id to any consumer, without gas cap.
    function fulfillRaw(address consumer, uint256 requestId, uint256[] calldata words) external {
        IVRFConsumer(consumer).rawFulfillRandomWords(requestId, words);
    }
}
