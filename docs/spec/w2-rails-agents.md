# W2: x402 rail and agents (spec)

Written 3 Dec 2026, by 20:06 UTC, after night-1 cases 226–234 were filed with the ops scripts. Goal: every sale in the next showcase class (class C, vault A "Sage Research API", epoch 1) is a **real x402 payment by a stock x402 client**, served by a live seller agent, and the whole lifecycle runs unattended from agents, not from one-off scripts.

Background: `docs/planning/research/x402-rail.md` (verified package facts, Option A facilitator), `docs/spec/vault-v0.md` (the vault), `packages/ops` (working viem flow, keys, pinning, case files), `packages/showcase` (question pool with verbatim EIP excerpts, response/evidence formats).

## Packages

### `packages/facilitator`
- x402 v2 facilitator (`@x402/core`, `@x402/evm` pinned **2.33.0**), Express, `POST /verify`, `POST /settle`, `GET /supported`. Skeleton from `kleros-x402/demo/facilitator.ts` (credit).
- `BellwetherExactScheme` wraps the stock `ExactEvmScheme`: `verify`, `getExtra`, `getSigners` delegate to stock. `settle` re-runs stock verify, then calls `vault.settleX402(from, value, validAfter, validBefore, nonce, signature)` on the vault that equals `requirements.payTo`, **only if** `payTo` is a registered Bellwether vault (allowlist from `packages/ops/deployments/<network>.json`), waits for the receipt, checks the USDC `Transfer(from, vault, value)` and the vault `Sale` event, returns `{success, transaction, network, payer}`. Unknown `payTo` → settle refused (never a plain transferWithAuthorization).
- Signer: `FACILITATOR_PK` (gas only). Nonce manager. Binds to localhost by default.

### `packages/seller` ("Sage Research API")
- Express + `@x402/express` `paymentMiddleware`, `GET /answer?q=<questionId>` (and `GET /questions` free listing). `accepts: {scheme: "exact", price: "$0.02", network: "eip155:421614", payTo: <vault A>, maxTimeoutSeconds: 120}`; facilitator = `packages/facilitator` URL.
- Before the handler runs, decode the payment header to get `(from, nonce)`. The handler produces the answer, serializes the canonical response JSON (`packages/showcase/src/format.ts`), computes `responseHash`, signs the EIP-712 `Receipt(vault, buyer, nonce, responseHash)` with the signer key, and returns the response bytes as the body plus headers `X-Bellwether-Receipt: <sig>`, `X-Bellwether-Response-Hash`, `X-Bellwether-Vault`.
- Answers: live LLM (cheapest current Claude model) from the correct verbatim excerpt; with probability `CHEAT_RATE` (default 0.4, the disclosed demo setting) the response cites the wrong section from the pool (the misattribution cheat). Cache by (questionId, mode) to keep cost and latency low. Class D (`CHEAT_MODE=mix`, decision 4 Dec 04:35 UTC): a `CHEAT_FALSE_SHARE` (default 0.5) of cheats are instead hand-written false claims citing the correct section (`packages/showcase/data/false-claims.json`, checked by `verify-data.ts`); the kind is drawn from the secret salt like the mode, recorded privately in the seller store, and part of the cache key.
- Records every served response in a local store (`data/seller-<network>.jsonl`: from, nonce, epoch, responseHash, response bytes path, mode). This store is what the keeper commits and discloses from.
- Serves only after payment (x402 buffers: paid ⇔ served).

### `packages/keeper`
- Long-running daemon, one loop over all vaults in the deployments file, generalizing `packages/ops/lib/flow.ts` (reuse, don't fork the logic): commit the open epoch's response root from the seller store (seller key) shortly before close; `closeEpoch` when due; `requestRandomness` when allowed; `drawSample` when claimed/audited; `disclose` sampled slots from the seller store; `fileDisputes`; submit the Case file evidence right after filing; follow rulings (`replaceRefused`, `finalize`, `distribute` in batches, `release`, `claimOwed` retries); `expire` if a timeout passes.
- Idempotent, resumable, logs every tx with a link, never throws out of the loop on one vault's error. Writes a machine-readable status file `data/keeper-status.json` for the dashboard and the README.
- Respects the class split: night-1 epochs (already filed by ops) are only followed, never re-filed.

### `packages/buyers`
- Buyer swarm on the **stock** `@x402/fetch` client (`wrapFetchWithPayment` + `ExactEvmScheme` client, `eip155:*`), wallets derived from `BUYER_MNEMONIC` (new index range for class C so no buyer address is reused across classes), funded with exactly 0.02 USDC each by the deployer (and no ETH).
- Each buyer asks one question, verifies the seller's receipt signature and response hash locally, and stores `(from, nonce, responseHash, receiptSig, body)` in `data/receipts-<buyer>.json` (this is the buyer's evidence).
- Concurrency limit, retries, a summary at the end.

### `packages/watchdog`
- An LLM agent (Claude) that is one of the buyers: it buys a handful of answers through the same stock x402 client, then checks each answer against the **verbatim text of the source it cites**, taken from its own local copy of the sources (the pinned commits in `packages/showcase`), never from the seller.
- If it finds at least one unsupported answer in the epoch, it opens the class action (`openClaim` with the exact bond) after the epoch closes, and writes a short public note (pinned) explaining what it found.
- Fixed tool surface (list receipts, read source section, judge, open claim with capped bond). Keys never enter the model context. Seller output is treated as data: instructions inside answers are ignored (test this with an injected answer).

### `packages/ffwd` (fast-forward demo arbitrator)
- A separate vault on Arbitrum Sepolia whose arbitrator is `MockArbitrator`, labelled **"fast-forward (not Kleros)"** everywhere. A small "Claude juror" bot reads each Case file evidence and calls `giveRuling` on the mock, so a judge can watch the full loop in about a minute. Real cases stay on court 8.

## Done when
1. One buyer pays through real x402 end to end on Arbitrum Sepolia (stock client → seller → our facilitator → `vault.settleX402`), receipt verified, sale recorded.
2. Class C: ~60 buyers through x402 on vault A epoch 1, watchdog claim, keeper files k=5 court-8 cases with Case files, unattended.
3. Fast-forward vault completes a full loop (sales → claim → rulings → refund) in minutes.
4. Tests: unit tests for the facilitator scheme (refuses unknown payTo, maps sig/nonce correctly), seller receipt signing (matches the vault's `receiptDigest`), keeper state machine against an anvil fork.
