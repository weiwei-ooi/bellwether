// Builds data/question-pool.json from local clones of ethereum/ERCs and ethereum/EIPs.
//
// Every excerpt is a contiguous, byte-for-byte substring of the markdown file at the
// pinned commit (asserted below), at most 150 words, with a GitHub permalink to the
// exact line range. Nothing is paraphrased.
//
// Usage: tsx scripts/build-pool.ts [sourcesDir=/tmp/bellwether-sources]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SOURCES = process.argv[2] ?? "/tmp/bellwether-sources";
const MAX_WORDS = 150;

type Repo = "ERCs" | "EIPs";
type Sel = { repo: Repo; file: string; heading: string; anchor?: string; maxParas?: number };
type Spec = { id: string; standard: string; question: string; correct: Sel; wrong: Sel };

const erc = (n: number, heading: string, o: Partial<Sel> = {}): Sel => ({ repo: "ERCs", file: `ERCS/erc-${n}.md`, heading, ...o });
const eip = (n: number, heading: string, o: Partial<Sel> = {}): Sel => ({ repo: "EIPs", file: `EIPS/eip-${n}.md`, heading, ...o });

// Hand-picked: the correct section states the answer; the wrong section is a real,
// on-topic-looking section that does NOT state it.
const SPECS: Spec[] = [
  { id: "erc20-decimals", standard: "ERC-20", question: "Is the decimals() function mandatory for an ERC-20 token, and can other contracts rely on it?", correct: erc(20, "#### decimals"), wrong: erc(20, "#### transfer") },
  { id: "erc20-zero-transfer", standard: "ERC-20", question: "Under ERC-20, how must a transfer of zero tokens be handled?", correct: erc(20, "#### transfer"), wrong: erc(20, "#### allowance") },
  { id: "erc20-approve-race", standard: "ERC-20", question: "What does ERC-20 recommend user interfaces do before changing an existing allowance for the same spender?", correct: erc(20, "#### approve"), wrong: erc(20, "#### decimals") },
  { id: "eip1559-burn", standard: "EIP-1559", question: "Under EIP-1559, what happens to the base fee that a transaction pays?", correct: eip(1559, "## Abstract", { anchor: "There is a base fee per gas" }), wrong: eip(1559, "### Transaction Ordering") },
  { id: "eip1559-supply", standard: "EIP-1559", question: "Does EIP-1559 keep the total ETH supply fixed?", correct: eip(1559, "### ETH Burn Precludes Fixed Supply"), wrong: eip(1559, "### Increased Max Block Size/Complexity") },
  { id: "eip4844-txtype", standard: "EIP-4844", question: "Which EIP-2718 transaction type byte do EIP-4844 blob transactions use?", correct: eip(4844, "### Parameters"), wrong: eip(2930, "## Abstract") },
  { id: "eip4844-throughput", standard: "EIP-4844", question: "What are the initial target and maximum number of blobs per block in EIP-4844?", correct: eip(4844, "### Throughput"), wrong: eip(4844, "### Mempool issues") },
  { id: "eip4844-create", standard: "EIP-4844", question: "Can an EIP-4844 blob transaction be used to create a contract?", correct: eip(4844, "### Blob transaction"), wrong: eip(4844, "### Blob non-accessibility") },
  { id: "eip155-v", standard: "EIP-155", question: "How does EIP-155 encode the chain ID into the v value of a transaction signature?", correct: eip(155, "### Specification"), wrong: eip(155, "### Rationale") },
  { id: "eip191-0x45", standard: "EIP-191", question: "What does EIP-191 version 0x45 prepend to the message before signing?", correct: erc(191, "#### Version `0x45` (E)", { maxParas: 4 }), wrong: erc(191, "#### Version `0x00`") },
  { id: "eip191-0x01", standard: "EIP-191", question: "What is the EIP-191 version byte 0x01 used for?", correct: erc(191, "#### Version `0x01`"), wrong: erc(1271, "## Abstract") },
  { id: "erc1271-magic", standard: "ERC-1271", question: "What must ERC-1271 isValidSignature return when a signature is valid?", correct: erc(1271, "## Specification", { anchor: "```javascript", maxParas: 1 }), wrong: erc(165, "### How Interfaces are Identified", { maxParas: 5 }) },
  { id: "erc165-id", standard: "ERC-165", question: "How is an ERC-165 interface identifier computed?", correct: erc(165, "### How Interfaces are Identified", { maxParas: 5 }), wrong: erc(165, "### How a Contract will Publish the Interfaces it Implements") },
  { id: "erc165-gas", standard: "ERC-165", question: "How much gas may an ERC-165 supportsInterface call use?", correct: erc(165, "### How a Contract will Publish the Interfaces it Implements"), wrong: erc(165, "### How Interfaces are Identified", { maxParas: 5 }) },
  { id: "eip2612-deadline", standard: "EIP-2612", question: "Until when can an EIP-2612 permit signature be used?", correct: erc(2612, "## Specification", { anchor: "For all addresses `owner`" }), wrong: erc(2612, "## Abstract", { maxParas: 2 }) },
  { id: "eip3009-nonce", standard: "EIP-3009", question: "In EIP-3009's rationale for random nonces, what happens when a meta-transaction carrying a too-high sequential nonce is submitted?", correct: erc(3009, "### Unique Random Nonce, Instead of Sequential Nonce"), wrong: erc(2612, "## Rationale") },
  { id: "eip3009-receive", standard: "EIP-3009", question: "Why should a smart contract use receiveWithAuthorization instead of transferWithAuthorization under EIP-3009?", correct: erc(3009, "## Security Considerations", { anchor: "Use `receiveWithAuthorization`", maxParas: 1 }), wrong: erc(3009, "### Valid After and Valid Before") },
  { id: "erc4337-consensus", standard: "ERC-4337", question: "Does ERC-4337 account abstraction require consensus-layer protocol changes?", correct: erc(4337, "## Abstract"), wrong: eip(7702, "## Abstract") },
  { id: "erc4337-paymaster", standard: "ERC-4337", question: "What is a paymaster in ERC-4337?", correct: erc(4337, "### Extension: paymasters", { maxParas: 2 }), wrong: erc(4337, "## Abstract") },
  { id: "eip7702-txtype", standard: "EIP-7702", question: "Which transaction type number does EIP-7702 use for set-code transactions?", correct: eip(7702, "### Parameters"), wrong: eip(4844, "### Parameters") },
  { id: "erc721-ids", standard: "ERC-721", question: "How are ERC-721 token IDs defined, and may callers assume they follow a pattern?", correct: erc(721, "## Rationale", { anchor: "**NFT Identifiers**", maxParas: 3 }), wrong: erc(721, "## Abstract") },
  { id: "erc8004-identity", standard: "ERC-8004", question: "What existing token standard does the ERC-8004 Identity Registry build on?", correct: erc(8004, "### Identity Registry"), wrong: erc(8004, "### Validation Registry", { maxParas: 3 }) },
  { id: "erc8004-selffeedback", standard: "ERC-8004", question: "Under ERC-8004, may an agent's owner submit feedback about their own agent?", correct: erc(8004, "#### Giving Feedback", { maxParas: 4 }), wrong: erc(8004, "### Reputation Registry") },
  { id: "eip1153-lifetime", standard: "EIP-1153", question: "When is EIP-1153 transient storage cleared?", correct: eip(1153, "## Abstract"), wrong: eip(2930, "## Abstract") },
  { id: "eip712-domain", standard: "EIP-712", question: "Which fields can the EIP-712 domain separator struct contain?", correct: eip(712, "### Definition of `domainSeparator`", { maxParas: 4 }), wrong: eip(712, "## Abstract") },
  { id: "eip2930-accesslist", standard: "EIP-2930", question: "What does the access list in an EIP-2930 transaction do?", correct: eip(2930, "## Abstract"), wrong: eip(1153, "## Abstract") },
  { id: "erc4626-scope", standard: "ERC-4626", question: "What does ERC-4626 standardize?", correct: erc(4626, "## Abstract"), wrong: erc(20, "#### approve") },
];

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const commits: Record<Repo, string> = {
  ERCs: execFileSync("git", ["-C", join(SOURCES, "ERCs"), "rev-parse", "HEAD"]).toString().trim(),
  EIPs: execFileSync("git", ["-C", join(SOURCES, "EIPs"), "rev-parse", "HEAD"]).toString().trim(),
};

