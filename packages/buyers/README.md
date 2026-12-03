# @bellwether/buyers

Buyer swarm on the **stock** x402 client (`@x402/fetch` `wrapFetchWithPayment` + `@x402/evm` exact client
scheme, all pinned 2.33.0). Wallets are `BUYER_MNEMONIC` HD indices (`packages/ops/lib/keys.ts`); class C uses a
fresh range (default `3000-3059`; indices 0-2999 belong to classes A/smoke/B and are refused without `--allow-reuse`).

A payment policy lets the client pay only `exact`, `eip155:421614`, USDC, exactly 20000 base units, to the vault
from `packages/ops/deployments/<network>.json`. After a 200, the buyer checks, before storing anything:
the body is the canonical `bellwether.response.v1` serialization, `keccak256(body) == X-Bellwether-Response-Hash`,
`X-Bellwether-Vault` is the vault it paid, `X-Bellwether-Nonce` is the EIP-3009 nonce it signed, and
`X-Bellwether-Receipt` recovers to the vault's signer over `Receipt(vault, buyer, nonce, responseHash)`
(domain `Bellwether`/`1`/421614/vault). Verified receipts go to `data/receipts/<address>.json` (gitignored).

```
tsx scripts/fund.ts  --network fork|arbitrumSepolia --index-range 3000-3059 [--watchdog 5] [--dry-run]
tsx scripts/swarm.ts --network fork|arbitrumSepolia --index-range 3000-3059 --seller http://127.0.0.1:4021 \
                     [--vault A] [--concurrency 6] [--retries 3] [--receipts-dir DIR]
```
Fork rehearsal against the live vaults: `--network fork --deployments arbitrumSepolia` (like the facilitator, seller
and keeper). `fund.ts` tops each wallet up to exactly 0.02 USDC (and the watchdog to 0.02 x N) from the deployer, USDC only,
nonce-pipelined with `packages/ops` `sendBatch`. Both scripts are idempotent. A real network needs `BELLWETHER_LIVE=1`.

Tests: `pnpm test` (mock seller = stock `@x402/express` middleware + stub facilitator, `test/mock-seller.ts`);
with `FORK_RPC_URL` set, `test/fork.test.ts` also checks our Receipt digest equals the deployed vault's `receiptDigest`.
Fork rehearsal seller with real `vault.settleX402`: `FORK_RPC_URL=... tsx test/serve-mock-fork.ts` (port 4551).
