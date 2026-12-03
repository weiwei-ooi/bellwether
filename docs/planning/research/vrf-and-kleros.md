# VRF v2.5 and Kleros v2 integration (2 Dec 2026)

Checked 10:58 UTC, Arbitrum Sepolia block 334431729. **V** = verified (on-chain or official docs/code), **U** = unverified.

## 1. Chainlink VRF v2.5
- Coordinator `0x5CE8D5A2BC84beb22a398CCA51996F7930313D61` **V** (docs and code on-chain). LINK: `0xb1D4538B4571d411F07960EF2838Ce337FE1E80E`.
- One key hash, the 50 gwei lane: `0x1770bdc7eec7771f7ba4ffd640f34260d7f095b79c92d34a5b2551d6f6cfd2be` **V**.
- `s_config` on-chain **V**: maxGasLimit **2,500,000**, native premium 60 %, `MAX_NUM_WORDS` 500, 100 consumers.
- **Native ETH funding works** **V**. Kleros' sub holds 0.067 ETH natively and pays with `nativePayment=true`.
- Script setup with viem, each call simulated OK **V**:
  1. `createSubscription()`. Take `subId` (a **uint256**) from the `SubscriptionCreated(uint256 indexed subId, address owner)` log. The simulated return value differs from the mined one, because the id depends on the blockhash.
  2. `fundSubscriptionWithNative(subId)`, payable.
  3. `addConsumer(subId, vault)`.
  4. Check with `getSubscription(subId)`.
- Request: `extraArgs = VRFV2PlusClient._argsToBytes(ExtraArgsV1({nativePayment:true}))` **V** (docs).
- **Latency: 1 to 4 s** with 3 confirmations, across 15 of the last day's requests, all successful **V**. A native request with 100k gas cost about 1e-5 ETH.
- Gotchas:
  - **Pin `@chainlink/contracts@1.5.0`.** Version 2.0.0 (24 Nov 2026) moved `vrf/dev/VRFConsumerBaseV2Plus.sol` to `vrf/VRFConsumerBaseV2Plus.sol`, so the import paths in the docs break **V** (checked in the tarballs). 1.5.0 ships `VRFCoordinatorV2_5Mock` for tests.
  - The base contract brings `ConfirmedOwner` (`owner()`), so don't declare your own `owner`.
  - A callback that runs out of gas is still charged and never retried. Requests stay pending for at most 24 h if the balance is too low (docs). So `fulfillRandomWords` stores the word only (gas limit ~100k), and the indices are drawn in a separate transaction.
  - Fund **≥0.05 ETH**. The docs' minimum buffer is about 50 gwei × (200k + gas limit) × 1.6. Whether that applies to native balances: **U**.

## 2. Kleros v2 testnet, custom IArbitrableV2
**Top gotcha: the event shape differs by deployment.** Testnet emits the **5-argument** event:

`DisputeRequest(IArbitratorV2 indexed _arbitrator, uint256 indexed _arbitratorDisputeID, uint256 _externalDisputeID, uint256 _templateId, string _templateUri)`, topic0 `0x8bd32f43…`

- Receipts for cases 218, 221 and 225 contain it **V**.
- The cloned `kleros-v2` dev branch, its subgraph and the **devnet** use the 3-argument version (`0xee1017dc…`).
- kleros-x402 and kleros-8183 vendor the 5-argument interface. **Copy theirs.**
- **Plan change:** the vault needs an event-version flag in its constructor (or should emit both) to run on testnet and devnet.

### Filing a dispute
- **createDispute:** `createDispute{value: cost}(2, abi.encode(uint256(8), uint256(3), uint256(1)))`. The three words are court, jurors and DisputeKitClassic (x402 deploy script). `arbitrationCost` = **0.00081 ETH** **V**.
  - **Pay exactly the cost.** KlerosCore sets `nbVotes = fee / feeForJuror`, so overpaying adds jurors (**V** in the code, **U** on the testnet build).
  - Real creation transactions used 670 to 800k gas, so k=5 in one transaction is about 4M gas, which is fine.
- **Event the UI needs**, emitted by the vault in the same transaction: `DisputeRequest(arbitrator, id, id, templateId, "")`.
  - Set **externalId = core id** (the x402 pattern). Testnet evidence is keyed by `_externalDisputeID` **V**: recent `Evidence` logs use DisputeResolver's local ids 120–122.
  - Devnet evidence takes the core id, so making them equal works on both.
- **Template:**
  - Call `DisputeTemplateRegistry(0xe763d31Cb096B4bc7294012B78FC7F148324ebcb).setDisputeTemplate(tag, templateJson, mappingsJson) returns (uint256)` in the constructor. Recent template ids are 201–204. The template can't be changed without redeploying.
  - Mapping: a single `abi/call` to `getCaseData(uint256)` that returns a named struct, with `address:"{{arbitrableAddress}}"` and `args:["{{disputeID}}"]`.
  - Template fields: `arbitratorChainID:"421614"`, `arbitratorAddress: KlerosCore`, `policyURI:"/ipfs/CID"`, answers `0x1` and `0x2`.
  - Don't add a refuse answer (the court prepends ruling 0). Don't put literal `{{ }}` in the text (mustache blanks the case). Amounts render in base units, so return a formatted string as well (kleros-skills).
