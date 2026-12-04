// Final audit: anyone can submitEvidence on a Bellwether dispute, and the CID of the disclosed response is public, so
// a look-alike "Case file" from another address can sit next to (or before) the operator's. The registered policy's
// tie-break cannot tell them apart. Detect them (scripts/lookalike.ts) and answer with a notice from the operator.
//
// Audit round 2:
//   - The name test folds Unicode tricks before matching: NFKC, common Cyrillic/Greek confusables, zero-width and
//     punctuation between the words ("Cаse file" with a Cyrillic a, "Case​file", "Case-file", "Case_file").
//     A non-owner item that quotes a hash or CID of the genuine Case file is flagged too, whatever its name.
//   - The operator's own notices ("Notice: look-alike Case file") are never the genuine Case file, and a look-alike
//     that an earlier notice already names is reported as answered, not noticed again. The keeper's recorded
//     evidenceTx, when given, is the genuine one.
//   - Evidence can predate its dispute (the EvidenceModule does not check that the id exists), so the script reads
//     from the vault's deployment block, never from the filing block.
import type { Address, Hex } from "viem";

export type EvidenceLog = { disputeId: string; party: Address; evidence: string; txHash: Hex };
export type Lookalike = { disputeId: string; party: Address; txHash: Hex; genuine: Hex | null; reason: string; answered: boolean };

// Latin look-alikes of the letters in "case file" (and a few more), from Cyrillic, Greek, Armenian and others. NFKC
// already folds fullwidth, mathematical and ligature forms; these are the ones it leaves alone.
const CONFUSABLES: Record<string, string> = {
  "а": "a", "А": "a", "ɑ": "a", "α": "a", "Α": "a",
  "с": "c", "С": "c", "ϲ": "c", "Ϲ": "c", "ⅽ": "c",
  "е": "e", "Е": "e", "ё": "e", "ε": "e", "Ε": "e", "ҽ": "e", "℮": "e",
  "ѕ": "s", "Ѕ": "s", "ꜱ": "s",
  "ƒ": "f", "ϝ": "f", "Ϝ": "f",
  "і": "i", "І": "i", "ї": "i", "ι": "i", "Ι": "i", "ı": "i", "ɩ": "i", "Ӏ": "l", "ӏ": "l",
  "ⅼ": "l", "ǀ": "l", "|": "l",
  "о": "o", "О": "o", "ο": "o", "Ο": "o", "օ": "o",
  "р": "p", "Р": "p", "ρ": "p", "Ρ": "p",
  "к": "k", "К": "k", "κ": "k", "Κ": "k",
  "т": "t", "Т": "t", "τ": "t", "Τ": "t",
  "х": "x", "Х": "x", "χ": "x", "Χ": "x",
  "у": "y", "У": "y", "γ": "y",
  "ԁ": "d", "һ": "h", "ј": "j", "Ј": "j", "ո": "n", "ν": "v", "ѡ": "w",
};
// Digits and symbols people use for letters; folded the same way on both sides of the comparison.
const LEET: Record<string, string> = { "0": "o", "1": "l", "!": "l", "3": "e", "4": "a", "@": "a", "5": "s", "$": "s", "7": "t" };

/** A comparison skeleton: NFKC, confusables folded, lower case, i/l/1 merged, every non-alphanumeric removed. */
export function skeleton(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFKC")) {
    const c = CONFUSABLES[ch] ?? LEET[ch] ?? ch;
    out += c.toLowerCase();
  }
  return out.replace(/i/g, "l").replace(/[^a-z0-9]/g, "");
}
const CASEFILE = skeleton("casefile");

type Parsed = { name: string; description: string; fileURI: string; raw: string };
function parse(ev: string): Parsed {
  try {
    const j = JSON.parse(ev) as { name?: unknown; description?: unknown; fileURI?: unknown };
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    return { name: str(j.name), description: str(j.description), fileURI: str(j.fileURI), raw: ev };
  } catch {
    return { name: ev.slice(0, 200), description: "", fileURI: "", raw: ev };
  }
}

/** The name looks like "Case file", after folding (audit round 2: homoglyphs, zero-width, punctuation). */
export const isCaseFileName = (name: string) => skeleton(name).includes(CASEFILE);
/** An operator notice (never the genuine Case file). */
const isNotice = (p: Parsed) => /^\s*notice\s*:/i.test(p.name);
/** The shape the keeper's Case file has: "Case file: sale N of M" with a file attached. */
const isGenuineShape = (p: Parsed) => /^Case file: sale \d+ of \d+$/.test(p.name.trim()) && p.fileURI.length > 0;

const HASH_RE = /0x[0-9a-fA-F]{64}/g;
const CID_RE = /\b(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z2-7]{50,})\b/g;
/** Hashes and CIDs a genuine Case file carries (response hash, response CID, Case file CID). */
function quotesOf(raw: string): string[] {
  return [...new Set([...(raw.match(HASH_RE) ?? []), ...(raw.match(CID_RE) ?? [])].map((x) => x.toLowerCase()))];
}

