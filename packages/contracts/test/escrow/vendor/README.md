# Test-only vendored escrow sources

Used only by the escrow-rail unit, fuzz and invariant tests (never deployed by Bellwether; the fork tests and the
demo use the real deployment on Arbitrum Sepolia).

- `commerce-payments/`: Coinbase commerce-payments v1.1 (`AuthCaptureEscrow`, `TokenStore`,
  `collectors/{ERC3009PaymentCollector, ERC6492SignatureHandler, TokenCollector}`, `interfaces/{IERC3009,
  IMulticall3}`), MIT, © Coinbase (`LICENSE.md`). The deployment these tests mirror is Diogo's kleros-x402 one:
  escrow `0x3e1e17725899ce96AF5C95b9f95a9c74588cf622`, collector `0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3`
  (its bytecode was matched to this source, spec §3).
- `solady/`: `LibClone`, `ReentrancyGuardTransient` (MIT, © Solady, `solady/LICENSE.txt`), the two Solady files the escrow imports.

The only edit is the Solady import paths (`solady/...` to `../solady/...`), so no remapping is needed.
