# Uniswap + Tachi: research note (prep day, 2 Dec 2026)

Scope: prizes.md rows Uniswap and Tachi, architecture.md §6b. No code written. V = VERIFIED (on-chain / package code / official docs), U = UNVERIFIED. On-chain checks: Arbitrum Sepolia block 334,432,388.

## 1. Uniswap on Arbitrum Sepolia (421614)

**Addresses (V: in official docs [1][2] AND bytecode present on-chain):**
| Contract | Address |
|---|---|
| v4 PoolManager | `0xFB3e0C6F74eB1a21CC1Da29aeC80D2Dfe6C9a317` |
| v4 PositionManager | `0xAc631556d3d4019C95769033B5E719dD77124BAc` (its `poolManager()`/`permit2()` match, V) |
| v4 Universal Router | `0xefd1d4bd4cf1e86da286bb4cb1b8bced9c10ba47` |
| v4 Quoter / StateView | `0x421A00F1d80D41a8904Ba6079A92A848696f331E` / `0x9d467fa9062b6e9b1a46e26007ad82db116c67cb` |
| v4 PoolSwapTest / PoolModifyLiquidityTest | `0xf3a39c86dbd13c45365e57fb90fe413371f65af8` / `0x9a8ca723f5dccb7926d00b71dec55c2fea1f50f7` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| v3 Factory / SwapRouter02 / QuoterV2 | `0x248AB79Bbb9bC29bB72f7Cd42F17e054Fc40188e` / `0x101F443B4d1b059569D643917553c771E1b9663E` / `0x2779a0CC1c3e0E44D2542EC3e79e3864Ae93Ef0B` |
| v3 NonfungiblePositionManager | `0x6b2937Bde17889EDCf8fbD8dE31C3C2a70Bc4d65` |
| older Universal Router (v3 docs) | `0x4A7b5Da61326A6379179b40d00F57E5bbDC962c2` |
| **WETH9 (Uniswap's)** | `0x980B62Da83eFf3D4576C647993b0c1D7faf17c73` |

Gotcha (V): Kleros' testnet WETH `0xAEE9…d511` is a **different token**; no v3 pool pairs it with Circle USDC (`getPool` = 0 at all 4 fees). Use WETH9 above.

**Liquidity for Circle USDC `0x75fa…AA4d` (V, on-chain):**
- **v4: none usable.** Hookless USDC/ETH and USDC/WETH9 pools at fees 100/500/3000/10000 (standard tick spacings) have `getLiquidity = 0`; USDC/ETH 0.05% is initialized (~2,070 USDC/ETH) but empty. Hooked or odd-spacing pools not scanned (getLogs range limits). **We must create and seed our own v4 pool.**
- **v3: yes.** USDC/WETH9 0.3% pool `0x66EEAB70aC52459Dd74C6AD50D578Ef76a441bbf` holds 11,333 USDC + 0.92 WETH, in range. QuoterV2: 0.006 USDC → 1.18e-7 WETH, gas ~89k. Price is off-market (~50,800 USDC/WETH) and anyone can move it. 1% pool `0x3eCe…9868` also has some.

**Packages (V, npm):** `@uniswap/v4-core 1.0.2` (PoolManager `pragma 0.8.26`, `evm_version = cancun`), `@uniswap/v4-periphery 1.0.3`, `@uniswap/universal-router 2.1.0`, `@uniswap/v4-sdk 2.4.7`. Use solc 0.8.26 + cancun for the whole Foundry project (also needed for Tachi, §2).

**Simplest swap from the vault (recommended): direct v4 unlock callback, no router/Permit2.** A small `RefundSwapper` (or the vault) implements `IUnlockCallback.unlockCallback(bytes)`: `poolManager.unlock(data)` → in callback `swap(key, SwapParams{zeroForOne, amountSpecified: -int256(amountIn) /*exact in*/, sqrtPriceLimitX96}, "")` → pay input: `sync(USDC)`, `USDC.transfer(poolManager, amountIn)`, `settle()` → `take(WETH9, recipient, out)`. Signatures V from v4-core 1.0.2 (`SwapParams` lives in `types/PoolOperation.sol`). ~40 lines.
Alternative (V constants): Universal Router `execute` with command `V4_SWAP = 0x10`, actions `SWAP_EXACT_IN_SINGLE 0x06`, `SETTLE_ALL 0x0c`, `TAKE_ALL 0x0f`; needs `USDC.approve(Permit2)` + `Permit2.approve(USDC, UR, amt, exp)`. More encoding, more ways to fail. Fallback: v3 `SwapRouter02.exactInputSingle({tokenIn, tokenOut, fee, recipient, amountIn, amountOutMinimum, sqrtPriceLimitX96})` (no deadline field) against the existing 0.3% pool: works today with zero seeding.

**Design gotchas:**
- Don't swap per buyer inside `distribute` (~90–130k gas each × 150). Sum the refunds of WETH-preferring buyers, **one swap per batch**, split the output pro rata.
- Wrap the swap in try/catch and **fall back to paying USDC**: a drained or moved testnet pool must never block refunds.
- `amountOutMinimum` from a keeper-supplied Quoter result; a 0 min is acceptable only on testnet and should be said out loud.
- ENSIP-31 preference lives on **Sepolia L1**, vault on Arbitrum Sepolia: the contract can't read it. The keeper resolves it and passes `preferredAsset[]`, or buyers set it in the vault. U: is a keeper-supplied preference good enough for the ENS judges; say so in README.
- Seeding: PositionManager `modifyLiquidities` (MINT_POSITION + SETTLE_PAIR) or the simpler `PoolModifyLiquidityTest`. Needs Circle faucet USDC (limits U, check https://faucet.circle.com) + Arbitrum Sepolia ETH; ~10 USDC + matching WETH9 is plenty for cent-sized refunds.

**Prize requirements (V from the Tokyo 2026 Uniswap prize page [3]; agenticmarkets page could not be fetched this session, prizes.md says the same):** public open-source repo, **`FEEDBACK.md`** in the repo, **completed Uniswap Developer Feedback Form https://developers.uniswap.org/hackathon-feedback linking to FEEDBACK.md** (form is the hard requirement; FEEDBACK.md alone doesn't qualify [4]), README pointing to exact contracts and lines. Use a commit-pinned permalink [4]. Form = **[WW] task** (~20 min, human-only).

## 2. Tachi (Bitcoin Signet EVM)

**Facts (V from docs [5][6] and `@tachibtc/tachi-sdk-ts@0.3.0` dist on npm, Node ≥22):**
- Chain id `0x54434849` = **1413695561** ("TCHI"); `EVM_CHAIN_ID` in SDK; use in EIP-712 domains.
- RPC: `https://rpc-signet.tachibtc.com` (Tachi daemon/CometBFT routes, **not eth_* JSON-RPC**). Explorer: `https://signet.tachibtcscan.com`.
- EVM: **Cancun** (PUSH0, MCOPY, transient storage). Solidity ≥0.8.30 defaults to Prague → set `evm_version = "cancun"`.
- Gas paid in **sats from your VTXOs**: fee = gasLimit × gasPrice / 1000 sats, gasPrice in millisats/gas, min 1. Measured: ERC-20 deploy 614,571 gas = 615 sats; transfer 53 sats.
- Hard limits: **max 1,000,000 gas per tx**, init code ≤ 49,152 bytes, **no native value** (balances 0; any tx with value fails). Reverted txs still charge gas and burn the nonce.
- Signing: BIP-340 Schnorr over secp256k1; EVM address = standard address of the same key (`evmAddressFromPubKey`).
- Deploy/call: `buildDeployTx` / `buildCallTx({inputs, outputs, pubKey, nonce, gasLimit, gasPrice, initCode|to+data})` → `signEVMTx` → `client.sendEvmTx` → poll `getEvmReceipt`. Reads via `evmCall` (~60 req/min/IP). Docs list `getEvmLogs`, but the 0.3.0 `.d.ts` has no logs method (V by grep); receipts include logs.
- **Foundry: compile yes, deploy no.** `forge build` (cancun) works; `forge create/script --broadcast` and viem wallet clients can't talk to it. Deploy with a ~60-line SDK script.
- Funding: needs Signet BTC → `depositToVault` (Taurus Vault, 5-of-7 KDHT, 1008-block exit) → VTXO commit. **No faucet documented** (U: public signet faucets such as signetfaucet.com; U: whether Tachi uses the default public signet; `tb1p` addresses suggest yes).
- **x402: no facilitator on Tachi** found (docs and search, U-negative). No test ERC-20 published; deploy our own. Tachi has native "payment requests" (BTC VTXO, not EVM).
- **Container can't reach `rpc-signet.tachibtc.com` or the explorer** (agent proxy 403, V). Needs allowlisting or running from Wei Wei's machine.

**Minimal E2E flow (what judges would see):** (1) deploy `TestUSD` (ERC-20 + EIP-3009, domain chainId 1413695561) and a **slim** `BellwetherTachiVault` (< 1M gas deploy, so not the full vault) with a zero-fee `MockArbitrator`/relayer as arbitrator; (2) buyer signs `transferWithAuthorization`, our custom settle script submits via SDK (x402-shaped HTTP 402 from the seller, but not stock `@x402/evm` settlement); (3) relayer posts the court-8 ruling from Arbitrum; (4) `distribute` refunds TestUSD; (5) link tachibtcscan txs. Fits their "ERC-8183-style escrow with designated evaluator" idea.

**Verdict: not worth a blind 4 h; worth it only after a 45-min preflight.** Realistic cost 5–7 h (SDK deploy path, VTXO funding, gas cap forcing a separate slim contract, no stock x402). Pot $1,750 over 3 places, likely few entrants. Plan change: (a) before T+0 or Fri, **[WW] gets signet sats + we get the host allowlisted**, deploy a Counter via SDK = go/no-go; (b) build a slim Tachi variant, not a port; (c) keep it first on the cut list.

## Sources
[1] https://developers.uniswap.org/docs/protocols/v4/deployments.md
[2] https://developers.uniswap.org/docs/protocols/v3/deployments/v3-arbitrum-deployments.md
[3] https://ethglobal.com/events/tokyo2026/prizes/uniswap-foundation
[4] https://github.com/0xHelico/helico/issues/16
[5] https://docs.tachibtc.com/evm · https://docs.tachibtc.com/api-reference · https://docs.tachibtc.com/tutorial · https://docs.tachibtc.com/vtxo-quickstart · https://docs.tachibtc.com/vault/overview
[6] https://registry.npmjs.org/@tachibtc/tachi-sdk-ts/-/tachi-sdk-ts-0.3.0.tgz ; npm `@uniswap/*` versions via `npm view`
Not readable this session: https://ethglobal.com/events/agenticmarkets/prizes
