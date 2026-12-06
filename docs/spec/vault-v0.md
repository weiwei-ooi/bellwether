# BellwetherVault v0: build spec

Written right after kickoff (committed 3 Dec 2026, 17:08 UTC) from `docs/planning/PLAN-UPDATES.md`, `architecture.md` §3 and `research/threat-model.md`. Where this spec and the planning docs differ, this spec wins for v0. v1 features (orphans, audit levy, risk-based audit rate and holdback, lien, waterfall, ENS writer, escrow rail) are out of scope here.

**v0.1:** §9 lists the changes after the w1 follow-up findings (F2, F4, F5, F7, F8). Where §9 and an earlier section differ, §9 wins.

Target: Arbitrum Sepolia (chain 421614), Solidity 0.8.30, `evm_version = cancun`, Foundry, OpenZeppelin 5.4.

## 0. Files

```
packages/contracts/src/
  BellwetherVault.sol          one vault per seller (IArbitrableV2 + own VRF consumer)
  interfaces/IArbitratorV2.sol, IArbitrableV2.sol, IDisputeTemplateRegistry.sol  (copied from kleros-x402, MIT, credit in header)
  interfaces/IEIP3009.sol      USDC v2.2 transferWithAuthorization (bytes signature variant) + authorizationState
  interfaces/IVRFCoordinatorV2Plus.sol + libraries/VRFV2PlusClient.sol  (minimal, inlined from @chainlink/contracts 1.5.0, MIT, credit)
  mocks/MockArbitrator.sol     IArbitratorV2, owner-only giveRuling(id, ruling), configurable cost, used for tests AND the "fast-forward" demo vault
  mocks/MockUSDC.sol           ERC20 6 decimals with EIP-3009 transferWithAuthorization (EIP-712 "USD Coin", version "2"), blacklist toggle for tests
  mocks/MockVRFCoordinator.sol requestRandomWords + fulfill(requestId, word) helper
  mocks/MockTemplateRegistry.sol
```

## 1. Constructor (all immutable unless noted)

```
struct Config {
  IArbitratorV2 arbitrator;       // KlerosCore testnet, devnet, or MockArbitrator
  bytes arbitratorExtraData;      // abi.encode(uint256 court=8, uint256 jurors=3, uint256 disputeKit=1)
  bool legacyDisputeRequest;      // false = 5-arg DisputeRequest (testnet); true = 3-arg (devnet)
  IEIP3009 usdc;
  address vrfCoordinator;
  bytes32 vrfKeyHash;
  uint256 vrfSubId;
  address seller;                 // payout address
  address signer;                 // response-signing key
  string agreementCid;            // IPFS CID, charset-checked [A-Za-z0-9]{46,64}
  string sellerName;              // display name, charset-checked [A-Za-z0-9 .-]{1,40}
  uint256 price;                  // exact USDC base units per call (T2)
  uint64 epochDuration;           // anyone may close an epoch after this
  uint64 holdback;                // seconds after close before release (demo 1h, prod 7d)
  uint64 disclosureWindow;        // seconds after the sample is drawn for disclosures (demo 10 min)
  uint16 auditBps;                // audit probability per epoch, 0..10000 (demo class B: 10000, disclosed)
  uint8 k;                        // disputes per court epoch
  uint8 spares;                   // extra drawn indices used to replace refused (ruling 0) cases; plan: 2
}
```
Config bounds (w1 F2/F3): `k ≥ 1`, `k + spares ≤ MAX_SAMPLE = 32`, `epochDuration ≥ 1`, and `holdback`, `epochDuration`, `disclosureWindow` each `≤ 365 days`; otherwise `InvalidConfig`.

`owner` (Ownable2Step) = Bellwether operator. Owner powers are only: `setTemplateId(uint256)` (locked forever once the first dispute is filed) and nothing that moves USDC. Anyone may top up the ETH fee pool (`fundFees() payable`).

## 2. Epochs and sales

