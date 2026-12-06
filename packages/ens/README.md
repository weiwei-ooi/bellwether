# @bellwether/ens

The ENS layer (docs/spec/ens-layer.md): `sage.bellwether.eth` and `atlas.bellwether.eth` on ENSv2 on Sepolia, one
PermissionedResolver per seller, and the `BellwetherENSWriter` contract through which the keeper mirrors each
seller's court-measured record from its Arbitrum vault. Addresses of the live deployment are in `state/sepolia.json`.

| Script | What it does | Sends transactions |
|---|---|---|
| `lookup <name>` | Prints a name's Bellwether records, payee and agent description through the Universal Resolver | No |
| `prove:acl [--seller atlas]` | Read-only proof of the access control on real Sepolia (below) | No |
| `guard:rehearse --network sepolia` | Buyer guard against the real names and a fake local x402 seller | No |
| `prove:fork` | Full ENS proof on a local anvil fork, including real writes on the fork | Only on the fork |
| `setup --network fork\|sepolia` | Registers the names, deploys resolvers and the writer, grants roles | Yes (Sepolia run is the operator's and needs BELLWETHER_LIVE=1) |
| `sync` | Recomputes each record from the vault and writes it through the writer | Yes, with the keeper key; Sepolia needs BELLWETHER_LIVE=1 (`--dry-run` sends nothing) |

## Access-control proof (`prove:acl`)

```sh
pnpm --filter @bellwether/ens prove:acl               # sage.bellwether.eth
pnpm --filter @bellwether/ens prove:acl --seller atlas
```

It needs no key file and sends nothing. Each "write" is an `eth_call` (viem `simulateContract`) from a public
address, run against the deployed bytecode at the current Sepolia block, so a revert here is the revert a real
transaction from that address would hit. The addresses come from public data: the seller is the vault's `seller`
in `packages/ops/deployments/arbitrumSepolia.json` (the script checks that it owns the ENS name), the keeper is read from
`BellwetherENSWriter.keeper()`, and the writer and resolvers come from `state/sepolia.json`. It takes about 5
seconds and exits non-zero if any check fails. Behind an HTTP proxy, set `NODE_USE_ENV_PROXY=1`.

What it checks, for the chosen seller's PermissionedResolver:

0. The seller address is the owner (`ownerOf`) of the name in the bellwether.eth registry, and the name's resolver is the one
   in `state/sepolia.json`.
1. The seller calling `setText(eth.bellwether.harm-rate, "0.00")` reverts with `EACUnauthorizedAccountRoles`
   (role bitmap 16 = `ROLE_SET_TEXT`). Control: the same seller may set its own `description`.
2. The keeper EOA calling the same `setText` directly also reverts with `EACUnauthorizedAccountRoles`: only the
   writer contract holds the role on the `eth.bellwether.*` keys.
3. The keeper calling `writeRecord` with one fewer ruled case than the writer's on-chain counters reverts with
   `CounterDecreased("eth.bellwether.cases", …)`. Control: the same call with the current counters succeeds, so the
   revert is the monotonic-counter rule and nothing else. The seller calling `writeRecord` reverts with `NotKeeper`.
4. `hasRoles` on the resolver: the writer holds `ROLE_SET_TEXT` on all 11 `eth.bellwether.*` keys and
   `ROLE_SET_ADDRESS` for coin type 2147905262 (the payee); the seller and the keeper EOA hold none of those; the
   seller holds `ROLE_SET_TEXT` on its four own keys (`description` from ENSIP-5, and the ENSIP-26 `agent-context`,
   `agent-endpoint[web]`, `agent-endpoint[x402]`), and the writer holds none of those.

What it does not show: the writer's owner (the deployer key) can rotate the keeper, re-pin the payee with
`setVault` and reset the counters with `resetCounters` (recovery after a bad keeper write). Those owner powers
are by design and are listed in docs/security/ens-review.md; `prove:fork` exercises them on a fork.
