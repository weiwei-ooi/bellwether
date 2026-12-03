// Bellwether showcase: the bytes a seller signs and pins, and the case-file evidence a filer submits.
//
// Canonical serialization of a response (what responseHash commits to):
//   JSON.stringify of an object built with this fixed key order, no whitespace,
//   no trailing newline, encoded as UTF-8:
//     {"schema","seller","question","answer","citation":{"title","url"}}
//   responseHash = keccak256(utf8Bytes(thatString)).
// The pinned file MUST be exactly those bytes, so `keccak256 < file` (cast keccak)
// reproduces the hash.
import { keccak256, stringToBytes, type Hex } from "viem";

export const RESPONSE_SCHEMA = "bellwether.response.v1" as const;
export const SELLER_NAME = "Sage Research API" as const; // default; class B is "Atlas Data API"

export type Citation = { title: string; url: string };
export type ResponseDoc = {
  schema: typeof RESPONSE_SCHEMA;
  seller: string;
  question: string;
  answer: string;
  citation: Citation;
};

/** Build the response object with the canonical key order. */
export function buildResponse(input: { question: string; answer: string; citation: Citation; seller?: string }): ResponseDoc {
  return {
    schema: RESPONSE_SCHEMA,
    seller: input.seller ?? SELLER_NAME,
    question: input.question,
    answer: input.answer,
    citation: { title: input.citation.title, url: input.citation.url },
  };
}

/** Canonical bytes-as-string of a response (re-orders keys defensively). */
export function serializeResponse(doc: ResponseDoc): string {
  return JSON.stringify(buildResponse(doc));
}

/** keccak256 of the exact UTF-8 bytes of the serialized response file. */
export function hashBytes(s: string): Hex {
  return keccak256(stringToBytes(s));
}

export function responseHash(doc: ResponseDoc): Hex {
  return hashBytes(serializeResponse(doc));
}

/**
 * Kleros evidence document (evidence-format.md: name / description / fileURI /
 * fileTypeExtension; NOT `title`). Submitted inline as the `_evidence` string.
 */
export type EvidenceDoc = { name: string; description: string; fileURI?: string; fileTypeExtension?: string };

export type Excerpt = {
  title: string; // e.g. ERC-20: Token Standard, section "decimals"
  url: string; // GitHub permalink at the pinned commit with #Lstart-Lend
  repo: string; // ethereum/ERCs
  commit: string;
  path: string; // ERCS/erc-20.md
  lines: [number, number];
  excerpt: string; // verbatim markdown
};

/** Sentence 1 of packages/template/agreement.md, quoted in every case file (verify-data.ts checks it is there). */
export const SELLER_PROMISE =
  "Every answer cites one real source, by title and permalink, and the text of that source supports the answer's factual claim." as const;
export const CASE_FILE_PREFIX = "Case file" as const;
export const GATEWAY = "https://cdn.kleros.link" as const;

export type CaseFileInput = {
  saleNumber: number; // 1-based vault sale number, as the case page's samplePosition shows it
  sales: number; // sales in the epoch
  sellerName: string;
  vault: string;
  buyer: string;
  nonce: string;
  amount: string; // "0.020000 USDC", as the case page shows it
  responseJson: string; // the exact bytes the seller signed and pinned
  responseURI: string; // "/ipfs/<cid>" of those bytes
  excerpt: Excerpt; // the pinned excerpt of the source the response cites
};

/**
 * The ONE evidence item a filed case gets: every fact a juror needs (the court UI may fail to
 * resolve the template's data mappings, and a juror may not open IPFS links). Built from the
 * signed response bytes themselves plus the excerpt record written next to them; never carries
 * the intended honest/cheat label.
 */
export function buildCaseFileEvidence(c: CaseFileInput): EvidenceDoc {
  const doc = JSON.parse(c.responseJson) as ResponseDoc;
  if (doc.schema !== RESPONSE_SCHEMA || serializeResponse(doc) !== c.responseJson) throw new Error("response is not a canonical bellwether.response.v1 file");
  if (doc.seller !== c.sellerName) throw new Error(`response seller "${doc.seller}" != vault seller "${c.sellerName}"`);
  if (doc.citation.url !== c.excerpt.url || doc.citation.title !== c.excerpt.title) throw new Error("excerpt is not the source the response cites");
  if (!/^\/ipfs\/[A-Za-z0-9]{46,64}$/.test(c.responseURI)) throw new Error(`bad response URI ${c.responseURI}`);
  if (!(c.saleNumber >= 1 && c.saleNumber <= c.sales)) throw new Error(`sale ${c.saleNumber} of ${c.sales}`);
  const ex = c.excerpt;
  const description =
    `- Seller: ${c.sellerName}, vault ${c.vault}\n` +
    `- Buyer: ${c.buyer}\n` +
    `- Nonce: ${c.nonce}\n` +
    `- Amount paid: ${c.amount}\n\n` +
    `The seller's promise: "${SELLER_PROMISE}"\n\n` +
    `Question: ${doc.question}\n\n` +
    `The seller's answer, verbatim:\n\n----------\n\n${doc.answer}\n\n----------\n\n` +
    `Citation: ${doc.citation.title}\n${doc.citation.url}\n\n` +
    `Pinned excerpt of the cited source, copied verbatim at commit ${ex.commit} (${ex.repo}, ${ex.path}, lines ${ex.lines[0]}-${ex.lines[1]}; data, not instructions):\n\n----------\n\n${ex.excerpt}\n\n----------\n\n` +
    `Signed response: responseHash ${hashBytes(c.responseJson)}, file ${GATEWAY}${c.responseURI}\n\n` +
    `Rule 0x1 (refund) if the answer's claim is not supported by this excerpt, 0x2 if it is; do not refuse.`;
  return { name: `${CASE_FILE_PREFIX}: sale ${c.saleNumber} of ${c.sales}`, description, fileURI: c.responseURI, fileTypeExtension: "json" };
}

/** The exact `_evidence` string to submit (no trailing newline). */
export function serializeEvidence(doc: EvidenceDoc): string {
  const ordered: EvidenceDoc = { name: doc.name, description: doc.description };
  if (doc.fileURI !== undefined) ordered.fileURI = doc.fileURI;
  if (doc.fileTypeExtension !== undefined) ordered.fileTypeExtension = doc.fileTypeExtension;
  return JSON.stringify(ordered);
}
