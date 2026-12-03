# Day-1 dispute-filing checklist

Goal: **real Kleros court-8 cases for the showcase classes filed by Thu 23:00 UTC (Fri 04:30 IST)**, ruled, and enforced on-chain before Wei Wei wakes up on Friday.

All commands run from the cloud machine. Node scripts need `NODE_USE_ENV_PROXY=1` so `fetch` goes through the proxy (otherwise you get `ENOTFOUND`).

## A. Before kickoff (prep, no project code)
- [x] Deployer key generated (testnet only): `/mnt/project-files/hackathon/secrets/testnet-deployer.env`, address `0x4f24f4e1fe8695acEC9c22aC6636efa48bD9ADb9`.
- [ ] **[WW]** Deployer funded: ≈ **0.1 Arbitrum Sepolia ETH** (deploys + ~30 disputes at 0.00081 + VRF paid in native ETH + gas). ✅ 20 testnet USDC received. No LINK needed.
- [ ] **[WW]** Anthropic API key stored in `/mnt/project-files/hackathon/secrets/` (Claude creates it once Wei Wei signs in). IPFS uses the Kleros pinning endpoint (`kleros-api.netlify.app`, add to the network allowlist at kickoff).
- [x] Testnet AI juror `0x245314a76FC9b8e48Fea7Abb3B9B07E34E13d8C6` is live and automatic (all seats in cases 221–225). Optional heads-up to Fortunato.
- [x] Cloud network allowlist includes Arbitrum Sepolia RPC, Pinata, Arbiscan (approved 2 Dec).

## B. T+0 checks (5 min)
- [ ] `getTimesPerPeriod(8)` on KlerosCore `0xE844…3479` still `[900, 2700, 1800, 2700]`.
- [ ] `arbitrationCost(extraData(court=8, jurors=3))` = 0.00081 ETH.
- [ ] Last `Ruling` event on KlerosCore is < 24 h old (AI juror alive). If not, tell Wei Wei immediately and switch the showcase plan to: court-8 cases filed anyway + our own juror (needs 11,000 testnet PNK) + devnet.
- [ ] Deployer balances (ETH, USDC, LINK).
- [ ] VRF v2.5 subscription created on coordinator `0x5CE8…3D61`, funded, vault added as consumer after deploy.

## C. Deploy (by T+3)
- [ ] `forge test` green.
- [ ] Deploy `BellwetherVault(arbitrator = KlerosCore testnet, extraData = court 8 / 3 jurors, templateRegistry = 0xe763…ebcb, usdc = 0x75fa…AA4d, vrf…)`.
- [ ] Template registered (event `DisputeTemplate` from registry); template id stored.
- [ ] Policy + agreement pinned; `cdn.kleros.link/ipfs/<cid>` loads.
- [ ] Contracts verified on Arbiscan.

## D. Smoke case (T+3, one dispute)
- [ ] Record 3 sales, close epoch, sample k=1, file 1 dispute.
- [ ] Case page `https://v2-testnet.kleros.builders/#/cases/<id>/overview` shows: title, question, both answers, seller, buyer, amount, request hash, **link to the signed response**, agreement link, policy link.
- [ ] If anything is blank: fix the data mapping (`getCaseData` struct names must match `seek`/`populate`), redeploy, repeat. **Do not file the showcase batch until the smoke case renders.**

## E. Showcase class A: reactive claim (T+4)
- [ ] Seller "Sage Research API" registered: signer key, agreement URI, price 0.02 USDC, bond (optional).
- [ ] 150 buyer wallets created and funded (0.02–0.10 USDC each; ETH only if they send txs themselves).
- [ ] 150 sales recorded via EIP-3009 into the vault, each with a signed response (≈30% fabricated citations). Store responses + sigs on IPFS, one JSON per sale.
- [ ] Watchdog opens the claim with its evidence; holdback frozen.
- [ ] VRF fulfilled; 5 distinct sales sampled; **5 disputes filed**; evidence (response JSON, signature, agreement) submitted to EvidenceModule for each.
- [ ] Record dispute ids + Kleros links in `docs/showcase.md`.

## F. Showcase audit B: nobody complained (T+5)
- [ ] Epoch 2 with 60 sales from a mostly honest seller.
- [ ] Audit lottery fires (keeper → VRF); 3 disputes filed with automatic evidence.
- [ ] Ids + links in `docs/showcase.md`.

## G. Follow-through (T+6 → T+12)
- [ ] Jurors drawn within ~1 h of each dispute (check `getRoundInfo` / case page).
- [ ] As each case reaches the execution period, call `executeRuling` / `rule` arrives; vault computes r̂.
- [ ] `distribute` for class A and B; save tx hashes.
- [ ] Any case with ruling 0 (refused): read the juror's justification, fix the cause, file a replacement in the Friday backup class.

## H. Fallbacks (decide by Fri 08:00 UTC)
| Problem | Fallback |
|---|---|
| AI juror not drawing | Stake our own juror on court 8 (11,000 PNK: claim 10,000 from the PNK faucet `0x9f6f…F464` with two wallets), vote via our bot |
| Court 8 changed back to long periods | Showcase cases still land Sat/Sun; demo the live loop on devnet (~25 min) |
| VRF not fulfilling | Commit + future-blockhash sampling, disclosed in README |
| Template rendering broken | Simplify the template to plain text fields; redeploy vault v1.1 |
| RPC rate limits | Switch to `arbitrum-sepolia-rpc.publicnode.com` (allowlisted) |
