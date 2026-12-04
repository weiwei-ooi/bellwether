// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

import {IBellwetherVaultView} from "../../src/uniswap/IRefundConverterDeps.sol";
import {BellwetherRefundConverter} from "../../src/uniswap/BellwetherRefundConverter.sol";

/// Circle FiatToken v2.2 stand-in with both EIP-3009 entry points (transfer- and receiveWithAuthorization, bytes
/// signature, EOA or ERC-1271 signer), the "USD Coin"/"2" domain, single-use nonces and a blacklist toggle.
contract MockUSDC3009 is ERC20, EIP712 {
    bytes32 public constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    bytes32 public constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    mapping(address => mapping(bytes32 => bool)) public authorizationState;
    mapping(address => bool) public isBlacklisted;

    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);

    constructor() ERC20("USD Coin", "USDC") EIP712("USD Coin", "2") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlacklisted(address a, bool f) external {
        isBlacklisted[a] = f;
    }

    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) external {
        _auth(TRANSFER_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce, signature);
        _transfer(from, to, value);
    }

    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) external {
        require(to == msg.sender, "FiatTokenV2: caller must be the payee");
        _auth(RECEIVE_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce, signature);
        _transfer(from, to, value);
    }

    function _auth(
        bytes32 typehash,
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) internal {
        require(block.timestamp > validAfter, "FiatTokenV2: authorization is not yet valid");
        require(block.timestamp < validBefore, "FiatTokenV2: authorization is expired");
        require(!authorizationState[from][nonce], "FiatTokenV2: authorization is used or canceled");
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(typehash, from, to, value, validAfter, validBefore, nonce)));
        require(SignatureChecker.isValidSignatureNow(from, digest, signature), "FiatTokenV2: invalid signature");
        authorizationState[from][nonce] = true;
        emit AuthorizationUsed(from, nonce);
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!isBlacklisted[from] && !isBlacklisted[to], "Blacklistable: account is blacklisted");
        super._update(from, to, value);
    }
}

/// WETH9 semantics (deposit / withdraw with a full-gas ETH send).
contract MockWETH9 is ERC20 {
    constructor() ERC20("Wrapped Ether", "WETH") {}

    function deposit() public payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 wad) external {
        _burn(msg.sender, wad);
        (bool ok,) = msg.sender.call{value: wad}("");
        require(ok, "WETH: send failed");
    }

    receive() external payable {
        deposit();
    }
}

