// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {MockUSDC} from "../../src/mocks/MockUSDC.sol";
import {BellwetherVault} from "../../src/BellwetherVault.sol";

/// @dev USDC whose transfer() can return nothing (mode 1, funds move) or a 1-byte blob (mode 2, nothing
///      moves). Exercises every branch of BellwetherVault._tryTransfer.
contract OddReturnUSDC is MockUSDC {
    uint8 public mode;

    function setMode(uint8 m) external {
        mode = m;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (mode == 1) {
            super.transfer(to, value);
            assembly {
                return(0, 0)
            }
        }
        if (mode == 2) {
            assembly {
                mstore(0, 0x0100000000000000000000000000000000000000000000000000000000000000)
                return(0, 1)
            }
        }
        return super.transfer(to, value);
    }
}

interface ITokenHook {
    function onTokenTransfer(address from, uint256 value) external;
}

/// @dev ERC-777-style USDC: after a transfer() it calls the recipient back if the recipient opted in.
///      Lets a malicious buyer (or seller) re-enter the vault in the middle of a payout.
contract HookUSDC is MockUSDC {
    mapping(address => bool) public hooked;

    function setHooked(address a, bool f) external {
        hooked[a] = f;
    }

    function transfer(address to, uint256 value) public override returns (bool ok) {
        ok = super.transfer(to, value);
        if (hooked[to]) ITokenHook(to).onTokenTransfer(msg.sender, value);
    }
}

/// @dev Contract-wallet buyer (ERC-1271, accepts any signature: test only) that re-enters the vault when
///      it receives USDC, or refuses USDC outright.
contract MaliciousBuyer is ITokenHook {
    BellwetherVault public vault;
    uint256 public epoch;
    bool public revertOnReceive;
    bool public armed;
    uint256 public attempts;
    uint256 public successes;

    function setVault(BellwetherVault v, uint256 e) external {
        vault = v;
        epoch = e;
    }

    function setRevertOnReceive(bool f) external {
        revertOnReceive = f;
    }

    function arm() external {
        armed = true;
    }

    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0x1626ba7e;
    }

    function claim() external {
        vault.claimOwed();
    }

    function onTokenTransfer(address, uint256) external {
        if (revertOnReceive) revert("refuse");
        if (!armed) return;
        armed = false;
        attempts += 3;
        try vault.distribute(epoch, 100) {
            successes++;
        } catch {}
        try vault.claimOwed() {
            successes++;
        } catch {}
        try vault.release(epoch) {
            successes++;
        } catch {}
    }
}

/// @dev USDC that, whenever the vault pays out, tries to re-enter every money-out entry point of the
///      vault (invariant 9) and counts any re-entrant call that succeeded.
contract ProbeUSDC is MockUSDC {
    BellwetherVault public vault;
    uint256 public probes;
    uint256 public reentrySuccess;

    function setVault(BellwetherVault v) external {
        vault = v;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (address(vault) != address(0) && msg.sender == address(vault)) {
            probes++;
            uint256 last = vault.currentEpoch();
            uint256 from = last > 4 ? last - 4 : 0;
            for (uint256 e = from; e <= last; ++e) {
                try vault.distribute(e, 100) {
                    reentrySuccess++;
                } catch {}
                try vault.release(e) {
                    reentrySuccess++;
                } catch {}
            }
            try vault.claimOwed() {
                reentrySuccess++;
            } catch {}
        }
        return super.transfer(to, value);
    }
}
