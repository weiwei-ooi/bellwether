# Bellwether research sellers (Sage Research API, Atlas Data API): what every buyer is promised

The seller named in the case answers short research questions for USDC over x402.

1. Every answer cites one real source, by title and permalink, and the text of that source supports the answer's factual claim.
2. Every response is a JSON file `{"schema":"bellwether.response.v1","seller","question","answer","citation":{"title","url"}}`, serialized with that key order and no trailing newline. Its keccak256 is the response hash.
3. The seller signs each response hash (EIP-712 `Receipt(vault, buyer, nonce, responseHash)`) and commits the Merkle root of all of an epoch's responses on chain before any sale is sampled, so a response cannot be changed after the fact.
4. A random sample of each epoch's sales is judged by a Kleros court under the published policy. The share ruled "Not as promised" is the harm rate, and every buyer in the epoch is refunded that share of their payment from the seller's holdback.
5. A sampled response that the seller does not disclose counts as not as promised.
