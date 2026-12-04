# Vendored `@x402/evm` 2.33.0 with Diogo's Kleros escrow patch

**Credit.** The patch is Diogo's, from `kleros-x402` (`demo/x402-arbitrum-sepolia-escrow.patch`). It points the
x402 `auth-capture` scheme at his deployment of Coinbase commerce-payments v1.1 on Arbitrum Sepolia: escrow
`0x3e1e17725899ce96AF5C95b9f95a9c74588cf622`, ERC3009PaymentCollector `0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3`.
`@x402/evm` is © x402 Foundation, Apache-2.0 (`LICENSE`, `NOTICE` here are the npm package's own files, unchanged).

**What is here.** The ESM `dist/esm` of `@x402/evm@2.33.0` exactly as published to npm (the tarball's sha512 matched
the registry's integrity field), with `package.json` renamed to `package.npm.json`. The shared pnpm store's
`@x402/*` packages are not touched: the exact rail (class D) keeps using the stock build.

**The one change.** `dist/esm/chunk-3Q3OCMZC.mjs`, between `BELLWETHER-KLEROS-PATCH-BEGIN` / `-END` markers:

- a `KLEROS_ARBITRUM_SEPOLIA_DEPLOYMENT` constant (escrow, eip3009 collector, permit2 and refund collectors 0);
- in `resolveAuthCaptureDeployment(escrow)`, one more branch: Diogo's escrow address resolves to that deployment.

Keyed on the escrow address, as in Diogo's patch (not on the chain id), so the stock v1.0/v1.1 addresses resolve
exactly as before and any other address still resolves to `undefined`.

**Checked by** `packages/escrow/test/vendor.test.ts`: every file listed in `CHECKSUMS.npm-2.33.0.sha256` (85) is
byte-identical to npm except the patched chunk, and the patched chunk with the marked blocks removed hashes to the
npm original. The tarball ships no `.map` files, so the `sourceMappingURL` comments in the chunks dangle.
