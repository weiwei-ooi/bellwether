// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BellwetherENSWriter} from "../../src/ens/BellwetherENSWriter.sol";

/// @notice Test double for the ENSv2 PermissionedResolver: DNS-encoded names, key-scoped ROLE_SET_TEXT and
///         coin-type-scoped ROLE_SET_ADDRESS, and the live error EACUnauthorizedAccountRoles(resource, roles, account).
contract MockPermissionedResolver {
    uint256 internal constant ROLE_SET_ADDRESS = 1 << 0;
    uint256 internal constant ROLE_SET_TEXT = 1 << 4;

    error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account);

    mapping(bytes32 nameHash => mapping(string key => string)) public texts;
    mapping(bytes32 nameHash => mapping(uint256 coinType => bytes)) public addrs;
    mapping(uint256 resource => mapping(address account => uint256 roles)) public roles;
    uint256 public setTextCalls;

    function grantText(string memory key, address account) external {
        roles[uint256(keccak256(bytes(key)))][account] |= ROLE_SET_TEXT;
    }

    function grantAddress(uint256 coinType, address account) external {
        roles[uint256(keccak256(abi.encode(coinType)))][account] |= ROLE_SET_ADDRESS;
    }

    function setText(bytes calldata name, string calldata key, string calldata value) external {
        uint256 resource = uint256(keccak256(bytes(key)));
        if (roles[resource][msg.sender] & ROLE_SET_TEXT == 0) {
            revert EACUnauthorizedAccountRoles(resource, ROLE_SET_TEXT, msg.sender);
        }
        texts[keccak256(name)][key] = value;
        ++setTextCalls;
    }

    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external {
        uint256 resource = uint256(keccak256(abi.encode(coinType)));
        if (roles[resource][msg.sender] & ROLE_SET_ADDRESS == 0) {
            revert EACUnauthorizedAccountRoles(resource, ROLE_SET_ADDRESS, msg.sender);
        }
        addrs[keccak256(name)][coinType] = addressBytes;
    }

    function text(bytes memory name, string memory key) external view returns (string memory) {
        return texts[keccak256(name)][key];
    }

    function addr(bytes memory name, uint256 coinType) external view returns (bytes memory) {
        return addrs[keccak256(name)][coinType];
    }
}

