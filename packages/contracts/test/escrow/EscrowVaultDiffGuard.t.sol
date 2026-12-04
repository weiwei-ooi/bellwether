// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";

/// @notice Diff guard (docs/spec/escrow-rail.md §4.1, §9.2). BellwetherEscrowVault (v0.2E) is a copy of the v0
///         BellwetherVault with the money code removed. This test applies the committed unified diff
///         `test/escrow/vault-v02e.diff` to `src/BellwetherVault.sol` and requires the result to equal
///         `src/escrow/BellwetherEscrowVault.sol` line for line. Any edit to either file outside the reviewed
///         hunks (e.g. a court fix landing in v0 but not in the copy, or a stray change in the copy) fails here.
///         FFI-free: vm.readFile + vm.split only. To accept a reviewed change, regenerate the diff with
///         `diff -u --label src/BellwetherVault.sol --label src/escrow/BellwetherEscrowVault.sol \
///            src/BellwetherVault.sol src/escrow/BellwetherEscrowVault.sol > test/escrow/vault-v02e.diff`.
contract EscrowVaultDiffGuardTest is Test {
    string internal constant V0 = "src/BellwetherVault.sol";
    string internal constant V02E = "src/escrow/BellwetherEscrowVault.sol";
    string internal constant DIFF = "test/escrow/vault-v02e.diff";

    function _tail(string memory s) internal pure returns (string memory t) {
        bytes memory b = bytes(s);
        bytes memory r = new bytes(b.length - 1);
        for (uint256 i = 1; i < b.length; ++i) {
            r[i - 1] = b[i];
        }
        t = string(r);
    }

    function _first(string memory s) internal pure returns (bytes1) {
        return bytes(s).length == 0 ? bytes1(0) : bytes(s)[0];
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    /// @dev "@@ -a,b +c,d @@" -> (a, b); a missing ",b" means b = 1.
    function _oldRange(string memory header) internal pure returns (uint256 a, uint256 b) {
        string[] memory parts = vm.split(header, " ");
        string[] memory ab = vm.split(_tail(parts[1]), ",");
        a = vm.parseUint(ab[0]);
        b = ab.length > 1 ? vm.parseUint(ab[1]) : 1;
    }

    function _apply() internal view returns (string[] memory out, uint256 n, uint256 added, uint256 removed) {
        string[] memory orig = vm.split(vm.readFile(V0), "\n");
        string[] memory diff = vm.split(vm.readFile(DIFF), "\n");
        out = new string[](orig.length + diff.length);
        assertTrue(vm.indexOf(diff[0], string.concat("--- ", V0)) == 0, "diff header (old)");
        assertTrue(vm.indexOf(diff[1], string.concat("+++ ", V02E)) == 0, "diff header (new)");
        uint256 oi; // next original line, 0-based
        uint256 k = 2;
        while (k < diff.length) {
            string memory h = diff[k];
            if (bytes(h).length == 0) {
                ++k;
                continue; // trailing newline of the diff file
            }
            assertEq(uint8(_first(h)), uint8(bytes1("@")), "hunk header expected");
            (uint256 a, uint256 b) = _oldRange(h);
            uint256 copyTo = b == 0 ? a : a - 1; // a pure insertion goes after line a
            assertGe(copyTo, oi, "hunks in order");
            while (oi < copyTo) {
                out[n++] = orig[oi++];
            }
            ++k;
            while (k < diff.length && _first(diff[k]) != bytes1("@")) {
                string memory l = diff[k];
                bytes1 c = _first(l);
                if (c == bytes1(" ")) {
                    assertTrue(_eq(_tail(l), orig[oi]), string.concat("context mismatch at v0 line ", vm.toString(oi + 1)));
                    out[n++] = orig[oi++];
                } else if (c == bytes1("-")) {
                    assertTrue(_eq(_tail(l), orig[oi]), string.concat("removed line mismatch at v0 line ", vm.toString(oi + 1)));
                    ++oi;
                    ++removed;
                } else if (c == bytes1("+")) {
                    out[n++] = _tail(l);
                    ++added;
                } else if (c == bytes1("\\")) {
                    // "\ No newline at end of file"
                } else {
                    assertEq(bytes(l).length, 0, "unexpected diff line");
                }
                ++k;
            }
        }
        while (oi < orig.length) {
            out[n++] = orig[oi++];
        }
    }

    function test_escrowVaultIsV0PlusTheCommittedDiffOnly() public {
        (string[] memory out, uint256 n, uint256 added, uint256 removed) = _apply();
        string[] memory want = vm.split(vm.readFile(V02E), "\n");
        assertEq(n, want.length, "line count");
        for (uint256 i; i < n; ++i) {
            assertTrue(_eq(out[i], want[i]), string.concat("v0.2E line ", vm.toString(i + 1), " is not covered by the diff"));
        }
        emit log_named_uint("lines added", added);
        emit log_named_uint("lines removed", removed);
    }

    /// @dev The reviewed hunks add exactly three functions (recordSale, release, outcome) and remove exactly the
    ///      v0 money functions. A new function slipping into the diff needs a deliberate update here.
    function test_diffAddsAndRemovesOnlyTheSpecifiedFunctions() public view {
        string[] memory diff = vm.split(vm.readFile(DIFF), "\n");
        string[3] memory addOk = ["function recordSale(", "function release(", "function outcome("];
        string[6] memory rmOk = [
            "function settleX402(",
            "function distribute(",
            "function claimOwed(",
            "function release(",
            "function _tryTransfer(",
            "function surplus("
        ];
        uint256 adds;
        uint256 rms;
        for (uint256 k = 2; k < diff.length; ++k) {
            string memory l = diff[k];
            bytes1 c = _first(l);
            if ((c != bytes1("+") && c != bytes1("-")) || vm.indexOf(l, "function ") == type(uint256).max) continue;
            bool ok;
            if (c == bytes1("+")) {
                for (uint256 i; i < addOk.length; ++i) {
                    if (vm.indexOf(l, addOk[i]) != type(uint256).max) ok = true;
                }
                ++adds;
            } else {
                for (uint256 i; i < rmOk.length; ++i) {
                    if (vm.indexOf(l, rmOk[i]) != type(uint256).max) ok = true;
                }
                ++rms;
            }
            assertTrue(ok, string.concat("unreviewed function change: ", l));
        }
        assertEq(adds, 3);
        assertEq(rms, 6);
    }
}
