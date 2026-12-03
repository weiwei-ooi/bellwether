# CRITIC: completeness review (2 Dec 2026, 11:10 UTC)

I read the README, architecture, build-plan, kleros-reuse, prizes, day1-dispute-checklist, submission-checklist and every research/ note. V = verified (on-chain, code or official docs). U = unverified.

## 0. New checks today (V, Arb Sepolia block 334,434,150)
- **Deployer `0x4f24…ADb9`**:
  - Arbitrum Sepolia: **0.048 ETH, not 0.1**, 20 USDC, nonce 0.
  - Eth Sepolia L1: 0.002 ETH.
  - Gas prices: Arbitrum 0.02 gwei; Sepolia close to 0 right now.
- **Court 8**: periods are [900, 2700, 1800, 2700] s. `arbitrationCost(abi.encode(8,3,1))` = 0.00081 ETH. Case 225 was created at 07:31 and ruled 1 at 08:52 UTC today. Cases 222–225 were all filed by `0x4c36…cbA5`.
- **Proxy**:
  - **`kleros-api.netlify.app` is blocked (403, "no rule allows this host").**
  - Pinata API is reachable, but there is no JWT in `secrets/` (only `anthropic.env` and `testnet-deployer.env`).
  - `api.etherscan.io` is reachable, but there is no API key.
  - Sourcify, Blockscout, faucet.circle.com, rpc-signet.tachibtc.com and ethglobal.com are blocked.
  - v2-testnet.kleros.builders, cdn.kleros.link, api.anthropic.com and npm are reachable.
- **`DisputeTemplateRegistry.setDisputeTemplate` has no access control**: it only does `templates++` and emits. Source: kleros-v2 `contracts/src/arbitration/DisputeTemplateRegistry.sol` L72–79.

## 1. Plan changes, ranked
1. **IPFS pinning is blocked (blocks T+3).** README item 4 says Pinata isn't needed and the Kleros endpoint is used, but that host isn't allowlisted. The day-1 checklist says Pinata *is* allowlisted. Before kickoff, Wei Wei either allowlists `kleros-api.netlify.app` or creates a Pinata JWT (kleros-x402 used Pinata). Without either, no policy, agreement or evidence files can be pinned.
2. **Split W1 into v0 (deployed at T+3) and v1 (T+24).** The research adds about 12 vault requirements, and they won't all fit in 2.5 h at 90 % coverage.
   - v0 must have:
     - an immutable arbitrator;
     - the **5-argument `DisputeRequest`** with externalId = core id;
     - our own VRF consumer that stores only the word, with indices drawn in a separate tx;
     - **k+2 drawn indices**, with spares used on refusals;
     - `responseRoot` required before `closeEpoch`;
     - `rule()` that only stores (≤100k gas);
     - permissionless `finalize`;
     - `distribute` with per-sale low-level calls, `owed[]` and a paid bitmap;
     - payment of exactly `arbitrationCost`.
   - Defer to v1: orphans, levy, risk-based p and holdback, lien and waterfall, ENS.
   - Classes A and B run on v0; class D (the video) runs on v1. Say so in `showcase.md`.
