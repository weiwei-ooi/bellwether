// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title FfwdEvidenceModule (FAST-FORWARD demo, not Kleros)
/// @notice Same submitEvidence / Evidence ABI as the Kleros v2 EvidenceModule, but its own id space: the
///         fast-forward vault's MockArbitrator dispute ids (0, 1, 2, ...) collide with external dispute ids
///         that other arbitrables already use on the shared Kleros testnet EvidenceModule, so its case files
///         go here instead of showing up in unrelated real Kleros cases.
contract FfwdEvidenceModule {
    event Evidence(uint256 indexed _externalDisputeID, address indexed _party, string _evidence);

    function submitEvidence(uint256 _externalDisputeID, string calldata _evidence) external {
        emit Evidence(_externalDisputeID, msg.sender, _evidence);
    }
}