/**
 * Every look-alike Case file not submitted by `owner`: a name that folds to "case file", or (audit round 2) any
 * non-owner item quoting a hash or CID of that dispute's genuine Case file. `genuine` is the keeper's recorded
 * evidenceTx when given (opts.genuine), else the first owner item shaped like a Case file ("Case file: sale N of M"
 * with a fileURI); an operator notice is never genuine. `answered` is true when an owner notice already names the
 * look-alike's tx.
 */
export function lookalikeCaseFiles(logs: readonly EvidenceLog[], owner: Address, opts: { genuine?: ReadonlyMap<string, Hex> } = {}): Lookalike[] {
  const o = owner.toLowerCase();
  const mine = (l: EvidenceLog) => l.party.toLowerCase() === o;
  const genuine = new Map<string, Hex>();
  const quotes = new Map<string, string[]>();
  const answered = new Set<string>();
  for (const [id, tx] of opts.genuine ?? []) genuine.set(id, tx);
  for (const l of logs) {
    if (!mine(l)) continue;
    const p = parse(l.evidence);
    if (isNotice(p)) {
      for (const h of p.description.match(HASH_RE) ?? []) answered.add(h.toLowerCase());
      continue;
    }
    if (!genuine.has(l.disputeId) && isGenuineShape(p)) genuine.set(l.disputeId, l.txHash);
  }
  for (const l of logs) {
    const g = genuine.get(l.disputeId);
    if (mine(l) && g && l.txHash.toLowerCase() === g.toLowerCase()) quotes.set(l.disputeId, quotesOf(parse(l.evidence).raw));
  }
  const out: Lookalike[] = [];
  for (const l of logs) {
    if (mine(l)) continue;
    const p = parse(l.evidence);
    const q = quotes.get(l.disputeId) ?? [];
    const low = l.evidence.toLowerCase();
    const reason = isCaseFileName(p.name)
      ? `name "${p.name}" reads as "Case file"`
      : isCaseFileName(p.description.slice(0, 200)) && p.fileURI
        ? `description reads as a Case file and carries a file`
        : q.find((x) => low.includes(x))
          ? `quotes ${q.find((x) => low.includes(x))} from the genuine Case file`
          : null;
    if (!reason) continue;
    out.push({ disputeId: l.disputeId, party: l.party, txHash: l.txHash, genuine: genuine.get(l.disputeId) ?? null, reason, answered: answered.has(l.txHash.toLowerCase()) });
  }
  return out;
}

/** Every other evidence item from a non-owner address that is not a look-alike (listed for a human to read). */
export function otherEvidence(logs: readonly EvidenceLog[], owner: Address, found: readonly Lookalike[]): EvidenceLog[] {
  const flagged = new Set(found.map((f) => f.txHash.toLowerCase()));
  return logs.filter((l) => l.party.toLowerCase() !== owner.toLowerCase() && !flagged.has(l.txHash.toLowerCase()));
}

/** The keeper's recorded Case file tx per dispute, from any keeper state or status JSON (objects carrying
 *  disputeId and evidenceTx; evidenceTx may be a hash or an explorer URL). */
export function genuineFromStatus(json: unknown): Map<string, Hex> {
  const out = new Map<string, Hex>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (typeof o.disputeId === "string" && typeof o.evidenceTx === "string") {
      const h = o.evidenceTx.match(/0x[0-9a-fA-F]{64}/)?.[0];
      if (h) out.set(o.disputeId, h as Hex);
    }
    Object.values(o).forEach(walk);
  };
  walk(json);
  return out;
}

/** The name of the operator's own notice about a look-alike (see lookalikeNotice). */
export const NOTICE_NAME = "Notice: look-alike Case file";

/** verify-epoch's test for the vault operator's evidence on one dispute: exactly one "Case file: ..." item, plus
 *  any number of the operator's own look-alike notices (posted by `scripts/lookalike.ts --send`). Anything else fails. */
export function caseFileOk(names: readonly string[]): boolean {
  const caseFiles = names.filter((n) => n.startsWith("Case file:")).length;
  const notices = names.filter((n) => n === NOTICE_NAME).length;
  return caseFiles === 1 && caseFiles + notices === names.length;
}

/** The operator's notice for one look-alike (plain evidence, no file). */
export function lookalikeNotice(f: Pick<Lookalike, "txHash" | "party" | "genuine">, owner: Address): string {
  return JSON.stringify({
    name: NOTICE_NAME,
    description:
      `The evidence item in tx ${f.txHash} was submitted by ${f.party}, not by the vault operator ${owner}. ` +
      `It is not the arbitrable's Case file. ` +
      (f.genuine ? `The Case file of this dispute is the one in tx ${f.genuine}, submitted by ${owner}.` : `The vault operator's Case file for this dispute follows from ${owner}.`),
  });
}