3. **Don't register the template in the constructor.** The registry is permissionless, so a script registers it and the vault gets an owner `setTemplateId`, locked at the first dispute. If the smoke case comes back blank or refused, the fix is then one tx instead of a vault redeploy plus a new VRF consumer.
4. **Evidence timing.** The AI juror votes as soon as it's drawn, and the periods end early, so cases rule in about 1.2 h. Everything the juror needs must be in `getCaseData` (response IPFS link, response hash, signer, agreement). Evidence must be submitted by the filing script right after `createDispute`, not by a later keeper loop. When the juror actually reads evidence is U.
5. **Cheat type vs what the juror can do.** mechanism-review §7 asks for *misattributed real* citations, but whether the AI juror fetches external URLs is U. If it can't, expect ruling 0 or "as promised". Pin the relevant source excerpt in each sale's evidence, and have the policy say "judge from the pinned excerpt". This must be decided **before the T+0.5 answer-generation script**: build-plan T+0.5 and day-1 §E still say "fabricated citations".
6. **Audit B can fail by chance.** mechanism-review §4 gives a new name p = 0.5, so the T+5 lottery misses half the time. Use a disclosed demo p = 1 for showcase B, or run it over several small epochs.
7. **Class A can show 0 %.** P(0/5) = 0.17 at a 30 % cheat rate. Raise the class A cheat rate to 40 % (P = 0.08) and keep the Fri 08:00 backup class.
8. **Stagger the filings.** File the smoke case first, then wait until jurors are drawn and **read the justification** (case 192 was refused because the juror couldn't read the template). Then file A, then B. Whether one AI juror can handle 9 or more open cases at once, alongside the other filer, is U.
9. **ETH budget (V 0.048).**
   - Fund the VRF subscription with 0.005–0.01 ETH, not "≥0.05" (vrf-and-kleros §1). A request costs about 1e-5 ETH.
   - About 30 disputes × 0.00081 = 0.024 ETH, and the watchdog's claim bond is k × cost ≈ 0.004 ETH (its wallet needs that ETH).
   - That leaves about 0.015 ETH of headroom. Ask for +0.05 ETH anyway.
10. **USDC budget (V 20).** Each buyer pays exactly $0.02 once (the checklist says 0.02–0.10). Classes A–D plus the Monday class cost about 13 USDC. A 10 USDC v4 pool seed **doesn't fit**. Use the v3 `SwapRouter02` against the existing USDC/WETH9 0.3 % pool (uniswap-tachi §1), or Wei Wei gets more USDC from the Circle faucet (blocked here).
11. **Arbiscan verification needs an Etherscan V2 API key.** Sourcify and Blockscout are blocked. Get a key, or drop "verified" from the T+3 done-criteria.
12. **Doc contradictions to fix:**
    - arch §3.1: drop `requestHash`, key sales by `(from, nonce)` (x402-rail §4); one plain vault per seller, no clones (T6).
    - arch §2: refusals resample from spares, not "excluded, release" (threat A4).
    - arch §6: a keeper writes ENS via `BellwetherENSWriter` on L1, not "only the registry contract" (A3, ens §5); keys `eth.bellwether.*` (ENSIP-5); risk p and holdback read vault state; registry-only records aren't novel (perjury).
    - arch §6b: v4 pools are empty; Kleros WETH ≠ Uniswap WETH9 `0x980B…7c73`. README says Uniswap $5k, prizes.md $3k.
    - VRF: use `@chainlink/contracts@1.5.0` only for `VRFV2PlusClient` and the mock; write our own consumer (threat A1).
    - day-1 §H: PNK faucet gives 10k per wallet, so consolidate 11k into one, wait `minStakingTime` 1,800 s, and disclose that our juror rules on our own cases.
13. **Tachi**: out unless Wei Wei provides Signet sats and allowlists the RPC by Friday (V: the host is blocked, and there's no faucet).

## 2. Open questions only Wei Wei can answer
1. Allowlist `kleros-api.netlify.app`, or create a Pinata JWT? (Needed before T+3.)
2. Top up the deployer by +0.05 Arbitrum Sepolia ETH? Get +20 USDC from faucet.circle.com?
3. Create an Etherscan API key for verification, or skip verification?
4. Is the T+0 scheduled task actually set? (I can't see it from here.)
5. OK to switch the cheat to misattribution with pinned excerpts, and to a disclosed demo p = 1 for audit B?
6. May we ask Kleros who runs AI juror `0x2453…d8C6`, whether it can fetch URLs, and whether it can take about 9 concurrent cases?
7. Tachi in or out? It needs your Signet sats.
8. Still open from the README: prizes, solo or team, ENS name, your voice-over, public repo, credits.

## 3. Go / no-go per risky assumption
| Assumption | Status | Go if (at T+0) | Fallback |
|---|---|---|---|
| AI juror alive | V (225 ruled 08:52) | last `Ruling` < 24 h old | own juror (disclose) or devnet |
| Court 8 fast periods, cost 0.00081 | V | unchanged at T+0 | devnet for the live loop |
| IPFS pinning from the container | **V NO-GO now** | allowlist or JWT done | all text in `getCaseData`; no files |
| ETH for ~30 disputes | V 0.048, tight | ≥ 0.035 after VRF funding | file fewer classes (drop C) |
| USDC for classes and Uniswap seed | V 20 (classes OK) | — | v3 existing pool |
| VRF v2.5 native payment | V (simulated) | sub created, consumer added | `ArbSys.arbBlockHash`, demo-only |
| 5-argument `DisputeRequest` on testnet | V | — | — |
| Template renders and juror reads it | U (case 192) | smoke case ruled 1 or 2 with a sane justification | plain-text template + `setTemplateId` |
| Juror reads evidence before it votes | U | smoke justification cites the evidence | everything in `getCaseData` |
| Juror judges misattribution without browsing | U | smoke case with an excerpt is ruled 1 | objective cheat (dead DOI) |
| Juror handles ≥ 9 concurrent cases | U | A drawn within 1 h | stagger; spares |
| Kleros keeper calls `executeRuling` | V | — | call it ourselves (permissionless) |
| Etherscan verification | V no key | key provided | skip; link source in the README |
| ENS L1 gas (0.002 ETH) | V (gas ≈ 0 today) | still cheap | Wei Wei tops up Sepolia ETH |
| Tachi reachable | **V NO-GO** | host allowlisted + sats | cut |
| T+0 scheduled wake | U | Wei Wei confirms | Wei Wei starts the thread manually |

## Sources
- On-chain (viem 2.x):
  - https://sepolia-rollup.arbitrum.io/rpc: KlerosCore `0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479` (`getTimesPerPeriod`, `arbitrationCost`, `DisputeCreation`/`Ruling` logs); USDC `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d`.
  - https://ethereum-sepolia-rpc.publicnode.com
- Code:
  - https://github.com/kleros/kleros-v2 (`DisputeTemplateRegistry.sol` L72–79)
  - https://github.com/kleros/kleros-disputant-cli (`src/core/upload.ts`, upload URL)
  - https://github.com/kleros/kleros-x402 (README: Pinata JWT, case 192)
  - All read from the local clones in `/tmp/claude-0/repos/`.
- Proxy results: curl from this container, 2 Dec 11:05 UTC.
- Other claims cite the research/ notes (their own sources are listed there).
