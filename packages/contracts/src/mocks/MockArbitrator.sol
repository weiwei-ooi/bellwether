// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IArbitratorV2} from "../interfaces/IArbitratorV2.sol";
import {IArbitrableV2} from "../interfaces/IArbitrableV2.sol";

/// @title MockArbitrator
/// @notice IArbitratorV2 stand-in for tests and the "fast-forward" demo vault. Disputes are created like
///         KlerosCore (native fee >= arbitrationCost); the owner hands down rulings with giveRuling.
contract MockArbitrator is IArbitratorV2, Ownable {
    struct Dispute {
        IArbitrableV2 arbitrable;
        uint256 choices;
        uint256 ruling;
        bool ruled;
    }

    uint256 public cost;
    Dispute[] public disputes;

    error InsufficientFee();
    error UnknownDispute();
    error AlreadyRuled();
    error InvalidRuling();
    error ERC20FeesUnsupported();

    event CostSet(uint256 cost);

    constructor(uint256 _cost) Ownable(msg.sender) {
        cost = _cost;
    }

    function setCost(uint256 _cost) external onlyOwner {
        cost = _cost;
        emit CostSet(_cost);
    }

    function disputeCount() external view returns (uint256) {
        return disputes.length;
    }

    function createDispute(uint256 _numberOfChoices, bytes calldata) external payable returns (uint256 disputeID) {
        if (msg.value < cost) revert InsufficientFee();
        disputeID = disputes.length;
        disputes.push(Dispute(IArbitrableV2(msg.sender), _numberOfChoices, 0, false));
        emit DisputeCreation(disputeID, IArbitrableV2(msg.sender));
    }

    function createDispute(uint256, bytes calldata, IERC20, uint256) external pure returns (uint256) {
        revert ERC20FeesUnsupported();
    }

    /// @notice Owner hands down a final ruling and relays it to the arbitrable (like KlerosCore.execute).
    function giveRuling(uint256 _disputeID, uint256 _ruling) external onlyOwner {
        if (_disputeID >= disputes.length) revert UnknownDispute();
        Dispute storage d = disputes[_disputeID];
        if (d.ruled) revert AlreadyRuled();
        if (_ruling > d.choices) revert InvalidRuling();
        d.ruled = true;
        d.ruling = _ruling;
        emit Ruling(d.arbitrable, _disputeID, _ruling);
        d.arbitrable.rule(_disputeID, _ruling);
        emit RulingExecuted(d.arbitrable, _disputeID, _ruling);
    }

    function arbitrationCost(bytes calldata) external view returns (uint256) {
        return cost;
    }

    function arbitrationCost(bytes calldata, IERC20) external pure returns (uint256) {
        revert ERC20FeesUnsupported();
    }

    function currentRuling(uint256 _disputeID) external view returns (uint256 ruling, bool tied, bool overridden) {
        if (_disputeID >= disputes.length) revert UnknownDispute();
        return (disputes[_disputeID].ruling, false, false);
    }

    /// @notice Lets the operator sweep ETH paid as arbitration fees (demo only).
    function sweep(address payable to) external onlyOwner {
        (bool ok,) = to.call{value: address(this).balance}("");
        require(ok, "sweep failed");
    }
}
