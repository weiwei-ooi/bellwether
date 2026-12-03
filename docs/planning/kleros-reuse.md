# What to reuse: Kleros repos and testnet addresses

Read from the repos' default branches on 2 Dec 2026 (`kleros-v2/contracts/deployments/*`, `config/courts.v2.*.json`, and the READMEs). The container could not reach an Arbitrum Sepolia RPC, so **re-check on-chain at T+0** (commands in `day1-dispute-checklist.md`).

All addresses are **Arbitrum Sepolia (chain 421614)** unless noted.

## Kleros v2 testnet (the real court, use for showcase disputes)

| Contract | Address |
|---|---|
| KlerosCore | `0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479` |
| DisputeResolver (permissionless arbitrable, no callback) | `0xed31bEE8b1F7cE89E93033C0d3B2ccF4cEb27652` |
| DisputeTemplateRegistry | `0xe763d31Cb096B4bc7294012B78FC7F148324ebcb` |
| DisputeKitClassic | `0x0c38f115D001d3b5bBec5e8D44f78C7B61A27D94` |
| SortitionModule | `0xbAA5068F0bD1417046250A3eDe2B1F27e31383BD` |
| EvidenceModule | `0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397` |
| PolicyRegistry | `0x2668c46A14af8997417138B064ca1bEB70769585` |
| PNK (testnet) | `0x34B944D42cAcfC8266955D07A80181D2054aa225` |
| PNKFaucet | `0x9f6ffc13B685A68ae359fCA128dfE776458Df464` |
| WETH / WETHFaucet | `0xAEE953CC26DbDeA52beBE3F97f281981f2B9d511` / `0x922B84134e41BC5c9EDE7D5EFCE22Ba3D0e71835` |
| Kleros' ChainlinkRNG (consumer-locked, can't borrow) | `0xAd5cCc93429e3A977c273cEeD106Ef16A69EAf79` |
| Chainlink VRF v2.5 coordinator (use for our own subscription) | `0x5CE8D5A2BC84beb22a398CCA51996F7930313D61` |

Court UI: https://v2-testnet.kleros.builders/#/cases/<id>/overview

**Court 8, Agentic Commerce Court (testnet), checked ON-CHAIN on 2 Dec 2026:** `getTimesPerPeriod(8)` = evidence 900 s, commit 2,700 s, vote 1,800 s, **appeal 2,700 s (45 min)**. `arbitrationCost(court 8, 3 jurors)` = **0.00081 ETH**. minStake 11,000 PNK; hidden votes. The repo config still says appeal = 129,600 s (36 h); the live chain was changed since. Recent cases **221, 222, 224 were ruled 1.1–1.3 h after creation** (the AI juror votes straight away, and the evidence/commit/vote periods end early once everyone has voted; the appeal period still runs). SortitionModule: minStakingTime 1,800 s, maxDrawingTime 1,800 s. **So a real court-8 ruling takes roughly 1.5–4 h, not 38 h.** Still file the showcase cases in the first hours: if the AI juror is offline, drawing stalls, and that's the risk to watch.

**Court 1, General Court (testnet):** periods 43,200 s each (12 h), too slow.

## Kleros v2 devnet (fast rehearsals, ~25 min end to end)

| Contract | Address |
|---|---|
| KlerosCore | `0x244e65F833Be5Ab13c20a00EBc40940BD3514d4C` |
| DisputeResolver | `0xe471Cf6b559b031fe785ce74e48BBa8e7728841D` |
| DisputeTemplateRegistry | `0xb34F68A2407E283c9e158a6c4D7888eCE6eDA24a` |
| DisputeKitClassic | `0x109C193ceD10bdC09b60A1D9A547726fc8271979` |
| SortitionModule | `0xEA3D4a542c7b627f0f8644aE52C179E8908739b7` |
| EvidenceModule | `0x2242cE6Ca0F101979FD658B3a04Bf67966Ccc95f` |
| PNKFaucet | `0x7EFE468003Ad6A858b5350CDE0A67bBED58739dD` |