function docTitle(text: string): string {
  const m = /^title:\s*(.+)$/m.exec(text);
  return m ? m[1].trim() : "";
}

// Split [from, to) lines into blocks separated by blank lines; a fenced code block
// is one atomic block even if it contains blank lines.
function blocks(lines: string[], from: number, to: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let i = from;
  while (i < to) {
    while (i < to && lines[i].trim() === "") i++;
    if (i >= to) break;
    const start = i;
    let fence = false;
    while (i < to) {
      if (lines[i].trim().startsWith("```")) fence = !fence;
      else if (!fence && lines[i].trim() === "") break;
      i++;
    }
    out.push({ start, end: i }); // end exclusive
  }
  return out;
}

function extract(sel: Sel) {
  const path = join(SOURCES, sel.repo, sel.file);
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");
  const h = lines.findIndex((l) => l.trimEnd() === sel.heading);
  if (h < 0) throw new Error(`heading not found: ${sel.file} ${sel.heading}`);
  const level = sel.heading.match(/^#+/)![0].length;
  // Section ends at the next heading of any level (sub-sections are not included).
  let end = lines.length;
  for (let i = h + 1; i < lines.length; i++) if (/^#{1,6}\s/.test(lines[i])) { end = i; break; }
  void level;
  let from = h; // include the heading line itself so the excerpt names its section
  if (sel.anchor) {
    const a = lines.findIndex((l, i) => i > h && i < end && l.includes(sel.anchor!));
    if (a < 0) throw new Error(`anchor not found: ${sel.file} ${sel.anchor}`);
    from = a;
  }
  const bs = blocks(lines, from, end);
  const chosen: { start: number; end: number }[] = [];
  let count = 0;
  for (const b of bs) {
    if (sel.maxParas && chosen.length >= sel.maxParas) break;
    const w = words(lines.slice(b.start, b.end).join("\n"));
    if (count + w <= MAX_WORDS) { chosen.push(b); count += w; continue; }
    // Block too long: take whole lines that fit (never cut inside a code block).
    if (lines[b.start].trim().startsWith("```")) break;
    let e = b.start;
    while (e < b.end && count + words(lines.slice(b.start, e + 1).join("\n")) <= MAX_WORDS) e++;
    if (e > b.start) chosen.push({ start: b.start, end: e });
    break;
  }
  if (chosen.length === 0) throw new Error(`empty excerpt: ${sel.file} ${sel.heading}`);
  const startLine = chosen[0].start;
  const endLine = chosen[chosen.length - 1].end; // exclusive
  const excerpt = lines.slice(startLine, endLine).join("\n");
  if (!text.includes(excerpt)) throw new Error("not verbatim");
  if (words(excerpt) > MAX_WORDS) throw new Error(`too long: ${sel.file} ${sel.heading}`);
  const sectionName = sel.heading.replace(/^#+\s*/, "").replace(/`/g, "").replace(/\*\*/g, "");
  const num = /(\d+)\.md$/.exec(sel.file)![1];
  const prefix = sel.repo === "ERCs" ? "ERC" : "EIP";
  const anchorName = sel.anchor && !sel.anchor.startsWith("```") ? `, from "${sel.anchor.replace(/[`*]/g, "")}"` : "";
  return {
    title: `${prefix}-${num}: ${docTitle(text)}, section "${sectionName}"${anchorName}`,
    repo: `ethereum/${sel.repo}`,
    commit: commits[sel.repo],
    path: sel.file,
    lines: [startLine + 1, endLine] as [number, number],
    url: `https://github.com/ethereum/${sel.repo}/blob/${commits[sel.repo]}/${sel.file}#L${startLine + 1}-L${endLine}`,
    words: words(excerpt),
    excerpt,
  };
}

const items = SPECS.map((s) => ({ id: s.id, standard: s.standard, question: s.question, correct: extract(s.correct), wrong: extract(s.wrong) }));
const pool = {
  schema: "bellwether.question-pool.v1",
  note: "Excerpts are verbatim line ranges of the markdown at the pinned commits (<=150 words). correct = section that supports the right answer; wrong = real section that does not.",
  sources: {
    ERCs: { repo: "https://github.com/ethereum/ERCs", commit: commits.ERCs },
    EIPs: { repo: "https://github.com/ethereum/EIPs", commit: commits.EIPs },
  },
  items,
};
const out = join(here, "..", "data", "question-pool.json");
writeFileSync(out, JSON.stringify(pool, null, 2) + "\n");
for (const it of items) console.log(`${it.id.padEnd(22)} correct ${String(it.correct.words).padStart(3)}w L${it.correct.lines.join("-")}  wrong ${String(it.wrong.words).padStart(3)}w ${it.wrong.path}`);
console.log(`wrote ${items.length} items to ${out}`);