- **Evidence:**
  - Call `EvidenceModule(0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397).submitEvidence(uint256 _externalDisputeID, string)`. Anyone can call it.
  - The string is **JSON** `{name, description, fileURI?, fileTypeExtension?}`.
  - **Not `title`** (it indexes with a null name) and **not a bare `/ipfs/` URI** (disputant-cli `evidence.ts`).
- **rule() and executeRuling:**
  - The Kleros keeper `0xeea4c57d0281fafdcdb4fc645d2bf169265d5f13` calls `KlerosCore.executeRuling(uint256)` automatically (~197k gas) **V**.
  - Core sets `ruled=true`, then calls `rule()` without try/catch. `keeperBot.ts` runs `staticCall` first and **skips any dispute whose rule() reverts**.
  - So `rule()` should only check `msg.sender == arbitrator`, accept rulings 0, 1 and 2, store the ruling and emit `Ruling`. Compute r̂ and run `distribute` in separate permissionless calls (the x402 `executeRuling` pattern).
  - `passPeriod` and `executeRuling` are permissionless, so we can call them ourselves as a backup.
- **Court 8 on-chain** **V**:
  - Periods [900, 2700, 1800, 2700] s. hiddenVotes true, minStake 11,000 PNK, feeForJuror 0.00027 ETH, parent court 7.
  - Cases 216–225 were all ruled within **1.12–1.43 h**.
  - **Latest ruling: case 225**, created 07:31 UTC today and ruled ~08:51 UTC (about 2.1 h before this check).
  - Case 220 got ruling 0.
  - `0x4c36FFA35Ce17CbDEeEB3582288828B933faCbA5` filed 6 of the last 10 cases, so we compete with it for the same juror(s). Whether the juror can absorb 8 of our cases at once: **U**.
- **Case 192** (kleros-x402): the AI juror refused because **it failed to read the template**, even though the page rendered. The smoke test must read the juror's justification. Use the 8183 policy line "non-disclosure is a reject, never a refuse-to-arbitrate".

## 3. KlerosCoreRuler
- Self-deploying works: Kleros' `deploy/00-home-chain-arbitration-ruler.ts` deploys it with no permissions **V**. The only existing deployment is on Arbitrum One.
- The constructor calls `_disableInitializers()`. Deploy the implementation, then `new UUPSProxy(impl, abi.encodeCall(initialize, ...))`.
- `initialize(address _owner, IERC20 _pinakion, uint256[4] _courtParameters, IRatesConverter _ratesConverter)`:
  - The array is `[minStake, alpha, feeForJuror, jurorsForCourtJump]`.
  - Kleros used `[0, 10000, 1e17, 16]`, which makes **3 jurors cost 0.3 ETH**. Use `feeForJuror` = 1e12.
  - For ETH fees, testnet PNK and `address(0)` for the converter should do; the converter is only used for ERC-20 fees (**U**).
  - Dependencies: pragma ^0.8.28, Kleros' `UUPSProxiable`, `Initializable`, `SafeERC20` and `Constants`.
- Only court 1 exists, so court 8 in extraData falls back to it **V**. Cost = feeForJuror × jurors, refunded to the ruler.
- `createDispute` reverts with `RulingModeNotSet` until a mode is set. **The first caller of `changeRulingModeTo*(vault)` becomes that vault's ruler**, so call it right after deploying.
- The automatic modes call `rule()` **inside** `createDispute`, before the vault knows the id. Use **manual** mode (`executeRuling(id, r, false, false)`) or `getNextDisputeID()`. `automaticRandom` never returns 2.
- Alternative: the 60-line `MockArbitrator` in kleros-8183 `test/mocks`.

## Sources
- Chainlink docs:
  - https://docs.chain.link/vrf/v2-5/supported-networks.md
  - https://docs.chain.link/vrf/v2-5/getting-started.md
  - https://docs.chain.link/vrf/v2-5/overview/subscription.md
  - https://docs.chain.link/vrf/v2-5/subscription/create-manage
- npm `@chainlink/contracts` 1.5.0 and 2.0.0 tarballs.
- RPC `https://sepolia-rollup.arbitrum.io/rpc`. Transactions: case 225 creation `0xcb64f72f…`, case 225 ruling `0x0b9cc6ad…`, case 218 creation `0x9a5da537…`.
- `/tmp/claude-0/repos/`:
  - `kleros-v2` (dev 040e0c0): interfaces, devtools, `deployments/arbitrumSepolia`, `subgraph/core/src/entities/Dispute.ts`, `scripts/keeperBot.ts`
  - `kleros-x402` and `kleros-8183`: README, `src`, `template`, `script`
  - `kleros-disputant-cli` `docs/spec/01-onchain-reference.md` §5–7
  - `kleros-skills` `case-format.md`