**Use the General Court (id 1) on devnet**: periods 120/240/240/600 s, minStake 1.5 PNK. Devnet's court 8 ("Commerce Court") has multi-day periods, so avoid it. We must run **our own staked juror** on devnet.

## Instant fallback

`KlerosCoreRuler` (manual / automatic-preset / random rulings) is in `kleros-v2/contracts/src/arbitration/devtools/KlerosCoreRuler.sol`. Kleros only deployed it on Arbitrum One (`0xc0169e0B19aE02ac4fADD689260CF038726DFE13`), so **we deploy our own copy on Arbitrum Sepolia** (or a 60-line MockArbitrator). Labelled "fast-forward" on stage.

## Payments

| Thing | Address / note |
|---|---|
| Circle testnet USDC (EIP-3009) | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` |
| kleros-x402 AuthCaptureEscrow (their deployment) | `0x3e1e17725899ce96AF5C95b9f95a9c74588cf622` |
| kleros-x402 ERC3009PaymentCollector | `0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3` |
| kleros-x402 KlerosCaptureAuthorizer | `0x6B4E7055e0aDdB5F31A39b5f2719da843b1Bc4c9` |
| kleros-8183 escrow / KlerosEvaluator | `0x3745128DcE892cD86B926E7F3f1cE50C5Fa2F736` / `0xDfa9E40FcBf4f37aa09996eAF39962742299B7Bc` |

## ERC-8004 (Ethereum Sepolia, chain 11155111, not Arbitrum)

| Contract | Address |
|---|---|
| IdentityRegistry | `0x8004A818BFB912233c491871b3d84c89A494BD9e` |
| ReputationRegistry | `0x8004B663056A597Dffe9eCcC1965A193B7388713` |
| KlerosReputationRouter | `0xc770c4F43f84c9e010aE0Ade51be914372B7Cc02` |
| Verified Agents PGTCR list | `0x3162df9669affa8b6b6ff2147afa052249f00447` |

Stretch only: a keeper script posting r̂ as 8004 feedback on Sepolia. Not on the critical path.

## Repos and what we take from each

| Repo | Take | Don't take |
|---|---|---|
| `kleros/kleros-v2` | `IArbitrableV2`, `IArbitratorV2`, `IDisputeTemplateRegistry` interfaces; `KlerosCoreRuler.sol` to self-deploy; deployment JSONs for ABIs | Anything else (it's huge) |
| `kleros/kleros-x402` | Template + data-mapping + policy **format** (`template/`), the `getCaseData` struct pattern, the facilitator/merchant demo layout, lessons (case 192 refused because the AI juror failed to read the template) | The auth-capture operator itself (different mechanism) |
| `kleros/kleros-8183` | `KlerosEvaluator` as the ~40-line IArbitrableV2 reference; "non-disclosure = reject" policy wording; `registerDeliverable` idea | The 8183 escrow |
| `fortuvp/kleros-x402-kit` | Buyer/merchant guide ideas, ERC-8004 review pattern | Its contracts (a competing design) |
| `kleros/kleros-disputant-cli` | Evidence JSON shape and `EvidenceModule.submitEvidence` call (works on `arbitrum-sepolia-testnet`) | Its DisputeResolver path: our vault creates disputes itself so `rule()` calls back |
| `kleros/juror-cli` | Salt-derivation idea for commit/reveal | The tool itself: **Arbitrum One only (chain 42161)**, so our devnet juror bot reimplements `castCommit`/`castVote` |
| `kleros/kleros-skills` | `kleros-create-dispute` + `kleros-ipfs-upload` skills: install in the build session so agents know Kleros conventions | |
| `kleros/reputation-oracle` | ERC-8004 addresses above | |
| `@kleros/agentkit` | Repo didn't clone publicly; optional | |

## Credit (good for internal marketing and honesty)
- kleros-x402: Diogo. kleros-x402-kit: Fortunato. Class-action idea floated internally by Fortunato and Federico. Put a "Built on" section in the README.
