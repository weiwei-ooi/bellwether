# Uniswap v4 refunds taken in ETH: the live run

Run on 4 Dec 2026, about 02:00-02:07 UTC, on Arbitrum Sepolia (421614), plus the ENS part on Sepolia (11155111). Spec: [docs/spec/uniswap-refunds.md](spec/uniswap-refunds.md). Scripts: [packages/uniswap](../packages/uniswap/README.md). The machine-readable record of every tx is [packages/uniswap/state/arbitrumSepolia.json](../packages/uniswap/state/arbitrumSepolia.json) (`steps`, `pool`, `conversions`, `ensWatchdog`, `budget`).

The refunds being converted are vault A's class C epoch 1 refunds (cases 235-239), which the vault paid in USDC before this run. The conversion is a second step that happened after the refund was paid. The vault was not touched. Each refund to convert got one gasless EIP-3009 authorization signed with its buyer's own key, 11 in all (five of them with the watchdog's key, one per refund; the watchdog agent itself did not sign them). The signing was done by a script, because the operator holds these demo wallets (see Notes). The relayer key (`REFUNDER`, gas only) paid all conversion gas.

## Contracts and pool

| what | address / id |
|---|---|
| `BellwetherRefundConverter` (8,450 bytes, no owner) | [`0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3`](https://sepolia.arbiscan.io/address/0x79FFDb72edbD1717A254Af81E09530c5Cc81bEf3) |
| our pool: USDC/WETH9, fee 100, tick spacing 1, no hooks | id `0xad7714fb85b22f044a9fbea23fffdd69c3849797ee01777f0553211388bc7754` |
| LP position | NFT 855 on the PositionManager, owner the deployer `0x4f24…ADb9`, range [202,055, 202,555], 0.001 WETH, L = 1,619,171,212,110, 0 USDC paid |
| relayer (`REFUNDER`) | [`0xD5472d9036f486B2e436D27DbEe8dECF5Ec4f026`](https://sepolia.arbiscan.io/address/0xD5472d9036f486B2e436D27DbEe8dECF5Ec4f026) |
| vault A (class C) | [`0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179`](https://sepolia.arbiscan.io/address/0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179) |
| `watchdog.bellwether.eth` resolver (Sepolia) | [`0x71094442a6A50CaE20eDF597170562194a5ea425`](https://sepolia.etherscan.io/address/0x71094442a6A50CaE20eDF597170562194a5ea425) |

## Setup transactions (deployer)

The pool was still uninitialized (StateView `getSlot0` = 0) when the run started, so it was created and seeded as the spec describes. Chainlink ETH/USD (`0xd30e…5165`) read 1,597.90 (round 18446744073711037748, 21 s old, block 334,842,324). The pool was initialized at exactly that price (sqrtPriceX96 1982003708755627530465273089884160, tick 202,555).

| step | tx | gas |
|---|---|---|
| converter deploy | [0xccfbde0e…a538c](https://sepolia.arbiscan.io/tx/0xccfbde0e0023d008f5cacf69edd80ad6dafe451e529b79f5c29ea0b1bbfa538c) | 2,077,565 |
| relayer funding, 0.0003 ETH | [0x50b8bb39…1e56c](https://sepolia.arbiscan.io/tx/0x50b8bb39323f1a345f3a940d7ad53e57d81b802296e76f6f8b8fdb7123c1e56c) | 25,279 |
| `PoolManager.initialize` at Chainlink 1,597.90 | [0x80887081…ed3b5a](https://sepolia.arbiscan.io/tx/0x80887081f7429584f9e384a26e4d6834790c2b6ebc15d3013b35bc9978ed3b5a) | 62,333 |
| WETH9 deposit 0.001 | [0xbf3fc0e5…84257](https://sepolia.arbiscan.io/tx/0xbf3fc0e5f26e7f11336f91c3f746ab9b6ebd28b451b20d101031770b19584257) | 62,507 |
| WETH9 approve Permit2 (exactly 0.001) | [0xed810b3a…a0fa1](https://sepolia.arbiscan.io/tx/0xed810b3ac23932248afbc1a96f7a201679b0505b32842f8e26f5f1f3486a0fa1) | 59,964 |
| Permit2 approve PositionManager (exactly 0.001, 1 h) | [0x95d3da58…bc8e0](https://sepolia.arbiscan.io/tx/0x95d3da58c9956d12324c977d103ab83cf92f9d27569595f60428e4b0ff4bc8e0) | 56,396 |
| `modifyLiquidities(MINT_POSITION, SETTLE_PAIR)`, LP NFT 855 | [0x64f1fa20…4fb90](https://sepolia.arbiscan.io/tx/0x64f1fa20c898171194690c99d94f073173ff0aacf736c0d53b511e9b86f4fb90) | 367,384 |

## ENS: watchdog.bellwether.eth (Sepolia, deployer)

The watchdog's name has its own PermissionedResolver. The records hold an ENSIP-11 address for 421614 set to the watchdog wallet `0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95`, an ENSIP-31 `payment-preference` of `[ETH@421614, USDC@421614]`, and a description. The watchdog key also holds the setter role for its own preference. Read back through the Universal Resolver, the preference decodes as `eth`. The signer then took the watchdog's preference from this name, reported as `ens:watchdog.bellwether.eth` in the conversion table.

| step | tx | gas |
|---|---|---|
| PermissionedResolver for the name | [0xaced482f…6a53](https://sepolia.etherscan.io/tx/0xaced482f123b82df3ed56acf67181e470172fc2d83c56c87ad5658974a4e6a53) | 791,370 |
| watchdog's setter role for `payment-preference` | [0xeb97be3a…67288](https://sepolia.etherscan.io/tx/0xeb97be3aa56860ae9017c8f824822017b9f33c7f157e8a285dc0ba1f8cf67288) | 258,408 |
| subname `watchdog` (owner the watchdog, no registry roles) | [0x32ab9b2e…0f56](https://sepolia.etherscan.io/tx/0x32ab9b2ea4a630fcc74700085c7ec4cc53ec89ed62fe42182f1aaba398fb0f56) | 385,280 |
| records (address, ENSIP-31 preference, description) | [0x2497239f…f575](https://sepolia.etherscan.io/tx/0x2497239f6abd1a5b0234f9579feb56f3f33c9c3992f3e5ec1a123a951050f575) | 1,510,159 |

Total 2,945,217 gas, about 3.75e-9 ETH at Sepolia's gas price at the time (about 1,260 wei per gas). This is more gas than the fork rehearsal measured (763,149) for the same script. The cause was not investigated, and the cost is negligible either way.

## Conversions (relayer)

Each `convertBatch` was first simulated with 30M gas. It was then simulated again at the exact gas limit it was sent with, which gave the same outcome, and Arbitrum's L1 poster gas from NodeInterface was added to that limit.

| tx | orders | gas used (limit) | relayer cost |
|---|---|---|---|
| [0x3db69b82…e12c8](https://sepolia.arbiscan.io/tx/0x3db69b82b9ea05e5161ad42cfa6a18e7b636d2b989d672f4bda22006de4e12c8): a single-order live rehearsal (HD 3000), per spec §7.5 | 1 converted | 349,500 (676,674; L1 estimate 17,783) | 7.02e12 wei |
| [0x54e4b505…162bcc](https://sepolia.arbiscan.io/tx/0x54e4b50550abd0ec426354197e09537ecd523f5e8171b5d540f88f4f68162bcc): HD 3001-3004 and the watchdog's 5 refunds | 9 converted | 1,630,281 (3,536,859; L1 estimate 57,906) | 3.27e13 wei |
| [0xae330cee…a8298](https://sepolia.arbiscan.io/tx/0xae330ceebb0a6ff87e2128962d05696eacb8b2e0f8cf2ab119c45ff59a8a8298): HD 3005 with an unreachable `minOut` (1e18 wei), the fallback demo | 1 fell back | 176,712 (676,758; L1 estimate 17,839) | 3.53e12 wei |

In order, a conversion's logs are: USDC `AuthorizationUsed`, the USDC transfer from the buyer to the converter, the PoolManager `Swap` on pool `0xad77…7754`, the USDC settle transfer to the PoolManager, the WETH `take` transfer to the converter, a WETH `Transfer` to `0x0` (the unwrap: WETH on Arbitrum Sepolia is the bridged aeWETH, which burns and emits no WETH9-style `Withdrawal`), and `RefundConverted`. The fallback's logs are `AuthorizationUsed`, USDC from the buyer to the converter, USDC from the converter back to the buyer, and `ConversionFellBack`. All of this happens in one transaction.

### Per order: effective price against Chainlink

Every refund is 16,000 (0.016 USDC). The "sale" column gives the vault's sale index, which is 0-based, followed by the sale number the dashboard shows, which is 1-based (vault index 60 is the dashboard's sale 61). "Chainlink" is ETH/USD read at the conversion's block, which was 1,596.81 for all three relays. The pool was seeded at 1,597.90 two minutes earlier, so the feed had moved down about 7 bps since the seed. "bps" means how much worse for the buyer the effective price was than Chainlink. `minOut` is the v4 Quoter's quote minus 1%, signed by the buyer.

| buyer (HD index / name) | wallet | sale: vault index (dashboard #) | preference from | ETH received (wei) | effective USDC/ETH | vs Chainlink | Quoter quote (wei) |
|---|---|---|---|---|---|---|---|
| HD 3000 | `0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447` | 0 (#1) | `config/refund-prefs.json` | 10,008,533,109,662 | 1,598.64 | 11.4 bps | 10,008,533,109,662 |
| HD 3001 | `0x3880737fF6D434196FBa120ECdea7Dd306a5DEc5` | 1 (#2) | config | 10,003,588,127,272 | 1,599.43 | 16.3 bps | 10,003,588,127,272 |
| HD 3002 | `0xee6D7878f44E74Fe2759b25D4F720d854e16Afb8` | 4 (#5) | config | 9,998,646,808,778 | 1,600.22 | 21.3 bps | 9,998,646,808,779 |
| HD 3003 | `0x93E49B18217AfC878e246554a14BC3C4580CE822` | 6 (#7) | config | 9,993,709,150,561 | 1,601.01 | 26.2 bps | 9,994,333,681,214 |
| HD 3004 | `0xfD462B6b5a8a2Db57A9bdd02c154A3c735dF13ed` | 2 (#3) | config | 9,988,775,149,006 | 1,601.80 | 31.1 bps | 9,988,774,840,707 |
| watchdog.bellwether.eth | `0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95` | 60 (#61) | ENSIP-31 on its ENS name | 9,983,844,800,503 | 1,602.59 | 36.0 bps | 9,984,468,406,695 |
| watchdog | same | 61 (#62) | ENS | 9,978,918,101,448 | 1,603.38 | 41.0 bps | 9,978,917,485,762 |
| watchdog | same | 62 (#63) | ENS | 9,973,995,048,239 | 1,604.17 | 45.9 bps | 9,973,994,433,008 |
| watchdog | same | 63 (#64) | ENS | 9,969,075,637,280 | 1,604.96 | 50.8 bps | 9,969,698,013,902 |
| watchdog | same | 64 (#65) | ENS | 9,964,159,864,978 | 1,605.76 | 55.7 bps | 9,964,158,943,497 |
| HD 3005 (fallback demo) | `0xC148fc0Fc50AcDCd1F848326521D1c7086Bb5D31` | 5 (#6) | `--asset eth --min-out-override 1e18` | 0: `ConversionFellBack`, reason `PriceLimitAlreadyExceeded`, 0.016 USDC returned | n/a | n/a | 9,959,247,727,748 |

Against the seed price (Chainlink 1,597.90), the first order was 4.6 bps worse. Each 0.016 USDC swap moves this thin pool (0.001 WETH over 500 ticks) by about 5 bps, so the tenth order in a row was about 50 bps worse. That is well inside the signer's 5% guard and each order's 1% `minOut`. The Quoter matched the executed output exactly for the first two orders. For the later orders the signer quotes each order at the margin of the batch, and those quotes matched the executed output to within 0.007%.

### Balances before and after (read on chain)

| wallet | before | after |
|---|---|---|
| HD 3000-3004 | 0.016 USDC, 0 ETH each | 0 USDC, about 9.99e12-1.0009e13 wei ETH each (table above). None of them ever paid gas |
| watchdog | 0.080 USDC, 21,007,980,000,000 wei | 0 USDC, 70,877,973,452,448 wei (+49,869,993,452,448 wei, the sum of its five outputs) |
| HD 3005 | 0.016 USDC, 0 ETH | 0.016 USDC, 0 ETH (the fallback returned it in the same tx) |
| converter | n/a | 0 USDC, 0 WETH, 0 ETH |
| pool | uninitialized | tick 202,505 (50 ticks into the seeded range), liquidity 1,619,171,212,110 |

When the signer was run again for HD 3000-3005 and the watchdog, the 10 converted sales read `skip:already` and HD 3005 read `keep` (its configured preference is USDC).

## ETH spent

| account | chain | before | after | spent |
|---|---|---|---|---|
| deployer `0x4f24…ADb9` | Arbitrum Sepolia | 0.014621988043792 | **0.013267757488782** | 0.001354230555010: 0.001 wrapped into the LP position (recoverable with `decreaseLiquidity`), 0.0003 to the relayer, 0.00005423055501 gas |
| relayer `0xD547…f026` | Arbitrum Sepolia | 0.0003 (funded) | 0.00025678698057 | 0.00004321301943 gas for 3 relays |
| deployer | Sepolia | 0.044999996572150993 | 0.044999992817583666 | 0.000000003754567327 gas |

Gas actually burned on Arbitrum Sepolia: 0.0000974 ETH (deployer and relayer together). The deployer stays 0.00427 ETH above the 0.009 ETH reserve kept back for class D (run on Sat 5 Dec).

## Notes

- This run converted refunds that the vault had already paid in USDC. `distribute` does not swap, by design (spec §2.1).
- The demo buyers are HD wallets that the operator holds, so "the buyer signs" was done by a script with each buyer's own key. The relayer never held a buyer key.
- Signed orders (`packages/uniswap/state/orders/`) are not committed. They are bearer authorizations until they expire, one hour after signing. All 11 have now been used.
