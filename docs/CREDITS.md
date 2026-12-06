# Credits

## packages/template and packages/showcase

- `packages/template/kleros-sdk/{populateTemplate,lambdas,disputeDetailsSchema,disputeDetailsTypes}.ts`: copied from
  [kleros/kleros-v2](https://github.com/kleros/kleros-v2) `kleros-sdk/src/dataMappings/utils/` at commit
  `040e0c0e02733d284df119a6e42a42fd796bab31` (imports adjusted for ESM). MIT License, Copyright (c) 2021 Kleros.
  Used by `packages/template/check.ts` to render the dispute template exactly as the court does.
- `packages/template/{dispute-template.json,data-mappings.json}`: shape follows
  [kleros/kleros-x402](https://github.com/kleros/kleros-x402) `template/` (MIT, Kleros).
- `packages/showcase/src/ipfs.ts`: adapted from [kleros/kleros-disputant-cli](https://github.com/kleros/kleros-disputant-cli)
  `src/core/upload.ts` (MIT, Kleros): Kleros pinning endpoint, multipart field `file`, `operation` / `pinToGraph=false`
  query, empty-CID-is-failure rule and gateway read-back.
- `packages/showcase/src/format.ts`: evidence document shape (`name` / `description` / `fileURI`, not `title`) per
  kleros-disputant-cli `src/core/evidence.ts` and Kleros v2 `evidence-format.md`.
- `packages/showcase/data/question-pool.json`: verbatim excerpts of [ethereum/ERCs](https://github.com/ethereum/ERCs)
  at `d2a890e9f118f2faf784d842fb9b8cc0c9645836` and [ethereum/EIPs](https://github.com/ethereum/EIPs) at
  `edba685d7f9a99910c0b5bb5d8c99ffd58e9f56d` (EIP/ERC texts are CC0-1.0), each with a line-range permalink.

## packages/contracts

- `src/interfaces/{IArbitratorV2,IArbitrableV2,IDisputeTemplateRegistry}.sol`: copied verbatim (credit header added) from
  [kleros/kleros-x402](https://github.com/kleros/kleros-x402) `src/interfaces/` at commit `a26ec0508d29f082599e05cffb78a7cc57e332cb`, which carries the
  Kleros v2 interfaces. MIT License, Copyright (c) 2026 Kleros.
- `src/interfaces/ILegacyDisputeRequest.sol`: the 3-argument `DisputeRequest(address,uint256,uint256)` event of the
  earlier Kleros v2 `IArbitrableV2` (used by devnet). MIT, Kleros.
- `src/libraries/VRFV2PlusClient.sol` (verbatim) and `src/interfaces/IVRFCoordinatorV2Plus.sol` (only
  `requestRandomWords` kept): from `@chainlink/contracts` 1.5.0 (npm), `src/v0.8/vrf/dev/`. Both source files carry
  `SPDX-License-Identifier: MIT` (the npm package as a whole is BUSL-1.1; only these MIT files were used).
- `src/mocks/MockUSDC.sol`: EIP-3009 typehash, revert strings and `transferWithAuthorization(..., bytes signature)`
  shape follow Circle's FiatToken v2.2 ([circlefin/stablecoin-evm](https://github.com/circlefin/stablecoin-evm),
  Apache-2.0); the code itself is written fresh on OpenZeppelin 5.4.
- `test/utils/StandardMerkleTree.sol`: Solidity port of the tree layout of
  [OpenZeppelin/merkle-tree](https://github.com/OpenZeppelin/merkle-tree) (MIT), checked against v1.0.8 output in
  `test/BellwetherVault.t.sol::test_merkleHelperMatchesOZJs`.

## packages/ops

- `packages/ops/scripts/check-case.ts`: re-implements the Kleros SDK data-mapping path (`executeActions` ->
  `replacePlaceholdersWithValues` (mustache + context check) -> `callAction` (viem `readContract`) ->
  `createResultObject` (seek/populate)) from [kleros/kleros-v2](https://github.com/kleros/kleros-v2)
  `kleros-sdk/src/dataMappings/` at commit `040e0c0e02733d284df119a6e42a42fd796bab31` (MIT, Copyright (c) 2021 Kleros),
  and renders with the copied `packages/template/kleros-sdk/populateTemplate.ts`. The mapping context keys
  (`disputeID`, `arbitrableAddress`, `arbitrableChainID`, `externalDisputeID`) were read from the live
  v2-testnet.kleros.builders bundle on 3 Dec 2026.
- `packages/ops/lib/pin.ts` uses `packages/showcase/src/ipfs.ts` (adapted from kleros-disputant-cli, see above).
- ABIs in `packages/ops/lib/chain.ts`: KlerosCore, DisputeTemplateRegistry and EvidenceModule function/event
  signatures from kleros-v2 `contracts/deployments/arbitrumSepolia/*.json` (MIT, Kleros); Chainlink VRF v2.5
  coordinator signatures from the same repo's `ChainlinkVRFCoordinator.json`.

## packages/escrow (the escrow rail)

- **Diogo's [kleros/kleros-x402](https://github.com/kleros/kleros-x402) escrow deployment on Arbitrum Sepolia**: Coinbase
  commerce-payments v1.1 escrow `0x3e1e17725899ce96AF5C95b9f95a9c74588cf622` and ERC3009PaymentCollector
  `0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3`. The escrow rail's buyers pay into it, and the live run on 5 Dec 2026
  (docs/live-demo.md, Escrow class) settled from it. The collect-only custom operator pattern of
  `BellwetherEscrowOperator` is also Diogo's.
- **Diogo's x402 auth-capture patch** (`demo/x402-arbitrum-sepolia-escrow.patch` in kleros-x402), applied to
  `@x402/evm` 2.33.0 and vendored in `packages/escrow/vendor/x402-evm-kleros`; see `BELLWETHER-PATCH.md` there for
  the one change and the checksum test. `@x402/evm` is © x402 Foundation, Apache-2.0 (its `LICENSE` and `NOTICE` are
  kept unchanged there).
- **Coinbase [commerce-payments](https://github.com/base/commerce-payments) v1.1**: `AuthCaptureEscrow` and
  `ERC3009PaymentCollector`, called through `packages/contracts/src/escrow/IAuthCaptureEscrow.sol`.
- **`@x402/*` 2.33.0** (x402 Foundation, npm): `@x402/core`, `@x402/express`, `@x402/fetch`, and `@x402/evm` (vendored
  as above).

The escrow report (`packages/escrow/data/escrow-report-arbitrumSepolia.json`) carries the same credit line.

## Test-only vendored code (packages/contracts/test/escrow/vendor)

Used only by the escrow rail's unit, fuzz and invariant tests, never deployed. The only edit is the Solady import paths
(see `packages/contracts/test/escrow/vendor/README.md`).

- **Coinbase [commerce-payments](https://github.com/base/commerce-payments) v1.1 at `b748fdd`**: `AuthCaptureEscrow`,
  `TokenStore`, `collectors/{ERC3009PaymentCollector, ERC6492SignatureHandler, TokenCollector}` and
  `interfaces/{IERC3009, IMulticall3}`. MIT License, Copyright (c) 2025 Coinbase (`commerce-payments/LICENSE.md`).
- **[Solady](https://github.com/Vectorized/solady)** `LibClone` and `ReentrancyGuardTransient`, the two Solady files the
  escrow imports. MIT License, Copyright (c) 2022 Solady (`solady/LICENSE.txt`).
