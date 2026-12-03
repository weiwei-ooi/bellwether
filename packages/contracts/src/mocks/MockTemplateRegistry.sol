// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IDisputeTemplateRegistry} from "../interfaces/IDisputeTemplateRegistry.sol";

/// @title MockTemplateRegistry
/// @notice Permissionless template registry like Kleros v2's DisputeTemplateRegistry (ids start at 0).
contract MockTemplateRegistry is IDisputeTemplateRegistry {
    uint256 public templates;

    function setDisputeTemplate(
        string memory _templateTag,
        string memory _templateData,
        string memory _templateDataMappings
    ) external returns (uint256 templateId) {
        templateId = templates++;
        emit DisputeTemplate(templateId, _templateTag, _templateData, _templateDataMappings);
    }
}
