# Ported exact-rail tests (escrow rail parity, spec §9.2)

`EscrowPorted*.t.sol` are generated from the exact rail's `BellwetherVault{,.edge,.v01,.w1,.night2}.t.sol` by
`port/port.py port/port.json` (run with `python3 -I port/port.py port/port.json` from this directory; it rewrites
the five files byte-for-byte, so a change to the source tests can be re-ported). The source tests are not edited.

The transform swaps `VaultFixture` for `utils/EscrowVaultFixture.sol` (same helper API over the real vendored
AuthCaptureEscrow, ERC3009PaymentCollector, `BellwetherEscrowOperator` and `BellwetherEscrowVault`): `_buy` becomes
an x402 auth-capture `operator.authorize`, `_distribute` / `_release` become `operator.settle` batches, and USDC
assertions on the vault become assertions on the escrow's TokenStore, the buyer and the seller.

**Dropped (no counterpart on the escrow rail):**

| Source | Dropped | Why |
|---|---|---|
| `BellwetherVault.t.sol` | `test_revert_settleX402`, `test_revert_settleX402_transferMismatch` | no `settleX402`: covered by the operator's `BadPayment` / `AuthorizeMismatch` tests |
| | `test_distribute_falseReturnCreditsOwed`, `test_surplusNeverPaidToSeller` | no owed ledger and no surplus: the vault holds no USDC (invariant `noUsdcInBellwetherContracts`) |
| | `test_reentrancyChangesNothing`, contracts `NoopUSDC`, `ReentrantUSDC` | no token transfer from the vault; operator reentrancy is covered in `BellwetherEscrowOperator.t.sol` |
| | `testFuzz_conservation` | replaced by `EscrowFuzz.t.sol` (v0 vs escrow differential) and the escrow invariants |
| | `_hpPayout` | rewritten: settle batches plus `VoidPending` / `retryVoid` for a blacklisted buyer |
| `BellwetherVault.edge.t.sol` | `test_tryTransfer_emptyAndShortReturn`, `MocksTest`, `BadReceiver` | `_tryTransfer` removed with the money paths |
| | `test_maliciousBuyer_reentersDuringPush`, `test_maliciousBuyer_refusesThenReentersClaim` | no push to buyers from Bellwether: `void` pays from the TokenStore |

`.v01`, `.w1` and `.night2` port in full. 64 ported tests; the exact-rail sources have 76 in the same five files.
