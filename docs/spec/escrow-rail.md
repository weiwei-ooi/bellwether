# Escrow rail: refunds from money that never left the buyer's escrow (spec)

Written Fri 4 Dec 2026, about 07:30 UTC, after Wei Wei's go-ahead (decisions log, 4 Dec 07:07 UTC: "build the escrow rail as the planned second rail and strong backup; quadruple-check and test everything"). Inputs: a verified fact sheet on Diogo's kleros-x402 deployment (bytecode matched to source, 11 fork tests on the real escrow), three candidate designs judged against each other (section 13), and a fork-tested prototype of the chosen one (`scratchpad/bridge`, 7 of 7 fork tests passing on Arbitrum Sepolia block 334,896,849). Where this spec and `docs/planning/PLAN-UPDATES.md` "Payment rails" disagree, this spec wins; two corrections to that section are in section 2.3.

Deadline Sun 6 Dec 17:00 UTC. **Class D (vault A, stock exact rail, Sat 13:00 UTC) must not be put at risk**: nothing in this spec edits `BellwetherVault.sol`, its tests, the exact-rail facilitator, seller, buyers, keeper, `packages/ops/lib/*`, the pinned ABIs in `packages/ops/abi`, or the shared `@x402/*` packages in the pnpm store. Everything is new files, new processes, new ports and new keys.

## 1. Goal

Bellwether works with any x402 payment. Today's rail is stock x402 `exact`: the buyer pays at once and the seller's Bellwether vault holds the money for a holdback so it can refund buyers if the court rules against the seller. This is the rail people want today (Fortunato, Kleros: "I see little interest for the escrow, ppl want the normal direct payment"), and it stays the main rail.

The second rail uses Diogo's kleros-x402 deployment of Coinbase's commerce-payments AuthCaptureEscrow on Arbitrum Sepolia. The buyer's USDC is authorized into the escrow and never reaches the seller or Bellwether. When the epoch is ruled, each sale is split by the same court result as on the exact rail: the seller receives `amount × (1 − r̂)` by `capture`, and the buyer gets the rest back by `void`, straight from escrow. Pitch line: **"Works with any x402 payment. With Kleros' escrow, refunds come from money that never left the buyer's escrow."**

What changes for the buyer: no trust in a Bellwether vault's USDC balance, and a contract-guaranteed exit. If every Bellwether component stalls, the buyer calls `escrow.reclaim` after the authorization expiry and gets 100% back.

Credit: Diogo (kleros-x402) for the escrow deployment, the ERC3009 collector, the x402 escrow-address patch and the collect-only operator pattern (`KlerosCaptureAuthorizer`); Coinbase commerce-payments v1.1 for the escrow itself.

## 2. Design

### 2.1 Shape: a court-only vault plus a keyless operator

Two new contracts per escrow seller:

1. **`BellwetherEscrowVault` (v0.2E)**: a copy of `BellwetherVault` that keeps the whole court pipeline (epochs, response roots, commit grace, VRF audit lottery with F1/F5/F8, buyer claims with bonds, sampling, disclosure with receipts and Merkle proofs, equivocation proofs, spares for refused rulings, `expire`/`Lapsed`, `getCaseData`) and holds **no USDC at all**. Sales are recorded by one address only, the operator, in the same transaction that puts the buyer's money into escrow. It exposes the epoch's final `(liable, decided)` through a new `outcome()` view.
2. **`BellwetherEscrowOperator`**: the escrow's operator for this seller. No owner, no admin, no keys. It is the only address the escrow lets `capture` or `void` these payments, and it does so only from `vault.outcome()`. Modelled on Diogo's `KlerosCaptureAuthorizer`, with the same `authorize` signature, so the x402 auth-capture facilitator relays to it as a `"custom"` operator.

```
buyer --(x402 auth-capture payload: ERC-3009 sig)--> escrow facilitator
facilitator --> operator.authorize(info, price, collector, sig)
   operator --> escrow.authorize   (USDC: buyer -> operator's TokenStore, held)
   operator --> vault.recordSale   (sale enters the current epoch; payer is the real buyer)
... epoch closes, VRF, sample, disclose, Kleros court 8 rules, finalize (unchanged court code) ...
anyone  --> operator.settleBatch(infos)
   operator --> escrow.capture(info, price - floor(price*liable/decided))   TokenStore -> seller
   operator --> escrow.void(info)                                         TokenStore -> buyer
```

The refund arithmetic is the exact rail's `distribute()` arithmetic (`refund = floor(amount × liable / decided)`), so both rails pay identical refunds for the same r̂.

### 2.2 Why this shape (short form; scores in section 13)

- **The whole court is reused, not re-written.** Claims, spares, equivocation and the timeouts are the parts the night-2 and W1 reviews hardened. Re-implementing them for a demo-scale contract (angle C) would throw that away; duplicating them inside the operator (angle A) does not fit EIP-170 without a separate case-data lens and mixes money and court code in one contract.
- **Money code is small and separate.** The operator is about 200 lines with no owner. The vault copy is the v0 vault with deletions only (156 changed lines, almost all removed money code), 22,293 bytes runtime, 2,283 bytes under EIP-170.
- **Already built once and fork-tested** against the real escrow, collector and USDC, so the remaining work is hardening and porting, not discovery.
- **Running the unchanged v0 vault behind the operator was rejected**: `settleX402` is permissionless, so 1-unit "mirror" sales would let anyone push r̂ either way; jurors would see buyer = operator; buyers could not claim; receipts would bind the wrong address.

### 2.3 Corrections to PLAN-UPDATES.md "Payment rails"

