// The auth-capture scheme classes from the vendored, patched @x402/evm 2.33.0 (vendor/x402-evm-kleros, Diogo's
// kleros-x402 escrow-address patch). They register on the stock @x402/core 2.33.0 client, resource server and
// facilitator from the pnpm store; the shared store copy of @x402/evm (used by the exact rail) is never touched.
export { AuthCaptureEvmScheme as AuthCaptureClientScheme } from "../vendor/x402-evm-kleros/dist/esm/auth-capture/client/index.mjs";
export { AuthCaptureEvmScheme as AuthCaptureServerScheme } from "../vendor/x402-evm-kleros/dist/esm/auth-capture/server/index.mjs";
export { AuthCaptureEvmScheme as AuthCaptureFacilitatorScheme } from "../vendor/x402-evm-kleros/dist/esm/auth-capture/facilitator/index.mjs";
export { resolveAuthCaptureDeployment, toFacilitatorEvmSigner, toClientEvmSigner } from "../vendor/x402-evm-kleros/dist/esm/index.mjs";
