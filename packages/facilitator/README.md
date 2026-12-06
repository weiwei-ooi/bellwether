# @bellwether/facilitator

x402 v2 facilitator (`@x402/core` / `@x402/evm` **2.33.0**, pinned) whose settlement goes through
`BellwetherVault.settleX402`, so every paid call becomes a recorded `Sale` of the vault's open epoch.
Skeleton from `kleros-x402/demo/facilitator.ts` (the x402 example facilitator), credit to both.

- `BellwetherExactScheme` (`src/scheme.ts`) wraps the stock `ExactEvmScheme`: `verify`, `getExtra`, `getSigners` delegate.
  `settle` re-runs stock verify, then calls `vault.settleX402(from, value, validAfter, validBefore, nonce, signature)` on
  the vault equal to `requirements.payTo`, waits for the receipt and requires USDC `Transfer(from, vault, value)` and
  the vault's `Sale(epoch, index, from, nonce, value)`. Returns `{success, transaction, network, payer, extra: {epoch, saleIndex}}`.
- **Allowlist**: `payTo` must be a vault in `packages/ops/deployments/<deployments>.json`; anything else is refused at
  verify and settle (`bellwether_payto_not_allowlisted`). The stock plain `transferWithAuthorization` is never called.
  Permit2 payloads are refused (`bellwether_only_eip3009`).
- Signer: `FACILITATOR_PK` (gas only) via `packages/ops/lib/keys.ts`, viem nonce manager. Binds 127.0.0.1 by default.

```
# fork of Arbitrum Sepolia (live vaults exist on the fork, so the allowlist is the arbitrumSepolia deployments)
FORK_RPC_URL=http://127.0.0.1:8550 tsx src/main.ts --network fork --deployments arbitrumSepolia --port 4022
# real network (project keys only)
BELLWETHER_LIVE=1 tsx src/main.ts --network arbitrumSepolia --port 4022
pnpm test        # unit tests: refuses unknown payTo, maps sig/nonce, needs Sale event, ABI matches pinned vault ABI
```
Routes: `POST /verify`, `POST /settle`, `GET /supported`, `GET /health`.
