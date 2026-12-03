# ENSv2 reputation layer: research (2 Dec 2026)

V = VERIFIED (on-chain via publicnode Sepolia, block ~12,256,291, or official docs/code). U = UNVERIFIED.

## 1. ENSv2 on Sepolia: live
- V: Sepolia runs ENSv2; the Universal Resolver and ENS app resolve through it. ENSv1 contracts on Sepolia "no longer in use". Mainnet v2 is deployed but not launched. [D1]
- V: current set = the 2026-10-01 redeploy (contracts-v2 PR #460). [D2] Every address below has bytecode:

| Contract | Sepolia address |
|---|---|
| ETHRegistrar (commit/register .eth) | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` |
| ETHRegistry (.eth registry) | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` |
| RootRegistry | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` |
| UniversalResolver proxy (use this) / UR V2 impl | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` / `0x24e1d8e068620b647ca097f961a61055f4f42d72` |
| PermissionedResolverImpl | `0x115eb53f0c60696633855f90b138178fb40b2b2c` |
| VerifiableFactory (deploys resolver/registry proxies) | `0xda70306c98e97ece36f997a21368e53298572991` |
| UserRegistryImpl (subname registry) | docs: `0x9bd8a887...366a`; ensjs 5.4.0: `0x0822d199...a126`. Both have code. U which is canonical: use ensjs `deploySubregistry` |
| MockUSDC (payment, 6 dp) / MockDAI | `0x240b0316df57887dbbe58b586508b19e633a14aa` / `0xf6fac8a5...72b` |

No Name Wrapper in v2: fuses are replaced by Enhanced Access Control (EAC). [D3]

## 2. Register a .eth name + subnames (V unless noted)
- Packages: `@ensdomains/ensjs@5.4.0` (2026-11-20, peer `viem ^2.9.2`; its Sepolia map matches the addresses above) + `viem@2.58.8`. `@ensdomains/cli` is not on npm (404): only a pkg.pr.new preview build [D4]. Use ensjs, not the CLI.
- ETHRegistrar (live ABI): `makeCommitment(string label,address owner,bytes32 secret,address subregistry,address resolver,uint64 duration,bytes32 referrer)`, `commit(bytes32)`, `register(string label,address owner,bytes32 secret,address subregistry,address resolver,uint64 duration,address paymentToken,bytes32 referrer)`, `getRegisterPrice(label,duration,token)`.
- On-chain: `MIN_COMMITMENT_AGE`=60 s, `MAX_COMMITMENT_AGE`=86,400 s, `MIN_REGISTER_DURATION`=28 days. `bellwether` is available; 1 year = **8.000021 MockUSDC**, premium 0.
- **Gotcha: you pay in ERC-20, not ETH.** `approve(ETHRegistrar)` first. A `MockUSDC.mint(addr,amt)` simulation succeeded from a random account, so minting looks permissionless (U until a real tx).
- Subnames: deploy a UserRegistry proxy (ensjs `deploySubregistry` → `VerifiableFactory.deployProxy(impl,salt,data)`), pass it as `subregistry` at register, then `UserRegistry.register(string label,address owner,address registry,address resolver,uint256 roleBitmap,uint64 expiry)` (ensjs `createSubname`). `roleBitmap` = the roles the owner gets. [D5]
- Records: `PermissionedResolver.setText(bytes dnsEncodedName,string key,string value)`, `setData(bytes,string,bytes)`, `setAddress(bytes,uint256 coinType,bytes)`. Names are **DNS-encoded bytes, not namehash** (confirmed in the live bytecode). Reads go through UR: viem `getEnsText({name, universalResolverAddress})` works (tested: `nick.eth` resolves).
- Gotcha: `git clone` of contracts-v2 from this container returned a **stale July snapshot** (other addresses, `setText(bytes32,...)`). Trust the docs page, ensjs 5.4.0 and the chain only.

## 3. Enhanced Access Control: precisely (V) [D3][D6][D5]
- Roles are nybbles in a uint256 per `(resource, account)`. Admin role = `role<<128`. At most 15 holders per role per resource. `ROOT_RESOURCE`=0 means the whole contract.
- Resolver roles: `ROLE_SET_ADDRESS 1<<0`, `ROLE_SET_TEXT 1<<4`, `ROLE_SET_DATA 1<<24`, `ROLE_UPGRADE 1<<124`, among others. Text/data resource = `keccak256(key)`.
- Key-scoped grant: `grantSetterRoles(bytes setterCalldata, address)`. Encode `setText(anyName, "eth.bellwether.harm-rate", "")`; only the selector and key are read. **`grantRoles()` reverts (`EACCannotGrantRoles`).** Revoke with `revokeRoles(keccak256(key), ROLE_SET_TEXT, acct)`.
- **There is no per-name scoping on a resolver.** A key-scoped grant covers that key on every name the resolver instance serves. The resolver instance is the trust boundary.
- Registry roles per name: `ROLE_SET_RESOLVER 1<<24`, `ROLE_SET_SUBREGISTRY 1<<20`, `ROLE_UNREGISTER 1<<12`, `ROLE_CAN_TRANSFER_ADMIN`.
- **Answer:** yes, a contract can be the only writer of chosen keys on a name someone else owns, but only if **Bellwether controls that name's resolver instance and the seller lacks `ROLE_SET_RESOLVER`**. If the seller is admin of its own resolver, it can revoke us or repoint the name, and the record gets scrubbed.
- Design: one PermissionedResolver proxy per seller. Bellwether is admin. The writer gets `ROLE_SET_TEXT` on the `eth.bellwether.*` keys. The seller gets `ROLE_SET_TEXT` on `agent-context`/`agent-endpoint[*]`/`description`. Register the subname with owner=seller and a roleBitmap without SET_RESOLVER/UNREGISTER. Side effect: plain `safeTransferFrom` reverts with multiple assignees (`unsafeTransfer` exists) [D5].

## 4. ENSIP specs (V, all Draft) [D7]
- **25**: text key `agent-registration[<ERC-7930 registry>][<agentId>]`, value non-empty (`"1"`). For the Sepolia 8004 IdentityRegistry `0x8004A818…BD9e` (code present, `name()`="AgentIdentity"): `agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][<id>]`. This needs a real 8004 agentId per seller, which is currently a "stretch" item.
- **26**: `agent-context` (free text/MD/JSON, via `text()`) and `agent-endpoint[<protocol>]` = URL. Defined protocols: `mcp`, `a2a`, `web`; others "MAY". Use `agent-endpoint[web]` and `agent-endpoint[x402]`. Bellwether's own keys are not ENSIP-26.
- ENSIP-5: service keys must be **reverse-dot of a namespace you own** → `eth.bellwether.harm-rate`, not `bellwether.harmRate`.
- **28**: **data** records (`setData`). `accounts[<chainId>]` = abi-encoded addresses. `accounts[<chainId>][<0xlower>]` = `abi.encode(uint256 expiresAt, bytes sig)` over EIP-712 `Consent{bytes32 node,uint256 accountChainId,address account,uint256 expiresAt}`, domain name "ENS Name Owned Accounts" v1. Fit: name lists the seller's response-signing key on 421614, and that key signs consent. Optional.
- **31**: **data** record `payment-preference` = concatenated ERC-7930 addresses. No JSON, **no payee field**, non-exclusive. USDC on Arb Sepolia: `0x0001000003066eee1475faf114eafb1bdbe2f0316df893fd58ce46aa4d`. **Payee = the address record**: `setAddress(name, 0x80000000|421614 = 2148905262, vault)` (ENSIP-11 coinType; U for 421614 support in viem).

## 5. Cross-chain write (Arb Sepolia → Eth Sepolia)
- An Arbitrum contract cannot call Sepolia directly. The native route is `ArbSys.sendTxToL1` → `Outbox.executeTransaction` after the assertion is confirmed. `confirmPeriodBlocks`=20 on the Arb Sepolia rollup `0xd808…81C8` (V). In practice the latency depends on assertion cadence, roughly an hour or more (U), and someone still has to execute the message on L1.
- CCIP-Read alternative (a resolver proving vault storage via Unruggable gateway) replaces EAC and depends on gateway support (U). [D8]
- **Recommend:** a disclosed keeper on Sepolia. A tiny `BellwetherENSWriter` holds the key-scoped roles, is callable only by the keeper, and enforces monotonic counters (`cases-ruled` can't decrease). Every write includes `eth.bellwether.source` = vault (7930) + Arbiscan tx of the `rule`/`distribute`, so anyone can recompute it. Native L2→L1 is the roadmap slide.
- **Plan change:** the Arbitrum vault **cannot read ENS**. Risk-based audit rate and holdback must use the vault's own Arbitrum state. ENS is the public mirror that buyers read.

## 6. "No hard-coded values" (U: the agenticmarkets prize page fetch failed; wording from prizes.md and the ETHGlobal NY 2026 ENS page [D9])
- The buyer SDK resolves each seller name live: payee = ENS addr, accepted asset = `payment-preference`, harm rate = text record. It refuses if x402 `payTo` ≠ ENS addr.
- Discover sellers from UserRegistry events, not an array. The dashboard reads records through UR. No literal harm rates or addresses in the UI or agents. ENS contract addresses come from ensjs/viem chain config.

## 7. perjury (ETHOnline 2026) [D10] (V from README only)
- ENSv2 Sepolia, `perjury.eth` + 5 agent subnames, `PerjuryResolver` (Permissioned). "ENS records writable only by the tribunal, scoped to a single field". The owner gets `EACUnauthorizedAccountRoles`. Standing is an integer (1→2, −3 ineligible). Chainlink CRE "TEE" verdicts. No ENSIPs are named.
- **So "registry-only, key-scoped reputation records" is already done.** Don't pitch it as novel. Differentiate on: a court-measured rate with a 95% CI from random sampling, with money already refunded; standard ENSIP-25/26/31 records; and ENS driving payment routing (payTo + asset + harm-rate gate before x402 payment).

Sources: [D1] https://docs.ens.domains/learn/deployments/ · [D2] https://github.com/ensdomains/contracts-v2/pull/460 · [D3] https://docs.ens.domains/ensv2/enhanced-access-control/ · [D4] https://github.com/ensdomains/ens-cli/pull/16 , https://www.npmjs.com/package/@ensdomains/ensjs · [D5] https://docs.ens.domains/ensv2/permissioned-registry/ , https://www.ens.domains/blog/post/exploring-subnames-ensv2 , https://github.com/ensdomains/ensjs/pull/380 · [D6] https://docs.ens.domains/ensv2/permissioned-resolver/ · [D7] https://docs.ens.domains/ensip/25 , /26 , /28 , /31 , /5 · [D8] https://docs.ens.domains/resolvers/ccip-read · [D9] https://ethglobal.vercel.app/events/newyork2026/prizes/ens · [D10] https://github.com/krishnan74/perjury