/// A PoolManager with v4's flash accounting for one locker: unlock -> callback; swap returns a BalanceDelta chosen by
/// `mode`; sync/settle/take move real tokens; unlock reverts unless every delta is back to zero.
contract MockPoolManager {
    enum Mode {
        Full,
        Partial,
        LowOut,
        ZeroOut,
        Revert,
        BurnGas // the swap runs out of gas (a long tick scan): the revert carries no data
    }

    Mode public mode;
    uint256 public outPerUsdc; // WETH wei out per 1 USDC unit in (e.g. 617_000_000 at ~1,620 USDC/ETH)
    address public locker;
    mapping(address => int256) public delta; // currency => delta of the locker (negative: owed to the PM)
    address public synced;
    uint256 public syncedReserve;
    uint256 public swaps;
    PoolKey public lastKey;
    uint160 public lastLimit;
    // slot0 the converter reads through StateLibrary (extsload): by default a price above every limit it can derive
    uint160 public sqrtPrice = TickMath.MAX_SQRT_PRICE - 1;
    int24 public tick = TickMath.MAX_TICK - 1;

    error ManagerLocked();
    error AlreadyUnlocked();
    error CurrencyNotSettled();
    error PoolBroken();
    error PriceLimitAlreadyExceeded(uint160 current, uint160 limit);

    function setSlot0(uint160 sp, int24 t) external {
        sqrtPrice = sp;
        tick = t;
    }

    /// Every slot reads as slot0 (sqrtPriceX96 | tick << 160 | lpFee 100 << 208): enough for StateLibrary.getSlot0.
    function extsload(bytes32) external view returns (bytes32) {
        return bytes32(uint256(sqrtPrice) | (uint256(uint24(tick)) << 160) | (uint256(100) << 208));
    }

    /// TransientStateLibrary.isUnlocked reads Lock.IS_UNLOCKED_SLOT through exttload: unlocked while a locker is set.
    function exttload(bytes32) external view returns (bytes32) {
        return locker == address(0) ? bytes32(0) : bytes32(uint256(1));
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function setRate(uint256 r) external {
        outPerUsdc = r;
    }

    function unlock(bytes calldata data) external returns (bytes memory result) {
        if (locker != address(0)) revert AlreadyUnlocked();
        locker = msg.sender;
        result = IUnlockCallback(msg.sender).unlockCallback(data);
        // the real PoolManager reverts CurrencyNotSettled when any delta is non-zero
        // (only the two currencies the mock ever touches can be non-zero)
        if (delta[Currency.unwrap(lastKey.currency0)] != 0 || delta[Currency.unwrap(lastKey.currency1)] != 0) {
            revert CurrencyNotSettled();
        }
        locker = address(0);
    }

    function swap(PoolKey memory key, SwapParams memory p, bytes calldata) external returns (BalanceDelta d) {
        if (locker == address(0)) revert ManagerLocked();
        require(p.zeroForOne && p.amountSpecified < 0, "mock: exact-in zeroForOne only");
        lastKey = key;
        lastLimit = p.sqrtPriceLimitX96;
        if (p.sqrtPriceLimitX96 >= sqrtPrice) revert PriceLimitAlreadyExceeded(sqrtPrice, p.sqrtPriceLimitX96);
        ++swaps;
        uint256 amountIn = uint256(-p.amountSpecified);
        if (mode == Mode.Revert) revert PoolBroken();
        if (mode == Mode.BurnGas) {
            assembly ("memory-safe") {
                invalid()
            }
        }
        uint256 used = mode == Mode.Partial ? amountIn / 2 : amountIn;
        uint256 out = mode == Mode.LowOut ? 1 : mode == Mode.ZeroOut ? 0 : used * outPerUsdc;
        // casts are bounded by the test inputs
        d = toBalanceDelta(-int128(int256(used)), int128(int256(out)));
        delta[Currency.unwrap(key.currency0)] -= int256(used);
        delta[Currency.unwrap(key.currency1)] += int256(out);
    }

    function sync(Currency c) external {
        synced = Currency.unwrap(c);
        syncedReserve = ERC20(synced).balanceOf(address(this));
    }

    function settle() external payable returns (uint256 paid) {
        if (locker == address(0)) revert ManagerLocked();
        paid = ERC20(synced).balanceOf(address(this)) - syncedReserve;
        delta[synced] += int256(paid);
        synced = address(0);
    }

    function take(Currency c, address to, uint256 amount) external {
        if (locker == address(0)) revert ManagerLocked();
        delta[Currency.unwrap(c)] -= int256(amount);
        require(ERC20(Currency.unwrap(c)).transfer(to, amount), "take");
    }
}

/// A vault exposing BellwetherVault's read surface, with knobs for every refundOf branch.
contract MockVaultView {
    mapping(address => mapping(bytes32 => uint128)) internal ip1;
    IBellwetherVaultView.SaleEntry[] internal sales;
    uint32 public liable;
    uint32 public decided;
    uint32 public cursor;
    uint128 public epochId = 7;
    bool public lie; // salesPage returns another buyer's entry

    function add(address b, bytes32 n, uint96 a) external returns (uint256 index) {
        sales.push(IBellwetherVaultView.SaleEntry(b, a, n));
        ip1[b][n] = uint128(sales.length);
        return sales.length - 1;
    }

    function set(uint32 l, uint32 d, uint32 c) external {
        liable = l;
        decided = d;
        cursor = c;
    }

    function setLie(bool f) external {
        lie = f;
    }

    function saleOf(address b, bytes32 n) external view returns (uint128, uint128) {
        return (ip1[b][n] == 0 ? 0 : epochId, ip1[b][n]);
    }

    function epochView(uint256) external view returns (IBellwetherVaultView.Epoch memory ep) {
        ep.liable = liable;
        ep.decided = decided;
        ep.distributeCursor = cursor;
        ep.status = cursor == sales.length ? IBellwetherVaultView.Status.Settled : IBellwetherVaultView.Status.Ruled;
    }

    function salesPage(uint256, uint256 from, uint256) external view returns (IBellwetherVaultView.SaleEntry[] memory p) {
        p = new IBellwetherVaultView.SaleEntry[](1);
        p[0] = sales[from];
        if (lie) p[0].buyer = address(0xdead);
    }
}

/// An ERC-1271 buyer that accepts any signature as its own and rejects ETH.
contract RejectingBuyer {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0x1626ba7e;
    }

    receive() external payable {
        revert("no ETH");
    }
}

/// An ERC-1271 buyer whose receive burns all the gas it is given.
contract GasBurningBuyer {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0x1626ba7e;
    }

    receive() external payable {
        while (true) {}
    }
}

/// An ERC-1271 buyer that re-enters the converter when it is paid ETH.
contract ReentrantBuyer {
    BellwetherRefundConverter public conv;
    BellwetherRefundConverter.Order internal next;
    bytes internal nextSig;
    uint8 public how; // 1: convert (reverts -> receive reverts -> paid WETH), 2: convertBatch (caught), 3: swapExactIn, 4: unlockCallback
    bytes public seen;

    function arm(BellwetherRefundConverter c, BellwetherRefundConverter.Order calldata o, bytes calldata s, uint8 h) external {
        conv = c;
        next = o;
        nextSig = s;
        how = h;
    }

    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0x1626ba7e;
    }

    receive() external payable {
        if (how == 1) {
            conv.convert(next, nextSig); // reverts: nonReentrant
        } else if (how == 2) {
            BellwetherRefundConverter.Order[] memory os = new BellwetherRefundConverter.Order[](1);
            bytes[] memory ss = new bytes[](1);
            os[0] = next;
            ss[0] = nextSig;
            conv.convertBatch(os, ss); // the inner convert is skipped (nonReentrant / LowGas), the batch returns
        } else if (how == 3) {
            try conv.swapExactIn(1, 0) {} catch (bytes memory r) { seen = r; }
        } else if (how == 4) {
            try conv.unlockCallback(abi.encode(uint256(1), uint256(0))) {} catch (bytes memory r) { seen = r; }
        }
    }
}

/// Calls convert() from inside its own PoolManager unlock (review finding U-3): before the fix the converter's own unlock
/// failed AlreadyUnlocked and convert fell back, burning the buyer's authorization whatever the gas.
contract UnlockGriefer is IUnlockCallback {
    IPoolManager immutable pm;
    BellwetherRefundConverter conv;
    BellwetherRefundConverter.Order o;
    bytes sig;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    function grief(BellwetherRefundConverter c, BellwetherRefundConverter.Order calldata o_, bytes calldata s) external {
        conv = c;
        o = o_;
        sig = s;
        pm.unlock("");
    }

    function unlockCallback(bytes calldata) external returns (bytes memory) {
        conv.convert{gas: 2_000_000}(o, sig);
        return "";
    }
}