contract BellwetherENSWriterTest is Test {
    BellwetherENSWriter internal writer;
    MockPermissionedResolver internal resolver;

    address internal owner = makeAddr("owner");
    address internal keeper = makeAddr("keeper");
    address internal seller = makeAddr("seller");
    address internal attacker = makeAddr("attacker");
    address internal vaultA = 0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179;
    address internal vaultB = 0x505Dd72a254C5bD2d3375c558284b77B609b4734;

    // DNS-encoded "sage.bellwether.eth" / "atlas.bellwether.eth" / "Sage.bellwether.eth" (another spelling)
    bytes internal constant SAGE = hex"04736167650a62656c6c7765746865720365746800";
    bytes internal constant ATLAS = hex"0561746c61730a62656c6c7765746865720365746800";
    bytes internal constant SAGE_UPPER = hex"04536167650a62656c6c7765746865720365746800";

    function setUp() public {
        writer = new BellwetherENSWriter(
            owner, keeper, "https://v2-testnet.kleros.builders/#/cases/", "/overview", "https://sepolia.arbiscan.io/tx/"
        );
        resolver = _grantedResolver();
        resolver.grantText("agent-context", seller);
        vm.startPrank(owner);
        writer.setVault(address(resolver), SAGE, vaultA);
        writer.setVault(address(resolver), ATLAS, vaultB);
        vm.stopPrank();
    }

    function _grantedResolver() internal returns (MockPermissionedResolver r) {
        r = new MockPermissionedResolver();
        string[] memory keys = writer.bellwetherKeys();
        for (uint256 i; i < keys.length; ++i) {
            r.grantText(keys[i], address(writer));
        }
        r.grantAddress(writer.COIN_TYPE(), address(writer));
    }

    /// Class A ruled 2 liable of 5 decided in one epoch.
    function _rec() internal view returns (BellwetherENSWriter.Record memory r) {
        r = BellwetherENSWriter.Record({
            epochsRuled: 1,
            casesRuled: 5,
            salesCovered: 150,
            refundedMicroUSDC: 1_800_000,
            liable: 2,
            decided: 5,
            failsafeEpochs: 0,
            ciLowBps: 1176,
            ciHighBps: 7693,
            vault: vaultA,
            lastCaseId: 231,
            sourceTx: keccak256("tx"),
            updated: "2026-12-05T12:00:00Z"
        });
    }

    function _write(bytes memory name, BellwetherENSWriter.Record memory r) internal {
        vm.prank(keeper);
        writer.writeRecord(address(resolver), name, r);
    }

    function _expectWriteRevert(bytes memory name, BellwetherENSWriter.Record memory r, bytes memory err) internal {
        vm.prank(keeper);
        vm.expectRevert(err);
        writer.writeRecord(address(resolver), name, r);
    }

    // ------------------------------------------------------------------ access

    function test_constants() public view {
        assertEq(writer.COIN_TYPE(), 2147905262);
        assertEq(writer.bellwetherKeys().length, 11);
        assertEq(writer.bellwetherKeys()[10], "eth.bellwether.failsafe-epochs");
        assertEq(writer.keeper(), keeper);
        assertEq(writer.owner(), owner);
    }

    function test_onlyKeeperWrites() public {
        BellwetherENSWriter.Record memory r = _rec();
        vm.expectRevert(abi.encodeWithSelector(BellwetherENSWriter.NotKeeper.selector, owner));
        vm.prank(owner);
        writer.writeRecord(address(resolver), SAGE, r);

        vm.expectRevert(abi.encodeWithSelector(BellwetherENSWriter.NotKeeper.selector, seller));
        vm.prank(seller);
        writer.writeRecord(address(resolver), SAGE, r);
    }

    function test_ownerRotatesKeeper() public {
        address k2 = makeAddr("keeper2");
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, keeper));
        vm.prank(keeper);
        writer.setKeeper(k2);

        vm.expectRevert(BellwetherENSWriter.ZeroAddress.selector);
        vm.prank(owner);
        writer.setKeeper(address(0));

        vm.expectEmit(true, true, false, false, address(writer));
        emit BellwetherENSWriter.KeeperChanged(keeper, k2);
        vm.prank(owner);
        writer.setKeeper(k2);

        BellwetherENSWriter.Record memory r = _rec();
        vm.expectRevert(abi.encodeWithSelector(BellwetherENSWriter.NotKeeper.selector, keeper));
        vm.prank(keeper);
        writer.writeRecord(address(resolver), SAGE, r);

        vm.prank(k2);
        writer.writeRecord(address(resolver), SAGE, r);
        assertEq(resolver.text(SAGE, "eth.bellwether.cases"), "5");
    }

    function test_onlyOwnerSetsUrls() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, keeper));
        vm.prank(keeper);
        writer.setUrls("a", "b", "c");
        vm.prank(owner);
        writer.setUrls("https://x/", "", "https://y/");
        assertEq(writer.caseUrlPrefix(), "https://x/");
    }

    /// F10: the owner cannot renounce (a stolen keeper must stay rotatable).
    function test_renounceDisabled() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, keeper));
        vm.prank(keeper);
        writer.renounceOwnership();
        vm.expectRevert(BellwetherENSWriter.RenounceDisabled.selector);
        vm.prank(owner);
        writer.renounceOwnership();
        assertEq(writer.owner(), owner);
    }

    // ------------------------------------------------------------------ writes

    function test_writesAllKeysInOneCall() public {
        BellwetherENSWriter.Record memory r = _rec();
        vm.expectEmit(true, false, false, true, address(writer));
        emit BellwetherENSWriter.RecordWritten(address(resolver), SAGE, 1, 5, 2, 5, 4000, r.sourceTx);
        _write(SAGE, r);

        // setUp wrote 2 vault texts; the record writes 10 (every key but eth.bellwether.vault)
        assertEq(resolver.setTextCalls(), 12);
        assertEq(resolver.text(SAGE, "eth.bellwether.harm-rate"), "0.40");
        assertEq(resolver.text(SAGE, "eth.bellwether.harm-rate.ci95"), "0.11-0.77");
        assertEq(resolver.text(SAGE, "eth.bellwether.cases"), "5");
        assertEq(resolver.text(SAGE, "eth.bellwether.epochs"), "1");
        assertEq(resolver.text(SAGE, "eth.bellwether.refunded-usdc"), "1.80");
        assertEq(resolver.text(SAGE, "eth.bellwether.sales"), "150");
        assertEq(resolver.text(SAGE, "eth.bellwether.failsafe-epochs"), "0");
        assertEq(
            resolver.text(SAGE, "eth.bellwether.last-case"), "https://v2-testnet.kleros.builders/#/cases/231/overview"
        );
        assertEq(
            resolver.text(SAGE, "eth.bellwether.vault"), "eip155:421614:0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179"
        );
        assertEq(
            resolver.text(SAGE, "eth.bellwether.source"),
            string.concat("https://sepolia.arbiscan.io/tx/", vm.toString(keccak256("tx")))
        );
        assertEq(resolver.text(SAGE, "eth.bellwether.updated"), "2026-12-05T12:00:00Z");
        assertEq(resolver.addr(SAGE, 2147905262), abi.encodePacked(vaultA));
        // the other name is untouched
        assertEq(resolver.text(ATLAS, "eth.bellwether.cases"), "");

        BellwetherENSWriter.Counters memory c = writer.counters(address(resolver), SAGE);
        assertEq(c.casesRuled, 5);
        assertEq(c.refundedMicroUSDC, 1_800_000);
        assertEq(c.liable, 2);
        assertEq(c.decided, 5);
    }

    function test_formatting() public view {
        BellwetherENSWriter.Record memory r = _rec();
        r.liable = 0;
        r.decided = 0;
        r.ciLowBps = 0;
        r.ciHighBps = 10_000;
        r.refundedMicroUSDC = 4_999; // rounds down to 0.00
        r.lastCaseId = 0;
        string[] memory v = writer.formatRecord(r);
        assertEq(v[0], "0.00");
        assertEq(v[1], "0.00-1.00");
        assertEq(v[4], "0.00");
        assertEq(v[6], "");
        assertEq(v[10], "0");

        // F8: harm rate and upper bound round up, lower bound down
        r.liable = 1;
        r.decided = 3; // 3334 bps
        r.ciLowBps = 3399;
        r.ciHighBps = 3301;
        r.refundedMicroUSDC = 1_234_567_890; // 1234.57
        v = writer.formatRecord(r);
        assertEq(v[0], "0.34");
        assertEq(v[1], "0.33-0.34");
        assertEq(v[4], "1234.57");

        r.liable = 2049;
        r.decided = 10_000; // a true rate of 0.2049 must not read as 0.20
        assertEq(writer.formatRecord(r)[0], "0.21");
        r.liable = 2000;
        assertEq(writer.formatRecord(r)[0], "0.20");
        r.liable = 2001; // 0.2001 -> 2001 bps -> 0.21
        assertEq(writer.formatRecord(r)[0], "0.21");
        assertEq(writer.harmRateBps(1, 3), 3334);
        assertEq(writer.harmRateBps(2, 5), 4000);
        assertEq(writer.harmRateBps(0, 0), 0);
        assertEq(writer.harmRateBps(7, 7), 10_000);
    }

    function test_rejectsBadInput() public {
        BellwetherENSWriter.Record memory r = _rec();
        r.sourceTx = bytes32(0);
        _expectWriteRevert(SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.NoSource.selector));

        r = _rec();
        r.ciLowBps = 4001;
        _expectWriteRevert(SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.BadRate.selector, 4000, 4001, 7693));

        r = _rec();
        r.ciHighBps = 10_001;
        _expectWriteRevert(SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.BadRate.selector, 4000, 1176, 10_001));

        r = _rec();
        r.vault = address(0);
        _expectWriteRevert(SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.ZeroAddress.selector));

        _expectWriteRevert(hex"00", _rec(), abi.encodeWithSelector(BellwetherENSWriter.EmptyName.selector));
    }

    function test_rejectsInconsistentCounts() public {
        BellwetherENSWriter.Record memory r = _rec();
        r.liable = 6;
        r.ciHighBps = 10_000;
        _expectWriteRevert(
            SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.InconsistentCounts.selector, "liable > decided")
        );

        r = _rec();
        r.casesRuled = 200; // cases inflated without decided
        _expectWriteRevert(
            SAGE,
            r,
            abi.encodeWithSelector(BellwetherENSWriter.InconsistentCounts.selector, "decided != cases + failsafe")
        );

        r = _rec();
        r.epochsRuled = 9; // more ruled epochs than decided cases
        _expectWriteRevert(
            SAGE,
            r,
            abi.encodeWithSelector(BellwetherENSWriter.InconsistentCounts.selector, "failsafe <= epochs <= decided")
        );

        // a fail-safe epoch adds exactly one decided (liable) case and no ruled case
        r = _rec();
        r.epochsRuled = 2;
        r.failsafeEpochs = 1;
        r.liable = 3;
        r.decided = 6;
        r.ciLowBps = 1500;
        r.ciHighBps = 8500;
        _write(SAGE, r);
        assertEq(resolver.text(SAGE, "eth.bellwether.harm-rate"), "0.50");
        assertEq(resolver.text(SAGE, "eth.bellwether.cases"), "5");
        assertEq(resolver.text(SAGE, "eth.bellwether.failsafe-epochs"), "1");
    }

    // ------------------------------------------------------------------ F2: the rate follows the counts

    /// The PoC: same counters, harm 0 / ci 0-0. The rate is no longer an input, so this is impossible.
    function test_cannotWhitewashRateWithUnchangedCounts() public {
        _write(SAGE, _rec());

        BellwetherENSWriter.Record memory r = _rec();
        r.ciLowBps = 0;
        r.ciHighBps = 0;
        _expectWriteRevert(SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.BadRate.selector, 4000, 0, 0));

        // lowering liable is a decrease
        r = _rec();
        r.liable = 0;
        r.ciLowBps = 0;
        _expectWriteRevert(
            SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.CounterDecreased.selector, "liable", 2, 0)
        );
        assertEq(resolver.text(SAGE, "eth.bellwether.harm-rate"), "0.40");

        // the only way down is more decided cases, which is public and permanent
        r = _rec();
        r.casesRuled = 10;
        r.decided = 10;
        r.ciLowBps = 500;
        r.ciHighBps = 5100;
        _write(SAGE, r);
        assertEq(resolver.text(SAGE, "eth.bellwether.harm-rate"), "0.20");
        assertEq(resolver.text(SAGE, "eth.bellwether.cases"), "10");
        BellwetherENSWriter.Counters memory c = writer.counters(address(resolver), SAGE);
        assertEq(c.decided, 10);
    }

    // ------------------------------------------------------------------ F3: the payee is pinned by the owner

    function test_keeperCannotMovePayee() public {
        BellwetherENSWriter.Record memory r = _rec();
        r.vault = attacker;
        _expectWriteRevert(
            SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.VaultMismatch.selector, vaultA, attacker)
        );
        assertEq(resolver.addr(SAGE, 2147905262), abi.encodePacked(vaultA));

        // the keeper (or anyone but the owner) cannot pin a new payee
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, keeper));
        vm.prank(keeper);
        writer.setVault(address(resolver), SAGE, attacker);

        // a name the owner never pinned, including another DNS spelling of a pinned one, is refused
        _expectWriteRevert(SAGE_UPPER, _rec(), abi.encodeWithSelector(BellwetherENSWriter.VaultNotSet.selector));
    }

    function test_ownerRepinsPayeeOnVaultRedeploy() public {
        _write(SAGE, _rec());
        address vaultA2 = makeAddr("vaultA2");
        vm.expectEmit(true, true, true, true, address(writer));
        emit BellwetherENSWriter.VaultSet(address(resolver), SAGE, vaultA, vaultA2);
        vm.prank(owner);
        writer.setVault(address(resolver), SAGE, vaultA2);
        assertEq(writer.vaultOf(keccak256(abi.encode(address(resolver), SAGE))), vaultA2);
        assertEq(resolver.addr(SAGE, 2147905262), abi.encodePacked(vaultA2));
        assertEq(resolver.text(SAGE, "eth.bellwether.vault"), string.concat("eip155:421614:", vm.toString(vaultA2)));

        // the old vault is now refused; the new one writes
        _expectWriteRevert(
            SAGE, _rec(), abi.encodeWithSelector(BellwetherENSWriter.VaultMismatch.selector, vaultA2, vaultA)
        );
        BellwetherENSWriter.Record memory r = _rec();
        r.vault = vaultA2;
        _write(SAGE, r);
        assertEq(resolver.addr(SAGE, 2147905262), abi.encodePacked(vaultA2));
    }

    // ------------------------------------------------------------------ F4: owner recovery after inflation

    function test_inflatedCountersRecoverByOwnerReset() public {
        _write(SAGE, _rec());

        uint64 max = type(uint64).max;
        BellwetherENSWriter.Record memory bad = _rec();
        bad.epochsRuled = max;
        bad.casesRuled = max;
        bad.salesCovered = max;
        bad.refundedMicroUSDC = max;
        bad.liable = 2; // rate ~0: the PoC numbers, now only reachable by inflating decided too
        bad.decided = max;
        bad.ciLowBps = 0;
        bad.ciHighBps = 10;
        _write(SAGE, bad);

        // the next legitimate write is now blocked
        BellwetherENSWriter.Record memory good = _rec();
        good.casesRuled = 6;
        good.decided = 6;
        good.liable = 3;
        good.ciLowBps = 1800;
        good.ciHighBps = 8200;
        _expectWriteRevert(
            SAGE,
            good,
            abi.encodeWithSelector(BellwetherENSWriter.CounterDecreased.selector, "eth.bellwether.epochs", max, 1)
        );

        BellwetherENSWriter.Counters memory truth = BellwetherENSWriter.Counters({
            epochsRuled: 1,
            casesRuled: 5,
            salesCovered: 150,
            refundedMicroUSDC: 1_800_000,
            liable: 2,
            decided: 5,
            failsafeEpochs: 0
        });
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, keeper));
        vm.prank(keeper);
        writer.resetCounters(address(resolver), SAGE, truth);

        // the owner also cannot reset to inconsistent counts
        BellwetherENSWriter.Counters memory wrong = BellwetherENSWriter.Counters({
            epochsRuled: 1,
            casesRuled: 5,
            salesCovered: 150,
            refundedMicroUSDC: 1_800_000,
            liable: 6,
            decided: 5,
            failsafeEpochs: 0
        });
        vm.expectRevert(abi.encodeWithSelector(BellwetherENSWriter.InconsistentCounts.selector, "liable > decided"));
        vm.prank(owner);
        writer.resetCounters(address(resolver), SAGE, wrong);

        vm.prank(owner);
        writer.resetCounters(address(resolver), SAGE, truth);
        assertEq(writer.counters(address(resolver), SAGE).casesRuled, 5);

        _write(SAGE, good);
        assertEq(resolver.text(SAGE, "eth.bellwether.cases"), "6");
        assertEq(resolver.text(SAGE, "eth.bellwether.epochs"), "1");
        assertEq(resolver.text(SAGE, "eth.bellwether.harm-rate"), "0.50");
    }

    // ------------------------------------------------------------------ monotonic

    function test_countersNeverDecrease() public {
        _write(SAGE, _rec());

        BellwetherENSWriter.Record memory r = _rec();
        r.salesCovered = 149;
        _expectWriteRevert(
            SAGE,
            r,
            abi.encodeWithSelector(BellwetherENSWriter.CounterDecreased.selector, "eth.bellwether.sales", 150, 149)
        );

        r = _rec();
        r.refundedMicroUSDC = 1_799_999;
        _expectWriteRevert(
            SAGE,
            r,
            abi.encodeWithSelector(
                BellwetherENSWriter.CounterDecreased.selector, "eth.bellwether.refunded-usdc", 1_800_000, 1_799_999
            )
        );

        r = _rec();
        r.casesRuled = 4;
        r.decided = 4;
        _expectWriteRevert(
            SAGE, r, abi.encodeWithSelector(BellwetherENSWriter.CounterDecreased.selector, "eth.bellwether.cases", 5, 4)
        );

        // equal counters are fine (re-sync), and the rate itself may go down as more cases are ruled
        r = _rec();
        r.casesRuled = 8;
        r.decided = 8;
        r.ciLowBps = 700;
        r.ciHighBps = 5900;
        _write(SAGE, r);
        assertEq(resolver.text(SAGE, "eth.bellwether.harm-rate"), "0.25");
        assertEq(resolver.text(SAGE, "eth.bellwether.cases"), "8");
        _write(SAGE, r);
    }

    function test_countersAreScopedPerNameAndResolver() public {
        BellwetherENSWriter.Record memory big = _rec();
        big.casesRuled = 50;
        big.decided = 50;
        big.ciLowBps = 0;
        _write(SAGE, big);

        // a fresh name on the same resolver starts from zero
        BellwetherENSWriter.Record memory small = _rec();
        small.casesRuled = 1;
        small.decided = 1;
        small.liable = 1;
        small.ciHighBps = 10_000;
        small.vault = vaultB;
        _write(ATLAS, small);
        assertEq(resolver.text(ATLAS, "eth.bellwether.cases"), "1");
        assertEq(resolver.text(SAGE, "eth.bellwether.cases"), "50");

        // and so does the same name on another resolver (once the owner pins its payee there)
        MockPermissionedResolver other = _grantedResolver();
        vm.prank(owner);
        writer.setVault(address(other), SAGE, vaultA);
        small.vault = vaultA;
        vm.prank(keeper);
        writer.writeRecord(address(other), SAGE, small);
        assertEq(other.text(SAGE, "eth.bellwether.cases"), "1");
    }

    function testFuzz_monotonic(uint64 a, uint64 b) public {
        a = uint64(bound(a, 1, type(uint64).max));
        b = uint64(bound(b, 1, type(uint64).max));
        BellwetherENSWriter.Record memory r = _rec();
        r.liable = 0;
        r.ciLowBps = 0;
        r.casesRuled = a;
        r.decided = a;
        _write(SAGE, r);
        r.casesRuled = b;
        r.decided = b;
        vm.prank(keeper);
        if (b < a) {
            vm.expectRevert(
                abi.encodeWithSelector(BellwetherENSWriter.CounterDecreased.selector, "eth.bellwether.cases", a, b)
            );
        }
        writer.writeRecord(address(resolver), SAGE, r);
        assertEq(writer.counters(address(resolver), SAGE).casesRuled, b < a ? a : b);
    }

    function testFuzz_rateIsComputed(uint64 liable, uint64 decided) public view {
        decided = uint64(bound(decided, 1, 1e12));
        liable = uint64(bound(liable, 0, decided));
        uint256 bps = writer.harmRateBps(liable, decided);
        // ceil: never below the true rate, less than 1 bps above it
        assertGe(bps * decided, uint256(liable) * 10_000);
        assertLt(bps * decided, uint256(liable) * 10_000 + decided);
    }

    // ------------------------------------------------------------------ resolver roles

    function test_writeIsAtomicWhenARoleIsMissing() public {
        MockPermissionedResolver partialRes = new MockPermissionedResolver();
        string[] memory keys = writer.bellwetherKeys();
        for (uint256 i; i < keys.length; ++i) {
            if (keccak256(bytes(keys[i])) != keccak256("eth.bellwether.source")) {
                partialRes.grantText(keys[i], address(writer));
            }
        }
        partialRes.grantAddress(writer.COIN_TYPE(), address(writer));
        vm.prank(owner);
        writer.setVault(address(partialRes), SAGE, vaultA);
        // no role on eth.bellwether.source: the whole write reverts, including the earlier keys and the counters
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                MockPermissionedResolver.EACUnauthorizedAccountRoles.selector,
                uint256(keccak256("eth.bellwether.source")),
                uint256(1 << 4),
                address(writer)
            )
        );
        writer.writeRecord(address(partialRes), SAGE, _rec());
        assertEq(partialRes.text(SAGE, "eth.bellwether.cases"), "");
        assertEq(writer.counters(address(partialRes), SAGE).casesRuled, 0);
    }

    function test_setVaultNeedsTheAddressRole() public {
        MockPermissionedResolver noAddr = new MockPermissionedResolver();
        noAddr.grantText("eth.bellwether.vault", address(writer));
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                MockPermissionedResolver.EACUnauthorizedAccountRoles.selector,
                uint256(keccak256(abi.encode(uint256(2147905262)))),
                uint256(1),
                address(writer)
            )
        );
        writer.setVault(address(noAddr), SAGE, vaultA);
    }

    function test_sellerCannotWriteBellwetherKey_writerCannotWriteSellerKey() public {
        vm.prank(seller);
        vm.expectRevert(
            abi.encodeWithSelector(
                MockPermissionedResolver.EACUnauthorizedAccountRoles.selector,
                uint256(keccak256("eth.bellwether.harm-rate")),
                uint256(1 << 4),
                seller
            )
        );
        resolver.setText(SAGE, "eth.bellwether.harm-rate", "0.00");

        vm.prank(seller);
        resolver.setText(SAGE, "agent-context", "Sage Research API");
        assertEq(resolver.text(SAGE, "agent-context"), "Sage Research API");
    }
}