1. **Buyers cannot use stock `@x402/fetch` with Diogo's escrow.** The auth-capture client in 2.33.0 throws `Invalid authCaptureEscrow` for any escrow outside its table. Client, server and facilitator all need the escrow-address patch (section 5.1). Unpatched, the server silently rewrites the escrow to the canonical Coinbase address and the facilitator rejects the payment.
2. **Diogo's deployed operator cannot be reused.** After its 600-second window anyone can call `captureIfUnchallenged` and the seller is paid in full, long before our epoch is ruled. Bellwether needs its own operator. Its `refuseToArbitrateCapturesToMerchant = true` also differs from Bellwether's rule (refused everywhere means full refund).

## 3. Verified facts this design rests on

Arbitrum Sepolia (421614). All three contracts were compiled from source (solc 0.8.28, optimizer off, cancun) and their runtime bytecode matches the chain apart from immutables and the metadata hash. Do not read escrow rules from Sourcify: its "match" for the collector carries a different (Agentokratia fork) escrow source.

| Contract | Address | Notes |
|---|---|---|
| AuthCaptureEscrow (commerce-payments v1.1) | `0x3e1e17725899ce96AF5C95b9f95a9c74588cf622` | Only `info.operator` may authorize/capture/void/refund. `void` has no time limit. `capture` only while `now < authorizationExpiry`. Payer `reclaim` only once `now >= authorizationExpiry`. One authorization per payment hash. |
| ERC3009PaymentCollector | `0xE96E9f608fE62a8A8A29cf1B9BBAE33799DaF8e3` | Only the escrow can call it. USDC `receiveWithAuthorization(from = payer, to = collector, value = maxAmount, validAfter 0, validBefore = preApprovalExpiry, nonce = getHash(info with payer = 0))`. The nonce commits to every PaymentInfo field; `to == msg.sender` makes front-running impossible (fork-verified). |
| KlerosCaptureAuthorizer (Diogo) | `0x6B4E7055e0aDdB5F31A39b5f2719da843b1Bc4c9` | Reference only, not used (section 2.3). |
| USDC | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` | "USD Coin", version "2", 6 decimals. |
| KlerosCore | `0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479` | Court 8, 3 jurors, `arbitrationCost` 0.00081 ETH at the last read. |

- `PaymentInfo = (operator, payer, receiver, token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt)`.
- `paymentHash = keccak256(abi.encode(chainid, escrow, keccak256(abi.encode(PAYMENT_INFO_TYPEHASH, info))))`; the fork test reproduces `escrow.getHash` exactly.
- Each operator gets one TokenStore (CREATE2 clone, deployed on first outflow, about 65k gas once); all its payments sit there with per-hash accounting.
- **No refund-type collector is deployed**, so post-capture `refund` is unusable: every buyer refund must happen by `void` before or alongside the capture. The design never captures more than the seller's share.
- Partial capture then void, measured on the fork: r̂ = 0.3 on 10,000 units paid the seller 7,000 and returned 3,000 to the buyer. At r̂ = 0 the `void` must be skipped (`ZeroAuthorization`); at r̂ = 1 the `capture` must be skipped (`ZeroAmount`).
- The x402 facilitator simulates `operator.authorize` with `eth_simulateV1` under a 1,000,000 gas cap and checks the escrow's `PaymentAuthorized` event, the payer and TokenStore balance diffs, and that its own balance is unchanged. `eth_simulateV1` works on the public Arbitrum Sepolia RPC and on anvil 1.5.1.

## 4. Contracts

New files only, following the repo's precedent for side contracts (`src/uniswap`, `src/ens`):

- `packages/contracts/src/escrow/BellwetherEscrowVault.sol`
- `packages/contracts/src/escrow/BellwetherEscrowOperator.sol`
- `packages/contracts/src/escrow/IAuthCaptureEscrow.sol`
- `packages/contracts/script/DeployEscrowRail.s.sol`
- tests under `packages/contracts/test/escrow/` (section 9)

Adding source files does not change `BellwetherVault`'s bytecode or its metadata hash. Do not regenerate `packages/ops/abi/*`; the escrow ABIs go to `packages/escrow/abi/`.

### 4.1 `BellwetherEscrowVault` (v0.2E)

A copy of `BellwetherVault.sol` with exactly these hunks, and nothing else:

1. **Config.** The field `IEIP3009 usdc` becomes `address recorder`; the immutable `usdc` becomes `address public immutable recorder` (non-zero checked in the constructor). There is no setter.
2. **Recording.** `settleX402` is replaced by:

   ```solidity
   function recordSale(address from, uint256 value, bytes32 ref)
       external returns (uint256 epochId, uint256 index);
   ```
   - `msg.sender == recorder`, else `NotRecorder`.
   - The current epoch is Open (always true for `currentEpoch`), `value == price` (`WrongPrice`), `from ∉ {0, seller, signer, this, recorder}` (`ForbiddenPayer`), `saleOf[from][ref]` unused (`DuplicateSale`).
   - Pushes `SaleEntry{from, value, ref}`, sets `saleOf` and `isBuyer`, adds to `revenue`, emits the same `Sale(e, index, from, ref, value)` event as v0.
   - `ref` is the escrow payment hash, so the receipt's and the case file's `nonce` are the payment hash.
3. **Removed money code:** `distribute`, `claimOwed`, `owed`, `totalOwed`, `accounted`, `released` (the counter), `refunded`, `surplus`, `_tryTransfer`, SafeERC20/IERC20/IEIP3009 imports, the `Refund`/`Distributed`/`OwedClaimed` events and their errors.
4. **`release(uint256 epochId)` changes state only.** Same branch (a) checks as v0 (Closed, word set, no claim, not audited, `now >= holdbackEnd`); then status Settled, `ep.released = true`, `emit Released(e, revenue)`. The v0 branch (b) (Settled after distribute) is gone, so on this vault **Ruled is terminal** and Settled means "released unaudited".
5. **New view:**

   ```solidity
   function outcome(uint256 epochId) external view
       returns (bool final_, uint256 liable, uint256 decided);
   // Ruled -> (true, liable, decided); Settled -> (true, 0, 1); otherwise (false, 0, 0)
   ```

Unchanged, byte-for-byte in source: `commitResponses`, `closeEpoch` (with F7), `requestRandomness`, `rawFulfillRandomWords`, `sampleIndices`/`computeSample`, `openClaim`, `drawSample`, `disclose` (Receipt `(vault, buyer, nonce = paymentHash, responseHash)`, EIP-712 domain "Bellwether"/"1" with this vault as verifyingContract), `proveEquivocation` (only Closed/InCourt, so it cannot touch a Ruled or Settled outcome), `expire`/`_failSafe`, `fileDisputes`, `replaceRefused`, `rule`, `finalize`, `setTemplateId`, `fundFees`, `withdrawFees`/`courtPending`, `getCaseData` (same CaseData field names, so the existing data mapping works) and all other views.

A **diff guard** test (section 9.2) pins this: the source must differ from `BellwetherVault.sol` only in these hunks.

### 4.2 `BellwetherEscrowOperator`

```solidity
contract BellwetherEscrowOperator is ReentrancyGuardTransient {
    IAuthCaptureEscrow public immutable escrow;   // 0x3e1e…f622
    address public immutable collector;            // 0xE96E…F8e3 (pinned; no other collector accepted)
    address public immutable token;                // USDC 0x75fa…AA4d
    IEscrowVault public immutable vault;
    address public immutable seller;               // = PaymentInfo.receiver
    uint256 public immutable price;
    uint256 public immutable minHold;              // computed, see 4.3
    uint256 public immutable maxHold;              // minHold + 1 days

    enum PayState { None, Held, VoidPending, Done }
    struct Pay { uint64 epochPlus1; PayState state; }
    mapping(bytes32 paymentHash => Pay) public pays;   // one slot per payment

    event EscrowSale(bytes32 indexed paymentHash, uint256 indexed epoch, uint256 index, address indexed payer);
    event EscrowSettled(bytes32 indexed paymentHash, uint256 indexed epoch, uint256 captured, uint256 voided, bool voidOk);
    event VoidRetried(bytes32 indexed paymentHash, uint256 voided);

    constructor(IAuthCaptureEscrow escrow_, address collector_, address token_, IEscrowVault vault_);
    function authorize(PaymentInfo calldata p, uint256 amount, address tokenCollector, bytes calldata collectorData) external nonReentrant;
    function settle(PaymentInfo calldata p) public nonReentrant;
    function settleBatch(PaymentInfo[] calldata ps) external;      // loops settle; one bad entry reverts the batch
    function retryVoid(PaymentInfo calldata p) external nonReentrant;
    function preview(PaymentInfo calldata p) external view returns (uint256 capture, uint256 refund, bool ready);
    function tokenStore() external view returns (address);         // escrow.getTokenStore(this)
}
```

**Constructor.** Reverts unless `vault_.recorder() == address(this)` and every address is non-zero (the escrow vault has no token; the deploy script pins `escrow_`, `collector_` and `token_` to the addresses in section 3 and asserts `collector_` has code). Reads `seller`, `price`, `epochDuration`, `holdback` from the vault and computes `minHold`/`maxHold` (4.3). Deploy order: predict the operator address with `computeCreateAddress(deployer, nonce + 1)`, deploy the vault with `recorder` = that address, then deploy the operator; the constructor check makes a mismatch fail loudly.

**`authorize`** (called by the escrow facilitator; permissionless because the buyer's signature fixes every field). Reverts `BadPayment` unless all hold:
- `p.operator == this`, `tokenCollector == collector`, `p.token == token`, `p.receiver == seller`;
- `amount == price` and `p.maxAmount == price` (no excess-refund path);
- `p.minFeeBps == 0`, `p.maxFeeBps == 0`, `p.feeReceiver == address(0)`;
- `block.timestamp + minHold <= p.authorizationExpiry <= block.timestamp + maxHold`;
- `p.refundExpiry >= p.authorizationExpiry` (`>=`, so client-computed relative deadlines a second apart still pass).

Then:
1. **Auto-roll:** if the vault's current epoch is past `openedAt + epochDuration`, call `vault.closeEpoch()` first (permissionless at that point, cannot revert), so a sale never lands in an overdue epoch and the hold bound in 4.3 holds from the sale time.
2. `escrow.authorize(p, amount, tokenCollector, collectorData)`. The escrow enforces `now < preApprovalExpiry`, the expiry order, one authorization per hash, and the signature through the collector.
3. `h = escrow.getHash(p)`; require `escrow.paymentState(h).capturableAmount == amount` (defensive).
4. `(e, i) = vault.recordSale(p.payer, amount, h)`; `pays[h] = Pay(e + 1, Held)`; `emit EscrowSale(h, e, i, p.payer)`.

Measured on the fork: 338k gas including `recordSale` (under the facilitator's 1M simulation cap); add about 50k when the auto-roll closes an epoch.

**`settle`** (permissionless; the keeper, the seller or any buyer may call it):
1. `h = escrow.getHash(p)`; require `pays[h].state == Held` (`Unknown` / `AlreadySettled`).
2. `(fin, l, d) = vault.outcome(e)`. If not final and `now < p.authorizationExpiry`, call `vault.release(e)`: it reverts unless the epoch is releasable (closed, word set, unclaimed, unaudited, past holdback), and on success freezes it as Settled so equivocation can no longer change it. Read `outcome` again.
3. `cap = escrow.paymentState(h).capturableAmount` (equal to `price`, or 0 if the buyer already reclaimed after expiry).
4. If `now >= p.authorizationExpiry`: `capture = 0`, `refund = cap` (capture is no longer possible; same result as the vault's `expire()`). Else `refund = cap × l / d` (floor) and `capture = cap − refund`.
5. Effects before interactions: `state = Done`.
6. If `capture > 0`: `escrow.capture(p, capture, 0, address(0))`. A blacklisted receiver reverts the whole call, so nothing moves and it can be retried; after expiry the buyer gets 100%.
7. If `refund > 0`: `try escrow.void(p)`. On failure (USDC-blacklisted payer, or a caller that starved the call of gas) set `state = VoidPending`; the seller's capture still lands.
8. `emit EscrowSettled(h, e, capture, refund, voidOk)`.

**`retryVoid`**: requires `VoidPending`, calls `escrow.void(p)` without try (reverts if it still fails), sets `Done`. This removes the 63/64-gas griefing concern: a caller who starves the `try` only delays the buyer's refund until anyone retries it, and the buyer can always `reclaim` after expiry anyway.

The operator has no other path to `capture` or `void`, no `charge`, no `refund`, no owner, and never holds USDC.

### 4.3 Timing

`authorizationExpiry` must outlast the longest path to an outcome when the keeper does its job:

```
minHold = epochDuration + COMMIT_GRACE + holdback + VRF_TIMEOUT (7 d) + COURT_TIMEOUT (30 d) + SETTLE_SLACK (3 d)
maxHold = minHold + 1 day
```

For the demo config (epochDuration 1 h, holdback 2 h) `minHold` is 40 d 3 h 10 min. A sale's epoch closes within `epochDuration` of the sale (auto-roll or the keeper); VRF arrives or `expire` fires at `holdbackEnd + 7 d`; a drawn sample is finalized or `expire`d at `sampledAt + 30 d`. That leaves 3 days of slack to settle. The upper bound `maxHold` caps how long any buyer's money can be locked by a total stall (about 41 days), unlike Diogo's uint48-maximum deadlines.

Normal path in the live demo: authorize to refund in about 1.5 hours (class C took 1 h 25 min from close to refunds).

The seller route offers relative `captureDeadlineSeconds = refundDeadlineSeconds = minHold + 12 h` and `maxTimeoutSeconds = 120`. The fork end-to-end test must confirm where the stock client takes "now" for relative deadlines; if it does not fit `[now + minHold, now + maxHold]` at authorize time, switch to absolute deadlines computed per 402 response.

## 5. Off-chain changes

All in a **new package `packages/escrow`** (`@bellwether/escrow`): own processes, ports (4031 facilitator, 4032 seller), state directory and deployments file. It imports existing modules read-only (`ops/lib/{chain,pin,flow}`, `seller/src/{answers,receipt}`, `keeper/src/plan.ts`, `ffwd/lib/juror`) and changes none of them.

### 5.1 Patched x402, without touching the shared store

pnpm here is isolated-store: every importer of `@x402/evm@2.33.0` shares one directory in `node_modules/.pnpm`. Patching that directory, or using `pnpm.patchedDependencies`, would change the package class D's facilitator and seller load. So:

- **Vendor** the ESM `dist` of `@x402/evm` 2.33.0 into `packages/escrow/vendor/x402-evm-kleros/` (Apache-2.0, keep its LICENSE and add a NOTICE crediting Diogo's patch), and apply Diogo's change from `kleros-x402/demo/x402-arbitrum-sepolia-escrow.patch` to `resolveAuthCaptureDeployment` in `esm/chunk-3Q3OCMZC.mjs` only: add `eip155:421614 → { escrow 0x3e1e…f622, erc3009Collector 0xE96E…F8e3, permit2Collector 0x0, refundCollector 0x0 }`.
- A test asserts every other vendored file is byte-identical to the npm tarball (sha256 list committed), and that the patched function returns Diogo's addresses for 421614 and the stock ones elsewhere.
- Client, server and facilitator scheme classes are imported from the vendored copy and registered on the stock `@x402/core` 2.33.0 `x402Client` / `x402ResourceServer` / `x402Facilitator` (no `instanceof` coupling between copies; checked by the e2e test).
- **Fallback** if the vendored copy fights the stock core: our own ~250-line `auth-capture` client/server/facilitator scheme following `specs/schemes/auth-capture/scheme_auth_capture_evm.md`, verified by the same fork e2e test.
- `pnpm install` for the new importer runs **Friday**, never Sat 12:00 UTC to class D's rulings. Afterwards `git diff pnpm-lock.yaml` must show only the new importer, and all existing suites are re-run (section 9.6).

### 5.2 Escrow facilitator (`src/facilitator.ts`, port 4031)

- Stock auth-capture facilitator with `operators: [{ address: operator, operatorType: "custom" }]`, its own relayer key, RPC with `eth_simulateV1` (public Arbitrum Sepolia RPC).
- It relays only `operator.authorize`. Before sending it simulates and requires the escrow's `PaymentAuthorized` (hash, amount, collector, operator), payer balance −price, TokenStore +price, its own balance unchanged, `refundDeadline >= captureDeadline`, `now + maxTimeoutSeconds <= captureDeadline`. Our operator's `BadPayment` checks make any off-spec offer fail in simulation, so nothing is sent.
- Idempotent: a retry hits `PaymentAlreadyCollected` / `pays[h] != None` and returns the existing sale.
- It does not import or change `packages/facilitator/src/*`.

### 5.3 Escrow seller route (`src/seller.ts`, port 4032)

- A second express app, "Sage Research API (escrow)", reusing `answers.ts` and the class-A question pool. The class-D seller process and code are untouched.
- `new AuthCaptureEvmScheme({ collectOnlyRoutes: true })` from the vendored copy. `payTo` = seller payout address (escrow receiver), price = `vault.price()`.
- `extra`: `operatorType "custom"`, `captureAuthorizer = operator`, `paymentFlow "escrow"`, `captureMode "deferred"` (must be written out; the default `"sync"` strands the payment), `receiverAuthorizer 0x0`, `assetTransferMethod "eip3009"`, `feeRecipient 0x0`, fees 0/0, `name "USD Coin"`, `version "2"`, deadlines per 4.3.
- After the facilitator confirms, compute `paymentHash` locally with viem (cross-checked against `escrow.getHash` in tests), sign `Receipt(escrowVault, payer, paymentHash, responseHash)` with `seller/src/receipt.ts` pointed at the escrow vault's domain, keep one response per payment hash (N2-H1 rule), add the leaf `(payer, paymentHash, responseHash)` to the epoch tree and call `escrowVault.commitResponses` as on the exact rail.

### 5.4 Buyers (`src/buyer.ts`)

- Stock `@x402/fetch` `wrapFetchWithPayment` with an `x402Client` that has the vendored auth-capture client scheme registered. A pinned allowlist: only our operator and Diogo's escrow, only `captureMode "deferred"`, only `paymentFlow "escrow"`.
- `preApprovalExpiry = now + maxTimeoutSeconds`, random 32-byte salt (the receipt binds the response, so no salt binding is needed).
- Each buyer stores its PaymentInfo and receipt locally (`state/buyers/*.json`) so it can `reclaim` after expiry without us, and so a buyer can `openClaim` on the escrow vault.
- Known limit, both rails: an EOA with an EIP-7702 delegation makes USDC check the signature through ERC-1271 and the payment fails cleanly at `authorize`. Demo buyers are plain HD keys.

### 5.5 Keeper (`src/keeper.ts`)

- Reuses `keeper/src/plan.ts` `nextStep(facts)` read-only for the court steps, pointed at the escrow vault (identical ABIs for close, requestRandomness, drawSample, disclose, file, finalize, expire, replaceRefused). The plan's `distribute` and `release` steps map to `operator.settleBatch`.
- Payment infos come from the escrow's `PaymentAuthorized` logs filtered by `operator == ours`, joined with `EscrowSale(h, epoch, index)`. `settleBatch` in chunks of 40 (about 2.5M gas), each chunk simulated first; an entry that reverts in simulation is retried alone and reported.
- After settling, `retryVoid` every `VoidPending`.
- Case files: `ops/lib/flow` builder pattern with the escrow vault as the arbitrable (same CaseData). Kleros mode: Kleros EvidenceModule; ffwd mode: FfwdEvidenceModule.
- Alerts: any final outcome not settled within 1 day; any Held payment within 3 days of its `authorizationExpiry`.
- Spend caps as in the class-D keeper (`--max-spend`, `--max-topup`), separate key.

### 5.6 Keys

All escrow keys come from `BUYER_MNEMONIC` at a reserved range: 9100 deployer/keeper, 9101 seller payout, 9102 signer, 9103 facilitator relayer, 9200–9219 buyers. Before use, `grep` the repo to confirm the range is unused and add it to the key reservation notes. No escrow process ever sends from `DEPLOYER`, `FACILITATOR_PK`, `SELLER_A_PK` or `WATCHDOG_PK`, so nonces cannot collide with class D. `ops/lib/keys.ts` is not edited (it already exposes `buyerAccount(index)`).

### 5.7 Deploy script and template

- `script/DeployEscrowRail.s.sol` (fork first): vault with predicted recorder, operator, assert `vault.recorder() == operator`, `setTemplateId`, `fundFees`.
- Template: a new "Bellwether escrow" template with the same `data-mappings.json` (`getCaseData` on `{{arbitrableAddress}}`, same fields). Wording changes only: "the buyer's money is held in Kleros/Coinbase escrow `0x3e1e…` under operator X; `nonce` is the escrow payment hash". Run `packages/template/check.ts` against the fork deployment before registering. Fallback: reuse template 205 (its mapping already works for any arbitrable with this CaseData; only the wording is slightly off).
- VRF: `addConsumer(escrowVault)` on the existing native subscription, a sub-owner transaction done only after class D's VRF request is fulfilled (about Sat 13:22 UTC). One request costs about 0.00003 ETH from a sub holding about 0.0059.

## 6. Dashboard

Additive, behind a `rail: "escrow"` flag on the deployment entry; existing pages and their data paths do not change.

- **Escrow epoch view** `/escrow/[vault]/epoch/[n]`: the same dot grid, ruling badges, harm-rate gauge and timeline (the court data is identical), plus:
  - "Held in escrow" counter: the operator's TokenStore USDC balance, read live, with the TokenStore address linked to Arbiscan; and "USDC in Bellwether contracts: 0" (vault and operator balances).
  - The refund wave is driven by `EscrowSettled` events: each dot links to its settle tx, showing the `void` Transfer TokenStore → buyer and the `capture` Transfer TokenStore → seller.
  - A rail badge: "Escrow rail: Kleros x402 escrow (Diogo) + Coinbase commerce-payments". Fast-forward runs keep the "fast-forward (not Kleros)" label.
- Home: one card for the escrow class next to the exact-rail classes. ENS and the showcase do not aggregate the escrow vault's r̂ (cut, section 12).

## 7. Security

### 7.1 Who can move money

- **Escrowed USDC** moves only through the escrow. Only `info.operator` (our operator) can `capture` or `void`; a third party calling them directly reverts (fork-tested). The only paths into them are `settle` and `retryVoid`, both driven by `vault.outcome` and the payment's own expiry.
- **Capture** can only pay `info.receiver`, which `authorize` pins to the seller and the buyer signed. **Void** and **reclaim** can only pay the payer.
- **Signatures** cannot be redirected: the ERC-3009 nonce commits to every PaymentInfo field (operator, receiver, amount, expiries, fees, salt), and `receiveWithAuthorization` requires `msg.sender == collector`. A relayed duplicate has the same hash and reverts `PaymentAlreadyCollected`.
- **Fake sales are impossible**: only the operator records, and only in the transaction that pulls the full price into escrow.
- **Owners**: the operator has none. The vault owner can only `setTemplateId` (once, at deploy) and `withdrawFees` (ETH fee pool, only when no court is pending), as in v0.
- **No contract of ours ever holds USDC.** Invariant-tested.

### 7.2 Failure modes

| Case | Outcome | Who loses |
|---|---|---|
| Court timeout (no finalize by `sampledAt + 30 d`) | `vault.expire` → Ruled 1/1 → `settle` voids 100% | Seller only (fail-safe for buyers, as v0) |
| VRF never arrives | `expire` at `holdbackEnd + 7 d` (`Lapsed` if unclaimed) → 1/1 → full void | Seller |
| Every ruling refused (0), no spares left | `decided == 0` becomes 1/1 → full void (differs from Diogo's operator on purpose) | Seller |
| Late `rule()` after `expire` | Stored, changes nothing | Nobody |
| Keeper gone | Every step is permissionless (seller and buyers can run them). If nobody settles before `authorizationExpiry`, the buyer `reclaim`s 100% or anyone's `settle` voids 100% | Seller's share only |
| Operator bug or brick | Buyer `reclaim`s 100% after `authorizationExpiry` (at most `maxHold` ≈ 41 days) | Seller carries operator risk, buyer only waits |
| Vault owner key lost | Template set at deploy; otherwise audited epochs `expire` → full refund | Fee-pool ETH only |
| Buyer reclaims after expiry, then someone settles | `cap == 0` → marked Done, nothing moves | Nobody |
| Settle after expiry | Capture skipped, void 100% (same as `expire`) | Seller |
| Seller USDC-blacklisted | Its `capture` reverts, the sale stays Held; after expiry the buyer gets 100% | Seller |
| Buyer USDC-blacklisted | `void` caught → `VoidPending`, seller's capture lands; money stays in the TokenStore (Circle's freeze) | That buyer, by Circle |
| Caller starves `void` of gas | `VoidPending`; anyone calls `retryVoid` | Nobody |
| Off-spec 402 offer (receiver, fees, deadlines, collector, amount) | `authorize` reverts in the facilitator's simulation; no funds move | Nobody |
| Sale simulated in epoch e lands after `closeEpoch` | Recorded in e + 1; the epoch comes from the `Sale`/`EscrowSale` event, as on the exact rail | Nobody |
| Nested `authorize` through ERC-6492 / Multicall3 prepare calls | Blocked by `nonReentrant`; `recordSale` is recorder-only | Nobody |
| Seller equivocates | `proveEquivocation` on the escrow vault (Closed/InCourt) → 1/1; after Ruled/Settled the outcome is frozen, so settled and unsettled sales of one epoch always use the same r̂ | Seller |
| Micro-epochs, sybil self-buys | F7 kept; wash buying is the documented T1 limit, unchanged | Seller-side |

**Rounding**: `refund = floor(price × l / d)`, `capture = price − refund`, identical to v0 `distribute`; at most 1 base unit per sale in the seller's favour, and `captured + voided + reclaimed == price` per payment.

**What the design guarantees**: no buyer funds can be lost (worst case: locked until `authorizationExpiry`, then `reclaim`), and no seller funds can be lost while anyone settles within the 3-day slack; a seller who lets the deadline pass forfeits only its own share to buyers.

### 7.3 Class D isolation

- No edit to `BellwetherVault.sol`, its tests, `packages/{facilitator,seller,buyers,keeper}/src/*`, `packages/ops/lib/*`, `packages/ops/abi/*`, or the pnpm store's `@x402/*`.
- Separate keys (5.6), ports (4031/4032; class D uses 4021/4022), state and deployments files.
- One `pnpm install` Friday, then every existing suite re-run and green before anything else lands.
- No live escrow transaction between Sat 12:00 UTC and class D's rulings being executed. `addConsumer` only after class D's VRF fulfilment. The live escrow class files on court 8 only after class D's rulings, so it never competes for the same jurors.
- All real-network transactions (funding the 9100–9219 keys, `addConsumer`, deploys) need Wei Wei's explicit go; this workflow sends none.

### 7.4 Review

Before any live deploy: slither on the two new contracts; a manual pass against `docs/security/w1-review.md` F1/F2/F5/F8 and the night-2 findings (they are inherited through the copy, and the diff guard proves nothing else changed); a focused review of the operator and the vendored patch recorded in `docs/security/escrow-review.md`.

## 8. Effort

About 10 hours.

| Part | Hours |
|---|---|
| Port the probe into `src/escrow`, harden the operator (PayState, `retryVoid`, nonReentrant, auto-roll, `maxHold`), deploy script | 1.5 |
| Contract tests: unit, ported court tests, diff guard, fuzz, invariant, fork suite | 2.5 |
| `packages/escrow`: vendored patch + checksum test, facilitator, seller route, buyer | 2.5 |
| Keeper module (reusing `plan.ts`) and demo script | 1.5 |
| Fork end-to-end through the HTTP x402 stack (`eth_simulateV1` on anvil) | 0.5 |
| Template wording + `check.ts`, dashboard escrow view | 1.0 |
| `escrow-review.md`, README section, credits | 0.5 |

Schedule: contracts and fork tests Friday day; x402 glue and fork e2e Friday night; live run Saturday after class D's rulings (about 15:00–17:00 UTC) or Sunday morning; nothing after Sun 12:00 UTC except the recording.

## 9. Tests

All Forge runs one at a time (`-j1`-style, no parallel heavy builds; the CPUs are shared).

### 9.1 Unit (mocks: MockArbitrator, MockVRFCoordinator, `MockUSDC3009` test-only = MockUSDC + `receiveWithAuthorization` + `setBlacklisted`, and the vendored commerce-payments v1.1 escrow and collector)

- Vendor commerce-payments v1.1 at b748fdd (`AuthCaptureEscrow`, `TokenStore`, `TokenCollector`, `ERC3009PaymentCollector`, `ERC6492SignatureHandler`, `IERC3009`, `IMulticall3`) and solady `LibClone`/`ReentrancyGuardTransient` into `test/escrow/vendor/` (MIT); their runtime already matched the chain.
- `authorize`: every `BadPayment` condition one by one; payer forbidden list; duplicate; `preApprovalExpiry` passed; auto-roll of an overdue epoch; gas < 450k.
- `settle`: r̂ ∈ {0, 1/3, 1/2, 1}; unaudited release path; claimed epoch not settleable before outcome; not-final reverts; double settle reverts; reclaimed payment; after-expiry void-only; blacklisted seller (revert, later void-only); blacklisted payer (`VoidPending`, then `retryVoid` fails, then succeeds after unblacklist); gas-starved void → `retryVoid`.
- `recordSale` recorder-only; `outcome` for every status; constructor recorder mismatch; `release` state-only.

### 9.2 Parity

- **Diff guard**: a committed `test/escrow/vault-v02e.diff` (the expected unified diff from `BellwetherVault.sol`); a test (FFI-free: reads both files with `vm.readFile` and compares normalized hunks) fails if any other line differs.
- **Ported court tests**: the court-path tests of `BellwetherVault.t.sol`, `.edge`, `.v01`, `.w1`, `.night2` (claims, bonds, F7, F8, sampling, disclosure, equivocation, spares, expire/Lapsed, finalize) copied to `test/escrow/` with `settleX402` replaced by a `recordSale` helper. Money assertions move to the operator tests.
- **Differential fuzz**: same sales, VRF word and rulings through `BellwetherVault` and the escrow pair; assert the same sample, the same `(liable, decided)`, and per sale `captured == amount − refund` where `refund` is what `distribute` paid.

### 9.3 Fuzz and invariants

- For any price ≤ 2^96 and `0 ≤ l ≤ d ≤ 64`: `capture + refund == price`, `refund == floor(price × l / d)`.
- Invariant handler (authorize, close, VRF, claim, rule, finalize, expire, settle, retryVoid, reclaim, warp, blacklist): per payment `captured + voided + reclaimed + stillHeld == price`; TokenStore balance == Σ capturable; operator and vault USDC balances always 0; seller's received total ≤ Σ price × (1 − r̂) per epoch; no payment both captured and reclaimed.

### 9.4 Fork tests against the real escrow (anvil fork of Arbitrum Sepolia, pinned block, ports 8700–8799; skipped unless `ESCROW_FORK_URL` is set)

Real escrow `0x3e1e…`, collector `0xE96E…` and USDC; MockArbitrator and a pranked VRF coordinator; buyers sign real ERC-3009 authorizations.
- The 7 probe cases: audited epoch ruled 1/3 (seller 4 × 13,334, each buyer 6,666 back), unaudited release with full capture and Settled freezing equivocation, claimed epoch not capturable, expiry before ruling (via `settle` and via `reclaim`), court timeout full refund, blacklisted payer does not block the seller, bad payments rejected and `recordSale` recorder-only.
- Added: `paymentHash` from viem equals `escrow.getHash`; third party `escrow.capture`/`void` reverts; authorize after `preApprovalExpiry` reverts; `retryVoid`; a 40-payment `settleBatch` under 3M gas; a run with KlerosCore impersonated (`rule` from the real arbitrator address) and real `arbitrationCost` for court 8.

### 9.5 Off-chain

- vitest: vendored-file checksums and the patched resolver; facilitator rejects every off-spec field, an unknown operator and an expired pre-approval; settle idempotence; receipt digest equals `escrowVault.receiptDigest`; keeper chunking and simulation-skip logic.
- `scripts/e2e-fork.sh` (anvil 1.5.1, port 8743): deploy, start facilitator and seller, 6 buyers pay over HTTP through the vendored client, the facilitator's `eth_simulateV1` checks pass, close, VRF, sample, disclose, file, ffwd rulings, finalize, `settleBatch`, report. This is the acceptance gate for any live run.

### 9.6 Regression

After `pnpm install` and after the last commit: the whole existing Forge suite (`packages/contracts`), and the facilitator, seller, buyers, keeper, ops, ffwd and web test suites, all unchanged and green. `forge build --sizes` must still show `BellwetherVault` at 24,501 bytes.

## 10. Demo plan

### 10.1 Fork rehearsal (Friday night, no real transactions)

`packages/escrow/scripts/e2e-fork.sh` with ffwd rulings; its report (`data/escrow-report-fork.json`) is the script for the live run and the fallback recording.

### 10.2 Live: a small escrow class "E" on Kleros court 8 (Sat after class D's rulings, about 15:00 UTC; or Sun morning)

- Config: price 0.02 USDC, k = 3, spares 1, `auditBps 10000` (every epoch audited, no claim bond needed), epochDuration 3600 s, holdback 7200 s, closed early by the seller at 9 sales (F7 allows it once n ≥ k).
- 9 buyers (HD 9200–9208) ask the class-A showcase questions through the escrow seller; the planted cheat mix as class D (about half cheats).
- On screen: the USDC sits in the operator's TokenStore; the seller's balance does not move; vault and operator hold 0 USDC.
- Close, VRF (one request), sample, disclose, file 3 disputes with one Case file each, AI-juror rulings, finalize, one `settleBatch`. Example at r̂ = 1/3: each sale captures 0.013334 USDC to the seller and voids 0.006666 USDC back to the buyer from escrow, including the 6 buyers never sampled.
- Expiry and reclaim are shown from the fork recording (they take 40 days live).

**Cost estimate (Arbitrum Sepolia, testnet)**

| Item | ETH | USDC |
|---|---|---|
| Fee pool: (k + spares) × 0.00081 | 0.0032 (unused part withdrawable) | |
| VRF request (native sub) | ~0.00003 | |
| Deploy vault (~5M gas) + operator (~1.3M) + template + setTemplateId | ~0.0006 | |
| 9 authorizes (~340k gas each, relayer) | ~0.0004 | |
| Keeper court steps + 3 Case files + settleBatch | ~0.0004 | |
| Buyer funding (9 × 0.02, returned to our own wallets by capture/void) | | 0.18 |
| **Total** | **≈ 0.0047** (of which ≈ 0.0008 recoverable) | 0.18 |

Funding comes from `DEPLOYER` (about 0.043 ETH, 34 USDC before class D; class D's worst case is about 0.01 ETH), as one funding transaction batch approved by Wei Wei after class D's rulings.

### 10.3 Fallbacks

- If court 8 is slow or class D overruns: the same run with a MockArbitrator ffwd vault (rulings by the Claude juror bot, labelled "fast-forward (not Kleros)"), about 25 minutes, about 0.0015 ETH.
- If the live run is not green by Sat 22:00 UTC: show the fork report and recording plus the live `authorize` transactions only.
- If the x402 HTTP glue slips: the demo script relays buyer-signed payloads to `operator.authorize` directly, labelled "x402 auth-capture payload, relayed by script".

Pitch on stage: direct payment is the default rail (Fortunato: that is what people want today); escrow is the stronger buyer guarantee, and the same court, sample and r̂ drive both. Credit Diogo and Coinbase.

## 11. Operational checklist (live, after Wei Wei's go)

1. Class D rulings executed and distributed; class-D keeper idle.
2. Fork e2e green on a fresh fork of the current block; all regression suites green.
3. Fund keys 9100–9103 and buyers 9200–9208 from DEPLOYER.
4. Deploy (script), register template, `setTemplateId`, `fundFees`, `addConsumer`.
5. Start escrow facilitator (4031) and seller (4032); buyers pay; keeper `--class E`.
6. After settle: `withdrawFees` leftover to DEPLOYER; record the report and Arbiscan links in `docs/live-demo.md`.

## 12. What's cut

- No change to the exact rail or to vault A/B; the escrow rail is a second, independent court per seller (own sample, r̂, fee pool, VRF consumer, template). Its r̂ is not merged into ENS records or the showcase.
- No post-capture `refund` path (no refund collector deployed), no Permit2 collector, no fees, no `charge`.
- No Diogo SDK dependency and no dispute window/`payerAccept`/`merchantRefund` (Bellwether's court replaces them).
- No Uniswap conversion of escrow refunds.
- No shared abstract base for the two vaults until after the hackathon (it would touch `BellwetherVault.sol`); the diff guard covers the gap.
- No live demonstration of expiry/reclaim (fork only).
- Cut order if late: dashboard escrow view → live Kleros class (keep ffwd live) → live entirely (fork recording) → HTTP glue (script relay). The escrow rail as a whole goes before ENS, per PLAN-UPDATES.

## 13. How the three angles scored

| Criterion | A: operator is the court (slimmed vault copy + lens) | **B: court-only vault + keyless operator (chosen)** | C: one-epoch demo operator |
|---|---|---|---|
| No funds lost or stuck | Good (reclaim backstop); money and court logic in one contract | **Good**: keyless operator, no USDC in our contracts, reclaim backstop, `retryVoid` | Good, but no spares; refusals count liable; equivocation unprovable |
| Really shows escrowed refunds | Yes | **Yes** | Yes |
| Reuse of Kleros/Diogo pieces | Escrow, collector, patch, `authorize` ABI | **Same, plus the full Bellwether court unchanged** | Escrow, collector, `authorize` ABI; own x402 code |
| Effort (target ≤ 10 h) | ~14 h | **~10 h** (prototype built, 7/7 fork tests) | ~16 h |
| Risk to class D | None (new files) | **None** (new files, vendored patch, separate keys) | None |
| Size / complexity | 23,582 bytes, ~1 KB margin, needs a lens | **22,293 + 5,851 bytes, 2.3 KB margin** | Small |
| Demo clarity | Good | **Good**: same court story, money visibly never leaves escrow | Good, but "demo-scale" caveats on stage |

Taken from the others: from A, the settled-state idea and the "keep the copy honest" controls (diff guard, differential fuzz); from C, the strict class-D isolation (vendored patch instead of a store patch, reserved key range, separate ports), the retryable void, and the report that proves every refund is a Transfer from the TokenStore.
