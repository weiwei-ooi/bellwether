// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @notice The ENSv2 PermissionedResolver setters the writer uses. Names are DNS-encoded bytes, not namehashes
///         (selectors checked against the live Sepolia impl 0x115eb53F…2b2C: setText 0xc7279f88,
///         setAddress 0xb4436dde).
interface IPermissionedResolverSetters {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
}

/// @title BellwetherENSWriter
/// @notice Mirrors a seller's court-measured record from its Arbitrum vault(s) into the seller's ENS name
///         (docs/spec/ens-layer.md §2-§3). It holds key-scoped ROLE_SET_TEXT on the `eth.bellwether.*` keys and
///         ROLE_SET_ADDRESS for coin type 2147905262 on each seller's PermissionedResolver; nothing else.
///         Only the keeper may write records; the owner rotates the keeper, pins the payee and can reset the
///         counters. Counters (including the liable/decided counts) never decrease, so a compromised keeper
///         cannot quietly scrub history, and every write names the Arbitrum tx it mirrors.
///         The harm rate is computed here from the liable/decided counts (docs/security/ens-review.md F2), so a
///         lower rate always means a visibly higher, irreversible `decided`. The payee (address record and
///         `eth.bellwether.vault`) is set only by the owner through `setVault` (F3); the keeper cannot move it.
///         Text records are formatted here from the checked integers, so the text and the enforced numbers
///         cannot disagree. Rates round conservatively for buyers: harm rate and upper bound up, lower bound
///         down, to the hundredth (F8).
contract BellwetherENSWriter is Ownable2Step {
    using Strings for uint256;

    /// @notice ENSIP-11 coin type of Arbitrum Sepolia: 0x80000000 | 421614 = 2147905262 (0x80066eee; viem
    ///         toCoinType(421614)). The ENSIP-31 payee record. (2148905262 in older notes is a typo.)
    uint256 public constant COIN_TYPE = 0x80000000 | 421614;
    uint256 public constant VAULT_CHAIN_ID = 421614;
    uint256 internal constant BPS = 10_000;

    string public constant KEY_HARM_RATE = "eth.bellwether.harm-rate";
    string public constant KEY_CI95 = "eth.bellwether.harm-rate.ci95";
    string public constant KEY_CASES = "eth.bellwether.cases";
    string public constant KEY_EPOCHS = "eth.bellwether.epochs";
    string public constant KEY_REFUNDED = "eth.bellwether.refunded-usdc";
    string public constant KEY_SALES = "eth.bellwether.sales";
    string public constant KEY_LAST_CASE = "eth.bellwether.last-case";
    string public constant KEY_VAULT = "eth.bellwether.vault";
    string public constant KEY_SOURCE = "eth.bellwether.source";
    string public constant KEY_UPDATED = "eth.bellwether.updated";
    string public constant KEY_FAILSAFE = "eth.bellwether.failsafe-epochs";
    uint256 internal constant N_KEYS = 11;
    uint256 internal constant VAULT_KEY_INDEX = 7;

    /// @param epochsRuled epochs that went to court (or a fail-safe) and were ruled (monotonic)
    /// @param casesRuled cases ruled 1 or 2 in court-ruled epochs, Σ epoch.decided over them (monotonic)
    /// @param salesCovered sales covered by ruled epochs (monotonic)
    /// @param refundedMicroUSDC USDC refunded to buyers, 6 dp (monotonic)
    /// @param liable lifetime Σ epoch.liable over ruled epochs (monotonic)
    /// @param decided lifetime Σ epoch.decided over ruled epochs (monotonic); decided == casesRuled + failsafeEpochs
    /// @param failsafeEpochs epochs ruled by a fail-safe (Expired, Equivocation, all refused: liable = decided = 1)
    /// @param ciLowBps,ciHighBps Wilson 95% interval in basis points; must contain the computed harm rate
    /// @param vault must equal the payee pinned by the owner with setVault (the keeper cannot change it)
    /// @param lastCaseId latest Kleros dispute id (0 = none yet)
    /// @param sourceTx the Arbitrum tx this write mirrors (non-zero)
    /// @param updated ISO-8601 time of the source state, from the keeper
    struct Record {
        uint64 epochsRuled;
        uint64 casesRuled;
        uint64 salesCovered;
        uint64 refundedMicroUSDC;
        uint64 liable;
        uint64 decided;
        uint64 failsafeEpochs;
        uint16 ciLowBps;
        uint16 ciHighBps;
        address vault;
        uint256 lastCaseId;
        bytes32 sourceTx;
        string updated;
    }

    struct Counters {
        uint64 epochsRuled;
        uint64 casesRuled;
        uint64 salesCovered;
        uint64 refundedMicroUSDC;
        uint64 liable;
        uint64 decided;
        uint64 failsafeEpochs;
    }

    address public keeper;
    /// @notice URL pieces for the link records: `<caseUrlPrefix><id><caseUrlSuffix>` and `<txUrlPrefix><0xhash>`.
    string public caseUrlPrefix;
    string public caseUrlSuffix;
    string public txUrlPrefix;

    /// @notice Last written counters per (resolver, DNS-encoded name).
    mapping(bytes32 slot => Counters) internal _counters;
    /// @notice The payee pinned by the owner per (resolver, DNS-encoded name); writeRecord requires r.vault == it.
    mapping(bytes32 slot => address) public vaultOf;

    event KeeperChanged(address indexed previousKeeper, address indexed newKeeper);
    event UrlsChanged(string caseUrlPrefix, string caseUrlSuffix, string txUrlPrefix);
    event VaultSet(address indexed resolver, bytes name, address indexed previousVault, address indexed vault);
    event CountersReset(address indexed resolver, bytes name, Counters previous, Counters next);
    event RecordWritten(
        address indexed resolver,
        bytes name,
        uint256 epochsRuled,
        uint256 casesRuled,
        uint256 liable,
        uint256 decided,
        uint256 rateBps,
        bytes32 sourceTx
    );

    error NotKeeper(address caller);
    error ZeroAddress();
    error EmptyName();
    error NoSource();
    error BadRate(uint256 rateBps, uint256 ciLowBps, uint256 ciHighBps);
    error CounterDecreased(string key, uint256 previous, uint256 next);
    error InconsistentCounts(string what);
    error VaultNotSet();
    error VaultMismatch(address pinned, address given);
    error RenounceDisabled();

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert NotKeeper(msg.sender);
        _;
    }

    constructor(
        address owner_,
        address keeper_,
        string memory caseUrlPrefix_,
        string memory caseUrlSuffix_,
        string memory txUrlPrefix_
    ) Ownable(owner_) {
        if (keeper_ == address(0)) revert ZeroAddress();
        keeper = keeper_;
        emit KeeperChanged(address(0), keeper_);
        _setUrls(caseUrlPrefix_, caseUrlSuffix_, txUrlPrefix_);
    }

    // ------------------------------------------------------------------ admin

    function setKeeper(address keeper_) external onlyOwner {
        if (keeper_ == address(0)) revert ZeroAddress();
        emit KeeperChanged(keeper, keeper_);
        keeper = keeper_;
    }

    function setUrls(string calldata casePrefix, string calldata caseSuffix, string calldata txPrefix)
        external
        onlyOwner
    {
        _setUrls(casePrefix, caseSuffix, txPrefix);
    }

    /// @notice Pins the payee of `dnsName` on `resolver`: the ENSIP-11 address record (coin type 2147905262) and
    ///         `eth.bellwether.vault`. Called once at setup and again only when the seller's vault is redeployed.
    function setVault(address resolver, bytes calldata dnsName, address vault) external onlyOwner {
        if (resolver == address(0) || vault == address(0)) revert ZeroAddress();
        if (dnsName.length < 2) revert EmptyName();
        bytes32 slot = _slot(resolver, dnsName);
        emit VaultSet(resolver, dnsName, vaultOf[slot], vault);
        vaultOf[slot] = vault;
        IPermissionedResolverSetters res = IPermissionedResolverSetters(resolver);
        res.setAddress(dnsName, COIN_TYPE, abi.encodePacked(vault));
        res.setText(dnsName, KEY_VAULT, _vaultText(vault));
    }

    /// @notice Recovery after a bad keeper write (stolen key, keeper bug, sync fed wrong data): rotate the keeper,
    ///         reset the counters to the true values, then have the keeper rewrite the record.
    function resetCounters(address resolver, bytes calldata dnsName, Counters calldata c) external onlyOwner {
        if (resolver == address(0)) revert ZeroAddress();
        if (dnsName.length < 2) revert EmptyName();
        _checkConsistent(c.epochsRuled, c.casesRuled, c.liable, c.decided, c.failsafeEpochs);
        bytes32 slot = _slot(resolver, dnsName);
        emit CountersReset(resolver, dnsName, _counters[slot], c);
        _counters[slot] = c;
    }

    /// @notice Disabled: without an owner a stolen keeper could never be rotated out.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function _setUrls(string memory casePrefix, string memory caseSuffix, string memory txPrefix) internal {
        caseUrlPrefix = casePrefix;
        caseUrlSuffix = caseSuffix;
        txUrlPrefix = txPrefix;
        emit UrlsChanged(casePrefix, caseSuffix, txPrefix);
    }

    // ------------------------------------------------------------------ views

    /// @notice Every text key the writer sets: grant ROLE_SET_TEXT on exactly these (setup.ts reads this).
    function bellwetherKeys() public pure returns (string[] memory keys) {
        keys = new string[](N_KEYS);
        keys[0] = KEY_HARM_RATE;
        keys[1] = KEY_CI95;
        keys[2] = KEY_CASES;
        keys[3] = KEY_EPOCHS;
        keys[4] = KEY_REFUNDED;
        keys[5] = KEY_SALES;
        keys[6] = KEY_LAST_CASE;
        keys[7] = KEY_VAULT;
        keys[8] = KEY_SOURCE;
        keys[9] = KEY_UPDATED;
        keys[10] = KEY_FAILSAFE;
    }

    function counters(address resolver, bytes calldata dnsName) external view returns (Counters memory) {
        return _counters[_slot(resolver, dnsName)];
    }

    /// @notice ceil(10000 × liable / decided); 0 when decided = 0 (rounded up: a buyer's limit is never undercut).
    function harmRateBps(uint256 liable, uint256 decided) public pure returns (uint256) {
        return decided == 0 ? 0 : (liable * BPS + decided - 1) / decided;
    }

    /// @notice The text values a record would produce, in `bellwetherKeys()` order (for the keeper's diff).
    function formatRecord(Record calldata r) public view returns (string[] memory values) {
        values = new string[](N_KEYS);
        values[0] = _bpsCeil(harmRateBps(r.liable, r.decided));
        values[1] = string.concat(_bpsFloor(r.ciLowBps), "-", _bpsCeil(r.ciHighBps));
        values[2] = uint256(r.casesRuled).toString();
        values[3] = uint256(r.epochsRuled).toString();
        values[4] = _microToDecimal(r.refundedMicroUSDC);
        values[5] = uint256(r.salesCovered).toString();
        values[6] = r.lastCaseId == 0 ? "" : string.concat(caseUrlPrefix, r.lastCaseId.toString(), caseUrlSuffix);
        values[7] = _vaultText(r.vault);
        values[8] = string.concat(txUrlPrefix, uint256(r.sourceTx).toHexString(32));
        values[9] = r.updated;
        values[10] = uint256(r.failsafeEpochs).toString();
    }

    // ------------------------------------------------------------------ write

    /// @notice Writes every Bellwether text key of `dnsName` on `resolver` in one tx (all but `eth.bellwether.vault`,
    ///         which with the address record belongs to setVault; r.vault must equal the pinned payee).
    /// @dev The resolver only lets this contract touch the keys it was granted, so pointing it at another
    ///      resolver or name achieves nothing beyond what the grants allow; a name or resolver the owner never
    ///      pinned a vault for (including another DNS spelling of the same name) is refused outright.
    function writeRecord(address resolver, bytes calldata dnsName, Record calldata r) external onlyKeeper {
        if (resolver == address(0) || r.vault == address(0)) revert ZeroAddress();
        if (dnsName.length < 2) revert EmptyName();
        if (r.sourceTx == bytes32(0)) revert NoSource();
        bytes32 slot = _slot(resolver, dnsName);
        address pinned = vaultOf[slot];
        if (pinned == address(0)) revert VaultNotSet();
        if (r.vault != pinned) revert VaultMismatch(pinned, r.vault);
        _checkConsistent(r.epochsRuled, r.casesRuled, r.liable, r.decided, r.failsafeEpochs);
        uint256 rate = harmRateBps(r.liable, r.decided);
        if (r.ciLowBps > rate || rate > r.ciHighBps || r.ciHighBps > BPS) {
            revert BadRate(rate, r.ciLowBps, r.ciHighBps);
        }

        Counters storage c = _counters[slot];
        _checkUp(KEY_EPOCHS, c.epochsRuled, r.epochsRuled);
        _checkUp(KEY_CASES, c.casesRuled, r.casesRuled);
        _checkUp(KEY_SALES, c.salesCovered, r.salesCovered);
        _checkUp(KEY_REFUNDED, c.refundedMicroUSDC, r.refundedMicroUSDC);
        _checkUp("liable", c.liable, r.liable);
        _checkUp("decided", c.decided, r.decided);
        _checkUp(KEY_FAILSAFE, c.failsafeEpochs, r.failsafeEpochs);
        c.epochsRuled = r.epochsRuled;
        c.casesRuled = r.casesRuled;
        c.salesCovered = r.salesCovered;
        c.refundedMicroUSDC = r.refundedMicroUSDC;
        c.liable = r.liable;
        c.decided = r.decided;
        c.failsafeEpochs = r.failsafeEpochs;

        string[] memory keys = bellwetherKeys();
        string[] memory values = formatRecord(r);
        IPermissionedResolverSetters res = IPermissionedResolverSetters(resolver);
        for (uint256 i; i < keys.length; ++i) {
            if (i != VAULT_KEY_INDEX) res.setText(dnsName, keys[i], values[i]);
        }

        emit RecordWritten(resolver, dnsName, r.epochsRuled, r.casesRuled, r.liable, r.decided, rate, r.sourceTx);
    }

    // ------------------------------------------------------------------ internals

    function _slot(address resolver, bytes calldata dnsName) internal pure returns (bytes32) {
        return keccak256(abi.encode(resolver, dnsName));
    }

    function _checkUp(string memory key, uint256 previous, uint256 next) internal pure {
        if (next < previous) revert CounterDecreased(key, previous, next);
    }

    /// @dev The relations the vault guarantees: liable <= decided; every ruled epoch adds >= 1 to decided; a
    ///      court-ruled epoch adds its decided cases to casesRuled, a fail-safe epoch adds exactly 1 to decided.
    function _checkConsistent(uint256 epochs, uint256 cases, uint256 liable, uint256 decided, uint256 failsafe)
        internal
        pure
    {
        if (liable > decided) revert InconsistentCounts("liable > decided");
        if (decided != cases + failsafe) revert InconsistentCounts("decided != cases + failsafe");
        if (failsafe > epochs || epochs > decided) revert InconsistentCounts("failsafe <= epochs <= decided");
    }

    function _vaultText(address vault) internal pure returns (string memory) {
        return string.concat("eip155:", VAULT_CHAIN_ID.toString(), ":", Strings.toChecksumHexString(vault));
    }

    /// @dev Round up to hundredths: 4000 -> "0.40", 3333 -> "0.34", 2001 -> "0.21", 10000 -> "1.00".
    function _bpsCeil(uint256 bps) internal pure returns (string memory) {
        return _hundredths((bps + 99) / 100);
    }

    /// @dev Round down to hundredths: 1176 -> "0.11", 1199 -> "0.11", 0 -> "0.00".
    function _bpsFloor(uint256 bps) internal pure returns (string memory) {
        return _hundredths(bps / 100);
    }

    /// @dev 1_800_000 -> "1.80", 5_000 -> "0.01" (round half up to cents).
    function _microToDecimal(uint256 micro) internal pure returns (string memory) {
        return _hundredths((micro + 5_000) / 10_000);
    }

    function _hundredths(uint256 h) internal pure returns (string memory) {
        uint256 frac = h % 100;
        return string.concat((h / 100).toString(), ".", frac < 10 ? "0" : "", frac.toString());
    }
}