- `currentEpoch` starts at 0, opened at deploy. `Epoch { uint64 openedAt, closedAt, holdbackEnd, sampledAt; Status status; bytes32 responseRoot; uint256 revenue; uint256 vrfRequestId; uint256 word; bool audited; address claimant; uint32 liable; uint32 decided; uint32 distributeCursor; uint256 paidOut; }`.
- Status: `Open → Closed → (InCourt) → Ruled → Settled`. `Settled` covers both "distributed" and "released with no court".
- `Sale { address buyer; uint96 amount; bytes32 nonce; }` stored per epoch in an array. `saleOf[from][nonce] = (epoch, index+1)` dedupes `(from, nonce)` (sales keyed by `(from, nonce)`, no requestHash).
- `settleX402(from, value, validAfter, validBefore, nonce, bytes signature)`: permissionless. Requires epoch Open, `value == price`, `from ∉ {seller, signer, address(this)}`. Calls `usdc.transferWithAuthorization(from, address(this), …)`, checks the vault's balance rose by exactly `value`, records the sale, `accounted += value`, emits `Sale(epoch, index, from, nonce, value)`. x402 `payTo` = this vault.
- `commitResponses(uint256 epochId, bytes32 root)` by `signer` or `seller`, while that epoch is Open, or Closed and `now < closedAt + COMMIT_GRACE` (`COMMIT_GRACE = 10 minutes`, w1 F2: a close mined first no longer moves the root to the next epoch, and a root committed in the grace covers every sale, since a Closed epoch's sales are frozen). Root = OpenZeppelin StandardMerkleTree root over leaves `abi.encode(address from, bytes32 nonce, bytes32 responseHash)` (types `["address","bytes32","bytes32"]`). May be re-committed while allowed (last one counts). No root ⇒ every sampled sale counts as not disclosed.
- `closeEpoch()`: seller or signer anytime once it has ≥1 sale; anyone once `block.timestamp ≥ openedAt + epochDuration`. Sets closedAt, holdbackEnd = closedAt + holdback, opens the next epoch. Closing an epoch with 0 sales marks it Settled immediately.
- Surplus: any USDC above `accounted − released − refunded` is never payable to the seller.

## 3. Randomness (own consumer, threat T8 / A1)

- `requestRandomness(epochId)`: permissionless, epoch Closed, word not set, either no request yet or the last request is > 24 h old, `now ≥ closedAt + COMMIT_GRACE` (the root is final before the word can be known), and, when the epoch has no claim, `now ≥ holdbackEnd` (w1 F1: the sample stays unknown while claims are open, so no buyer can choose to claim after seeing which sales the court would judge, and nobody can shut out claims by asking early). Calls `IVRFCoordinatorV2Plus(COORDINATOR).requestRandomWords({keyHash, subId, requestConfirmations: 3, callbackGasLimit: 100_000 (constant), numWords: 1, extraArgs: nativePayment true})`. Maps requestId → epochId.
- `rawFulfillRandomWords(uint256 requestId, uint256[] calldata words)`: `msg.sender == COORDINATOR` (immutable) else revert; unknown or stale requestId or word already set ⇒ return silently (never revert). Stores `word` only. No owner can change the coordinator.
- Sample: indices are derived deterministically from `word` by a partial Fisher–Yates over `n = sales.length`, drawing `m = min(n, k + spares)` distinct indices; slots `0..min(k,n)-1` are primary, the rest are spares in order. Expose `sampleIndices(epochId) view returns (uint256[] memory)` (pure function of word and n). Audit: `audited = (word % 10000) < auditBps`, evaluated when the word is stored or lazily.

## 4. Going to court

- `openClaim(epochId)` payable: claimant must be a buyer in that epoch (`isBuyer[epoch][addr]`), epoch Closed, `block.timestamp < holdbackEnd`, no claim yet, word not set (w1 F1; with the `requestRandomness` rule above, a word before holdbackEnd implies a claim already exists). `msg.value` must equal `k × arbitrator.arbitrationCost(extraData)`; the bond goes to the ETH fee pool (it pays the disputes). One claim per epoch. Freezes the epoch.
- An epoch goes to court if it has a claim, or `audited` is true. Audited epochs are frozen as soon as the word is known.
- `drawSample(epochId)`: permissionless, word known and (claimed or audited). Stores `sampledAt` and the m indices. Starts the disclosure window.
- `disclose(epochId, slot, bytes32 responseHash, string responseCid, bytes sellerSig, bytes32[] proof)`: seller or signer only (w1 F1: first write wins, so a third party holding a receipt and proof must not lock a slot with a junk CID; buyers lose nothing, since an undisclosed sale goes to court with no Case file and the policy rules it not as promised; final audit: a juror refusal of such a case lets a spare replace it). Verifies (a) `sellerSig` is the epoch's signer's EIP-712 signature over `Receipt(address vault, address buyer, bytes32 nonce, bytes32 responseHash)` with domain `("Bellwether", "1", chainid, vault)`, (b) Merkle proof of `(buyer, nonce, responseHash)` against `responseRoot`, (c) CID charset. Stores the disclosure for that sampled sale. Only before the dispute for that slot is filed. A failed check reverts (it must not be possible to disclose a different response than the committed one). The CID is **not** bound to `responseHash` on chain (known v0 limit, w1 F1 scenario B): the policy and template were meant to tell jurors the file counts only if `keccak256(file bytes) == responseHash`; the live policy (template 205) lost that rule before night 1 (final audit), so the operator keeper's own hash check is the only live safeguard. Binding the CID into the leaf and Receipt is v1.
- `proveEquivocation(buyer, nonce, h1, sig1, h2, sig2)`: permissionless (w1 F6, threat A2/T4). For a recorded sale of a Closed or InCourt epoch (sampled or not), two valid signer Receipts with `h1 ≠ h2` set `liable = decided = 1`, status Ruled (releases the court-pending count if it was counted), and emit `Equivocation` and `Finalized(epoch, 1, 1)`. Disputes already filed may still receive `rule()`; they no longer matter.
- `fileDisputes(epochId)`: permissionless, after `sampledAt + disclosureWindow` or once all primary slots are disclosed. For each primary slot: `cost = arbitrator.arbitrationCost(extraData)` read at call time, pays **exactly** cost from the fee pool, `createDispute{value: cost}(2, extraData)`, maps disputeId → (epoch, slot), emits `DisputeRequest(arbitrator, id, id, templateId, "")` (5-arg; or 3-arg `DisputeRequest(arbitrator, id, templateId)` when `legacyDisputeRequest`). `externalDisputeID = disputeId` (the core id). Locks `setTemplateId`. Status InCourt.
- `rule(uint256 disputeId, uint256 ruling)`: `msg.sender == arbitrator`, id known, not yet ruled, `ruling ≤ 2`. Stores and emits `Ruling`. Nothing else (Kleros' keeper skips disputes whose `rule()` reverts; must stay well under 100k gas).
- `replaceRefused(epochId, slot)`: permissionless. If that slot was ruled 0 and a spare index is unused, file a dispute for the next spare (same rules as fileDisputes; disclosure of spares is allowed until they are filed). 
- `finalize(epochId)`: permissionless. Requires every primary slot to end in ruling 1 or 2, or in ruling 0 with no spare left. `liable` = count of ruling 1, `decided` = count of 1 or 2. If `decided == 0` (all refused, spares exhausted) then liable = decided = 1 (r̂ = 1, fail-safe for buyers; the policy says "never refuse", so this only happens if the case was unjudgeable, which the seller controls). Status Ruled.

## 5. Money out

- `distribute(epochId, uint256 maxCount)`: permissionless, `nonReentrant`, epoch Ruled. Walks sales from `distributeCursor`; refund = `amount × liable / decided` (multiply first, floor). Pays with a low-level `transfer` call that tolerates revert or `false`; on failure credits `owed[buyer] += refund`. `paidOut += refund` either way. After the last sale, the seller's remainder `revenue − paidOut` becomes releasable and status Settled. Emits `Refund(epoch, index, buyer, amount, pushed)` and `Distributed(epoch, liable, decided, paidOut)`.
- `claimOwed()`: pull for failed pushes, `nonReentrant`.
- `release(epochId)`: permissionless, pays the seller the epoch's releasable amount once: either (a) not claimed, word known, not audited, `now ≥ holdbackEnd` ⇒ full revenue, or (b) Settled after distribute ⇒ `revenue − paidOut`. Never more than recorded revenue. If the word is not known yet, release reverts (seller must request randomness first; nobody escapes the audit lottery by not asking).
- ETH: fee pool only pays arbitration costs and VRF is paid from the subscription. `withdrawFees(to, amount)` by owner only for ETH not reserved (keep simple: owner may withdraw fee-pool ETH only when no epoch is InCourt or waiting to file).

## 6. Views for the dispute template (threat T16)

`getCaseData(uint256 disputeId) returns (CaseData memory)` where every field is a **string built by the contract** (hex via `Strings.toHexString`, numbers via `Strings.toString`, IPFS links as `"/ipfs/" + cid` after the charset check). No user-supplied free text except `sellerName`, which is charset-checked at deploy. Field names (the data mapping and template depend on these exact names):

```
struct CaseData {
  string sellerName;      // "Sage Research API"
  string vault;           // 0x… (checksum not required)
  string seller;          // payout address
  string signer;
  string buyer;
  string amount;          // "0.020000 USDC"
  string nonce;           // 0x… 32 bytes
  string epoch;           // "3"
  string samplePosition;  // "sale 17 of 150, sample slot 2 of 5"
  string responseRoot;    // 0x… or "none committed"
  string responseHash;    // 0x… or "NOT DISCLOSED"
  string responseURI;     // "/ipfs/<cid>" or "NOT DISCLOSED"
  string agreementURI;    // "/ipfs/<cid>"
  string disclosed;       // "yes" | "no"
}
```
Also: `epochView(epochId)`, `salesPage(epochId, from, count)`, `disputeInfo(disputeId)`, `harmRate(epochId) returns (liable, decided)`.

## 7. Events

`EpochOpened, Sale, ResponsesCommitted, Equivocation, EpochClosed, RandomnessRequested, RandomnessFulfilled, Audited(epoch, audited), ClaimOpened, SampleDrawn(epoch, indices), Disclosed, DisputeFiled(epoch, slot, saleIndex, disputeId), Ruling (from IArbitrableV2), Finalized(epoch, liable, decided), Refund, Distributed, Released(epoch, amount), TemplateIdSet`.

## 8. Invariants the tests must hold (from threat-model §C, v0 subset)

1. Σ refunds(e) ≤ revenue(e); each refund ≤ amount paid.
2. USDC balance ≥ Σ unreleased revenue + Σ owed; surplus never paid to the seller.
3. Each sale paid at most once; distribute idempotent and resumable in any batch size.
4. Only the arbitrator sets a ruling; ruling ∈ {0,1,2}; set once; `rule()` < 100k gas.
5. Sampling only after Closed; one live VRF request per epoch; stale or foreign fulfilments ignored; indices distinct and < n.
6. No release of a frozen epoch or before holdbackEnd; no claim at or after holdbackEnd.
7. No sale recorded into a closed epoch; `(from, nonce)` unique.
8. decided == 0 never releases revenue to the seller.
9. Reentrancy on distribute/claimOwed/release changes nothing.
10. A blacklisted buyer in a batch: batch succeeds, `owed` credited.
11. Σ paidOut + seller remainder == revenue exactly, for fuzzed amounts and liable/decided.
12. Exactly `arbitrationCost` paid per dispute.

## 9. v0.1 changes

- **F8 escape hatch (threat T10).** Constants `COURT_TIMEOUT = 30 days` and `VRF_TIMEOUT = 7 days`. `expire(epochId)` is permissionless and needs status Closed or InCourt plus one of two conditions. (a) The sample is drawn and `now ≥ sampledAt + COURT_TIMEOUT`. (b) No word is set and `now ≥ holdbackEnd + VRF_TIMEOUT`. The VRF clock starts at holdbackEnd, not closedAt. holdbackEnd is the earliest time an unclaimed epoch may request randomness, and with closedAt a claim opened late in a long holdback could be expired at once. The call sets `liable = decided = 1` and status Ruled, releases the court-pending count if the epoch was counted, and emits `Expired(epoch)` and `Finalized(epoch, 1, 1)`. `rule()` still stores late rulings, but `finalize` and `replaceRefused` revert `WrongStatus`, so the outcome does not change. `rawFulfillRandomWords` now ignores a word for an epoch that is no longer Closed (expired or equivocation-ruled). Otherwise a late audited word would count the epoch again and block `withdrawFees` forever.
- **F7 micro-epochs.** The seller or signer may close early only when the epoch has `n ≥ k` sales. Anyone may still close once `epochDuration` has passed.
- **F2 template.** `setTemplateId` also sets `templateSet`. Template id 0 is a valid registry id, so a flag is needed. Filing a dispute (`fileDisputes`, `replaceRefused`) reverts `TemplateNotSet` until `setTemplateId` has been called once.
- **F5 fee withdrawal.** `courtPending` counts each epoch that needs court and is not finalized, ruled for equivocation, or expired. A claimed epoch is counted at `openClaim`. An audited epoch without a claim is counted in `rawFulfillRandomWords` when the word arrives. That count costs one SSTORE, and the callback measures 60.2k gas cold, under the 100k limit. Counting there leaves no gap between the word and `drawSample`, and `drawSample` no longer counts. `withdrawFees` reverts `CourtPending` while the counter is non-zero.
- **F4 claim bond.** The bond is `min(k, n) × arbitrationCost`, one cost per primary dispute. No bond refunds (v1).

