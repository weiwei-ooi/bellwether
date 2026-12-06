# @bellwether/showcase

Night-1 showcase data for the demo sellers **Sage Research API** (smoke, A) and **Atlas Data API** (B): short answers about Ethereum standards, one cited source each.
The cheat is a **misattributed real citation**: the answer is right, but the cited section's text does not support it.
Class D adds a second cheat kind, the **false claim**: the answer cites the right section but states something that section contradicts.

| file | what |
|---|---|
| `data/question-pool.json` | 27 questions; for each, a correct and a wrong source section with a verbatim excerpt (<=150 words) and a line-range permalink at the pinned ERCs/EIPs commits |
| `data/false-claims.json` | class D: one hand-written false claim per pool question (no LLM): `cites` = the correct section, `falsePart` = the false statement in the answer (absent from the excerpt), `contradictedBy` = a verbatim substring of the cited excerpt that refutes it. A separate file, so the night-1 pool stays byte-identical |
| `data/answers-<smoke\|A\|B>.json` | per-sale plan (question, cheat flag), the answer, citation, responseHash, judge label and attempt history; `summary` has agreement rates |
| `data/<class>/responses/sale-NNN.json` | the exact bytes the seller signs and pins (responseHash = keccak256 of the file) |
| `data/<class>/excerpts/sale-NNN.json` | the verbatim excerpt (title, permalink, repo, commit, path, lines) of the section the response cites |
| `src/format.ts` | `buildResponse`, `serializeResponse`, `responseHash`, `hashBytes`, `buildCaseFileEvidence`, `serializeEvidence` |
| `src/false-claims.ts` | `loadFalseClaims`, `falseClaimProblems` (the checks verify-data.ts and the seller's loadPool run) |
| `src/ipfs.ts` | `uploadToIpfs(bytes, filename)` -> `/ipfs/<cid>` with gateway read-back |

Canonical response serialization: `JSON.stringify({schema, seller, question, answer, citation: {title, url}})` in that key order,
no whitespace, no trailing newline, UTF-8. Check a file with `cast keccak "$(cat data/A/responses/sale-017.json)"`.

Evidence: each filed dispute gets exactly ONE evidence item, the self-contained **Case file** (`buildCaseFileEvidence`,
submitted by `packages/ops` right after filing): name `Case file: sale <i> of <n>`, and a description with seller,
vault, buyer, nonce, amount, the promise, the question, the answer verbatim, the citation, the verbatim excerpt, the
responseHash and the response's IPFS link, plus `fileURI` = the pinned response. It is built from the response file
(hash-checked) and its excerpt file, and never carries the intended honest/cheat label. The court UI may fail to
resolve the template's data mappings and the AI juror may not open IPFS links, so the case must be judgeable from the
template's static text plus this one item.

```
pnpm build-pool                 # needs clones of ethereum/ERCs and ethereum/EIPs in /tmp/bellwether-sources
NODE_USE_ENV_PROXY=1 pnpm gen smoke|A|B   # cached: reruns make no API calls
pnpm verify [--print A:17]      # offline: hashes, sellers, excerpts (vs source clones) and case files of all classes,
                                #   and every false claim (right section, refuting text verbatim); --print false:<questionId>
NODE_USE_ENV_PROXY=1 pnpm upload-docs     # pins template/policy.md + agreement.md -> template/cids.json
```

Classes (seed `bellwether-night1`): smoke 3 sales (sale 0 cheats), A 150 sales (60 cheats), B 60 sales (6 cheats).
Answers: `claude-haiku-5-5`; independent support check: `claude-sonnet-5-5` with the court policy plus a strict
"every claim must be in the excerpt" rule; any sale whose label disagrees with its cheat flag is regenerated.
