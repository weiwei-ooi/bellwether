// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Hashes} from "@openzeppelin/contracts/utils/cryptography/Hashes.sol";

/// @notice Solidity port (test-only) of @openzeppelin/merkle-tree StandardMerkleTree for leaf types
///         ["address","bytes32","bytes32"]: leaves are double-hashed, sorted ascending, laid out in a
///         complete binary tree array (tree[len-1-i] = leaf i), internal nodes = commutative keccak.
///         Root and proofs match the JS library (checked against a fixture in BellwetherVault.t.sol).
library StandardMerkleTree {
    function leafHash(address from, bytes32 nonce, bytes32 responseHash) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(from, nonce, responseHash))));
    }

    function _sorted(bytes32[] memory leaves) private pure returns (bytes32[] memory s) {
        s = new bytes32[](leaves.length);
        for (uint256 i; i < leaves.length; ++i) {
            s[i] = leaves[i];
        }
        for (uint256 i = 1; i < s.length; ++i) {
            bytes32 x = s[i];
            uint256 j = i;
            while (j > 0 && s[j - 1] > x) {
                s[j] = s[j - 1];
                --j;
            }
            s[j] = x;
        }
    }

    function _tree(bytes32[] memory leaves) private pure returns (bytes32[] memory tree) {
        bytes32[] memory s = _sorted(leaves);
        uint256 n = s.length;
        require(n > 0, "empty");
        tree = new bytes32[](2 * n - 1);
        for (uint256 i; i < n; ++i) {
            tree[tree.length - 1 - i] = s[i];
        }
        for (uint256 i = tree.length - n; i > 0; --i) {
            uint256 idx = i - 1;
            tree[idx] = Hashes.commutativeKeccak256(tree[2 * idx + 1], tree[2 * idx + 2]);
        }
    }

    function root(bytes32[] memory leaves) internal pure returns (bytes32) {
        return _tree(leaves)[0];
    }

    function proof(bytes32[] memory leaves, bytes32 leaf) internal pure returns (bytes32[] memory p) {
        bytes32[] memory tree = _tree(leaves);
        uint256 j = type(uint256).max;
        for (uint256 i = leaves.length - 1; i < tree.length; ++i) {
            if (tree[i] == leaf) {
                j = i;
                break;
            }
        }
        require(j != type(uint256).max, "leaf not in tree");
        bytes32[] memory tmp = new bytes32[](64);
        uint256 len;
        while (j > 0) {
            uint256 sib = j % 2 == 1 ? j + 1 : j - 1;
            tmp[len++] = tree[sib];
            j = (j - 1) / 2;
        }
        p = new bytes32[](len);
        for (uint256 i; i < len; ++i) {
            p[i] = tmp[i];
        }
    }
}
