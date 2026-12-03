# x402 payment rail: research note (prep day, 2 Dec 2026)

Scope: architecture.md §2, §3.1 `settleX402`/`recordOrphan`, §4 `facilitator/` + `seller/`. No code written. V = VERIFIED (on-chain / package code / spec), U = UNVERIFIED.

## 1. Packages (V)
- `@x402/core`, `@x402/evm`, `@x402/express`, `@x402/fetch`: **latest 2.33.0**, published 1 Dec 2026 (`npm view`). Pin `2.33.0` exactly (evm depends `@x402/core ~2.33.0`, `viem ^2.48.11`). Legacy v1 pkgs `x402*` are 1.2.0: don't use.
- Repo: `github.com/x402-foundation/x402`. `@x402/evm` also ships `upto`, `batch-settlement`, `auth-capture`.
- Wire headers: buyer sends `PAYMENT-SIGNATURE` (falls back to `X-PAYMENT`), base64 JSON `PaymentPayload {x402Version:2, resource, accepted: PaymentRequirements, payload}`.

## 2. What the buyer signs in `exact` (V)
- EIP-712 **`TransferWithAuthorization`**(from,to,value,validAfter,validBefore,nonce), domain `{name: extra.name, version: extra.version, chainId, verifyingContract: asset}`. **Not** ReceiveWithAuthorization (that's only used by `batch-settlement` and `auth-capture`).
- Client sets `to = getAddress(requirements.payTo)`, `value = requirements.amount`, `validAfter="0"`, `validBefore = now + maxTimeoutSeconds` (server default **300 s**), `nonce` = random bytes32.
- `payload = { signature, authorization:{from,to,value,validAfter,validBefore,nonce} }` (all uint as decimal strings).
- Spec: facilitator "cannot modify the amount or destination"; settle = call `transferWithAuthorization`; may return `settlement_pending`.

## 3. How the stock facilitator verifies/settles (V, `@x402/evm/exact/facilitator` 2.33.0)
- `verifyEIP3009`: checks scheme/network, EIP-712 domain present, sig (ECDSA, ERC-1271, ERC-6492; rejects non-canonical s), **`authorization.to == requirements.payTo`** (`invalid_exact_evm_payload_recipient_mismatch`), validBefore/validAfter, value == amount, then **simulates `USDC.transferWithAuthorization`** (verify simulates by default; settle re-verifies with `simulateInSettle ?? false`).
- `settleEIP3009`: `signer.writeContract(USDC, "transferWithAuthorization", [from,to,value,validAfter,validBefore,nonce, v,r,s])` (65-byte sig → v,r,s overload; else `bytes` overload), waits receipt, then **requires a USDC `Transfer(from,to,value)` log** in the receipt (`invalid_exact_evm_transfer_event_mismatch`).
- Interface to implement: `SchemeNetworkFacilitator { scheme, caipFamily, getExtra(n), getSigners(n), verify(p,r,ctx), settle(p,r,ctx) }`; register with `new x402Facilitator().register("eip155:421614", scheme)`; expose `POST /verify`, `POST /settle`, `GET /supported` (= `facilitator.getSupported()`); merchant's `HTTPFacilitatorClient({url})` calls `/supported` on start.

## 4. Can our facilitator route settle through the vault? **Yes** (V for mechanics, U until built)
Option A (recommended, ~60 lines): class `BellwetherExactScheme` wrapping stock `ExactEvmScheme(signer)`: delegate `verify/getExtra/getSigners`; in `settle`, call stock `verify` (gets all sig/6492 checks), then `writeContract(vault, "settleX402", [from,value,validAfter,validBefore,nonce,sig])`, wait receipt, check USDC `Transfer(from, vault, value)` + vault `SaleRecorded`, return `{success, transaction, network, payer}`.
Option B (fallback): wrap the signer's `writeContract` so `transferWithAuthorization` to the vault is rewritten to `vault.settleX402(...)`; stock receipt check still passes (USDC emits `Transfer(from,vault,value)` in our tx). Hacky but keeps all stock logic.
Contract side: `settleX402` should take `bytes signature` and call the **bytes overload** `transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)` (selector `0xcf092995`, present on-chain, supports ERC-1271 wallets). `to` is hard-wired to `address(this)`.
- `requestHash`: the facilitator never sees the HTTP request; only `PaymentPayload.resource.url`. **Drop `requestHash` from `settleX402`**; key sales by `(from, nonce)` and have the seller's signed receipt bind `nonce → keccak(responseBody)` (the handler can decode the `PAYMENT-SIGNATURE` header to read the nonce).

## 5. Circle USDC on Arbitrum Sepolia `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (V, on-chain, block 334,430,819, chainId 421614)
- `name()`="USD Coin", `version()`="2", decimals 6. `DOMAIN_SEPARATOR` = `0x85944e12…1308bb` = recomputed hash of (USD Coin, 2, 421614, token) ✔.
- `TRANSFER_WITH_AUTHORIZATION_TYPEHASH` = `0x7c7c6cdb…1a2267` = keccak of the standard string ✔.
- FiatTokenProxy impl `0xfbb8ee011af0f15ee171e79c0688d05a58f7f566`: has both v,r,s and `bytes` overloads of transfer/receive/cancelAuthorization, `authorizationState`, `isBlacklisted` → **FiatToken v2.2**.

## 6. Arbitrum Sepolia in the packages (V)
`eip155:421614` is in the **built-in default-asset table** of `@x402/evm` (exact client/server/facilitator, upto, batch, auth-capture): USDC `0x75faf…AA4d`, name "USD Coin", version "2", 6 dec. So `price: "$0.02"` → `amount "20000"` + `extra {name, version}` auto-filled. No config beyond `.register("eip155:421614", new ExactEvmScheme())` on server and `"eip155:*"` on the fetch client. Client default spend cap is `$1`/payment (fine).

## 7. Merchant config (V)
```ts
new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR_URL }))
  .register("eip155:421614", new ExactEvmScheme());           // @x402/evm/exact/server
paymentMiddleware({ "GET /answer": { accepts: { scheme:"exact", price:"$0.02",
  network:"eip155:421614", payTo: VAULT, maxTimeoutSeconds: 120 }, description, mimeType } }, server)
```
`payTo` and `price` may also be functions of the request (`DynamicPayTo`, `DynamicPrice`). Flow: verify → handler (output **buffered**) → settle → send. Handler status ≥400 = not settled; settle failure = buyer gets 402 `settlement_failed`, no body. So "paid ⇔ served".

## 8. Front-running and `recordOrphan` (analysis: V for token behaviour, design is ours)
- `transferWithAuthorization` is callable by **anyone** holding the signature (only `receiveWithAuthorization` enforces `msg.sender == to`). The sig passes through the merchant and the facilitator. Arbitrum has no public mempool (sequencer FCFS), so third-party MEV is unlikely; the realistic front-runner is the **seller/merchant** (it sees every header) or a leaked log. Funds still land in the vault (`to` is fixed), but the sale isn't recorded → the seller could keep its cheated sales out of the sample. Rule: **unrecorded USDC is never releasable to the seller.**
- **Bug in the planned `recordOrphan` check**: `authorizationState(from,nonce)==true` is also set by **`cancelAuthorization`** without any transfer. A buyer can sign an auth to the vault, cancel it, then `recordOrphan` it → phantom sale → refund paid from other buyers' money. Fix: track `accountedBalance`; credit an orphan only if `USDC.balanceOf(vault) - accountedBalance >= value` (makes phantom orphans cost a matching donation), verify the EIP-712 sig on-chain against the USDC domain with `to == address(this)`, and dedupe on `(from, nonce)`. Simpler alternative: `recordOrphan` keeper-only with an off-chain-checked tx hash.
- **Seller attribution**: the auth names only `to = vault`, so with one shared vault the seller must come from a trusted facilitator and orphans can't be attributed. Recommend **one payTo per seller** (EIP-1167 clone made in `registerSeller`) → `settleX402` permissionless, orphans attributable. Else `onlyFacilitator`.
- Epoch boundary: an orphan recorded after `closeEpoch` must go to the open epoch (or be ignored), never into one already sampled.

## 9. kleros-x402 reuse (V, repo @ a26ec05)
- It uses **auth-capture** (ReceiveWithAuthorization into Coinbase `AuthCaptureEscrow`), not `exact`. `demo/facilitator.ts` = x402's example: `toFacilitatorEvmSigner({address, getCode, readContract, simulateCalls, verifyTypedData, writeContract, sendTransaction, waitForTransactionReceipt})` over a viem wallet client with `nonceManager`, `x402Facilitator().register("eip155:421614", scheme)`, 3 Express routes. **Copy this skeleton**, swap in Option A.
- It patches x402 2.32.0 because the canonical escrow isn't on Arbitrum Sepolia. Still true on-chain today (no code at `0xf968…B19c`), so auth-capture stays a slide.

## Sources
https://www.npmjs.com/package/@x402/evm · /@x402/core · /@x402/express · /@x402/fetch (v2.33.0 tarballs read via `npm pack`) · https://github.com/x402-foundation/x402 · https://raw.githubusercontent.com/x402-foundation/x402/main/specs/schemes/exact/scheme_exact_evm.md · https://eips.ethereum.org/EIPS/eip-3009 · https://sepolia.arbiscan.io/address/0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d (RPC https://sepolia-rollup.arbitrum.io/rpc) · /tmp/claude-0/repos/kleros-x402/demo/{facilitator,merchant}.ts, x402-arbitrum-sepolia-escrow.patch
