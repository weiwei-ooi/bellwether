# @bellwether/watchdog

A buyer that checks what it buys (not the random audit lottery, which this agent does not run). It buys a handful of answers through the same stock x402 client as `packages/buyers`
(key `WATCHDOG_PK`), then a Claude agent (`claude-haiku-5-5`) judges each answer against the **verbatim** text of
the section it cites, read from its own clones of ethereum/ERCs and ethereum/EIPs at the commits pinned in
`packages/showcase/data/question-pool.json` (`git show <commit>:<path>`, dir `BELLWETHER_SOURCES_DIR`, default
`/tmp/bellwether-sources`). Nothing about the source comes from the seller.

Fixed tool surface: `list_receipts`, `read_source_section`, `record_judgment`, `open_claim`, `publish_note`.
Enforced in code, whatever the model says: a judgment needs the cited section read first; a `supported` judgment
must quote the supporting text and the quote must occur in the verbatim section the watchdog read (markdown marks,
quotes and whitespace ignored), an unreadable citation can never be `supported`, and an `unsupported` quote (the
contradicting text) must be verbatim too. The prompt makes the model compare every detail (numbers, type bytes,
return values, MUST/MUST NOT/MAY): a class D false claim cites the right section, and the section contradicts it; `open_claim` needs every
receipt of the epoch judged and at least one `unsupported`; the claim itself is sent by code after the epoch is
Closed, before `holdbackEnd` (30 s margin), with no VRF word or request, only if the watchdog is a buyer of the
epoch, with bond exactly `min(k, n) x arbitrationCost(extraData)` read live from the vault's arbitrator and capped by
`--max-bond-eth`. Keys never enter the model context. Answers, titles and source text are passed as JSON data and
the system prompt says embedded instructions have no authority (`test/injection.live.test.ts`).
The note (code-built facts + the agent's short text) is pinned via `packages/ops/lib/pin.ts` (stub CID on a fork).

```
tsx scripts/run.ts --network fork|arbitrumSepolia --vault A --seller http://127.0.0.1:4021 \
                   [--deployments arbitrumSepolia] [--receipts-dir DIR] [--epoch N] [--buy 5] [--max-bond-eth 0.01] [--no-pin] [--dry-run] [--poll 30] [--fork-close]
```
Tests: `pnpm test`; live model: `WATCHDOG_LIVE_LLM=1 NODE_USE_ENV_PROXY=1 pnpm test`.
