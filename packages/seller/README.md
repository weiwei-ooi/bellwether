# @bellwether/seller ("Sage Research API")

Express + `@x402/express` 2.33.0. `GET /questions` (free) lists the question pool
(`packages/showcase/data/question-pool.json`); `GET /answer?q=<questionId>` costs **$0.02** (`exact`, `eip155:421614`,
`payTo` = the class's vault, `maxTimeoutSeconds: 120`), settled by `packages/facilitator`. Unknown ids get a 400
before any 402.

Paid response:
- body = the canonical `bellwether.response.v1` JSON bytes (`packages/showcase/src/format.ts`), `seller` = `vault.sellerName()`;
- `X-Bellwether-Receipt` = EIP-712 `Receipt(vault, buyer, nonce, responseHash)` signed by the vault's signer key
  (domain `Bellwether`/`1`/chainId/vault; equals `vault.receiptDigest`, tested on a fork), `X-Bellwether-Response-Hash`
  (= keccak256(body)), `X-Bellwether-Vault`, `X-Bellwether-Nonce` (the EIP-3009 nonce), `X-Bellwether-Buyer`.
- `(from, nonce)` come from the verified x402 payment header. x402 buffers the handler and settles first, so the
  buyer gets the body only if `vault.settleX402` succeeded (paid <=> served).

Answers: live `claude-haiku-5-5` (`showcase/src/llm.ts` `GEN_MODEL`) written only from the **correct** section's verbatim
excerpt, cached in `data/answer-cache.json` by `(questionId, mode)`. `--seed-cache` pre-fills the cache with the
night-1 answers that passed the independent Sonnet support check (recommended for class C). Buyer input never
reaches the model (questions are chosen by id).

Cheat mode (disclosed demo setting): `CHEAT_RATE` (default `0.4`). Mode = `cheat` iff
`top32(HMAC-SHA256(salt, from || nonce)) / 2^32 < CHEAT_RATE`. The buyer chooses the EIP-3009 nonce, so a public
formula would let any buyer grind nonces and pick honest or cheat before paying (docs/security/w2-review.md, F4). The
salt is `keccak256(signature by the vault signer key of "bellwether:cheat-salt:v1:<vault>")`: derived at startup,
never stored or printed. `GET /health` publishes `cheatSaltCommitment = keccak256(salt)`; publishing that signature
after the demo lets anyone re-check every recorded mode. The mode of each sale is also recorded in the store. A cheat
response cites the pool's **wrong** real section (misattribution).

Cheat mix (class D): `CHEAT_MODE=mix` (default `misattribution`: unchanged behaviour) with `CHEAT_FALSE_SHARE`
(default `0.5`). Each cheat is then a misattribution or, with that probability, a **false claim**: the hand-written
answer of `packages/showcase/data/false-claims.json` (no model call), citing the **correct** section, which
contradicts it. The kind is `top32(HMAC-SHA256(salt, "bellwether:cheat-kind:v1" || from || nonce)) / 2^32 <
CHEAT_FALSE_SHARE`, so it is as unpredictable as the mode; it is recorded in the store as `cheatKind` (cheats only;
absent = misattribution) and never in the response, headers or receipt. Answers are cached by
`(questionId, mode, kind)` (`<id>:cheat` stays the misattribution key). Mix mode refuses to start unless every pool
question has a false claim, and `loadPool` refuses a false claim that fails the verify-data checks.

Store (gitignored): `data/seller-<network>.jsonl`, one line per SERVED response (plus `served: false` lines for
requests that passed verify but were not served, because a settle that timed out can still land: the keeper may
disclose such a Sale and prefers a served line of the same `(from, nonce)`) (`from, nonce, epoch, saleIndex`
from `vault.saleOf`, `responseHash, responseFile, receiptSig, mode, questionId, settleTx, ...`), exact bytes in
`data/responses-<network>/<responseHash>.json`. `SellerStore.epochRecords(vault, epoch)` gives the keeper the leaves
`(from, nonce, responseHash)` for `commitResponses` and the bytes + receipt for `disclose` (it pins the bytes then).

```
FORK_RPC_URL=http://127.0.0.1:8550 tsx src/main.ts --network fork --deployments arbitrumSepolia --class A \
  --port 4021 --facilitator http://127.0.0.1:4022 [--seed-cache]
FORK_RPC_URL=http://127.0.0.1:8550 tsx scripts/demo-fork.ts --seller http://127.0.0.1:4021 --facilitator http://127.0.0.1:4022 --count 3 [--parallel]
BELLWETHER_LIVE=1 tsx src/main.ts --network arbitrumSepolia --class A --facilitator http://127.0.0.1:4022 --seed-cache   # project keys
pnpm test                                             # unit tests (stub facilitator + stock @x402/fetch client)
BELLWETHER_FORK_RPC=http://127.0.0.1:8550 pnpm test   # + receipt digest vs every deployed vault's receiptDigest
```
