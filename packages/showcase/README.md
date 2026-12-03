# @bellwether/showcase

Night-1 showcase data for the demo seller **Sage Research API** (short answers about Ethereum standards, one cited source each).
The cheat is a **misattributed real citation**: the answer is right, but the cited section's text does not support it.

| file | what |
|---|---|
| `data/question-pool.json` | 27 questions; for each, a correct and a wrong source section with a verbatim excerpt (<=150 words) and a line-range permalink at the pinned ERCs/EIPs commits |
| `data/answers-<smoke\|A\|B>.json` | per-sale plan (question, cheat flag), the answer, citation, responseHash, judge label and attempt history; `summary` has agreement rates |
| `data/<class>/responses/sale-NNN.json` | the exact bytes the seller signs and pins (responseHash = keccak256 of the file) |
| `data/<class>/evidence/sale-NNN.json` | the Kleros evidence document (`name`, `description`) pinning the cited excerpt |
| `src/format.ts` | `buildResponse`, `serializeResponse`, `responseHash`, `hashBytes`, `buildEvidence`, `serializeEvidence` |
| `src/ipfs.ts` | `uploadToIpfs(bytes, filename)` -> `/ipfs/<cid>` with gateway read-back |

Canonical response serialization: `JSON.stringify({schema, seller, question, answer, citation: {title, url}})` in that key order,
no whitespace, no trailing newline, UTF-8. Check a file with `cast keccak "$(cat data/A/responses/sale-017.json)"`.

```
pnpm build-pool                 # needs clones of ethereum/ERCs and ethereum/EIPs in /tmp/claude-0/sources
NODE_USE_ENV_PROXY=1 pnpm gen smoke|A|B   # cached: reruns make no API calls
NODE_USE_ENV_PROXY=1 pnpm upload-docs     # pins template/policy.md + agreement.md -> template/cids.json
```

Classes (seed `bellwether-night1`): smoke 3 sales (sale 0 cheats), A 150 sales (60 cheats), B 60 sales (6 cheats).
Answers: `claude-haiku-5-5`; independent support check: `claude-sonnet-5-5` with the court policy plus a strict
"every claim must be in the excerpt" rule; any sale whose label disagrees with its cheat flag is regenerated.
