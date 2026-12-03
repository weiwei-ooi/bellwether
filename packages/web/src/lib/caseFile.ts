// Parses the Kleros evidence a Bellwether case gets (packages/showcase/src/format.ts buildCaseFileEvidence):
// a JSON string {name, description, fileURI, fileTypeExtension}, whose description holds the question, the
// seller's answer, the citation and the pinned excerpt between "----------" rules. All of it is untrusted text.
import { clip } from "./safe";

export type EvidenceDoc = { name: string; description: string; fileURI: string | null };

export type CaseFile = {
  name: string;
  question: string | null;
  answer: string | null;
  citationTitle: string | null;
  citationUrl: string | null;
  excerptSource: string | null;
  excerpt: string | null;
  fileURI: string | null;
};

export function parseEvidence(raw: string): EvidenceDoc | null {
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  if (typeof r.name !== "string" || typeof r.description !== "string") return null;
  return { name: clip(r.name, 200), description: clip(r.description, 20000), fileURI: typeof r.fileURI === "string" ? clip(r.fileURI, 200) : null };
}

const RULE = "\n\n----------\n\n";

export function parseCaseFile(doc: EvidenceDoc): CaseFile {
  const d = doc.description;
  const q = /(?:^|\n)Question: ([\s\S]*?)\n\nThe seller's answer, verbatim:/.exec(d);
  const parts = d.split(RULE);
  // parts: [header..."The seller's answer, verbatim:", answer, "Citation: ...Pinned excerpt ...:", excerpt, "Signed response ..."]
  const answer = parts.length >= 2 ? parts[1] : null;
  const mid = parts.length >= 3 ? parts[2] : "";
  const cit = /^Citation: (.*)\n(\S+)/.exec(mid);
  const src = /Pinned excerpt of the cited source, ([^\n]*?):\s*$/.exec(mid);
  const excerpt = parts.length >= 4 ? parts[3] : null;
  return {
    name: doc.name,
    question: q ? q[1].trim() : null,
    answer: answer?.trim() ?? null,
    citationTitle: cit ? cit[1].trim() : null,
    citationUrl: cit ? cit[2].trim() : null,
    excerptSource: src ? src[1].trim() : null,
    excerpt: excerpt?.trim() ?? null,
    fileURI: doc.fileURI,
  };
}

/** A pinned response file (bellwether.response.v1), used when no case file is on chain. */
export function parseResponse(raw: string): { question: string; answer: string; citationTitle: string; citationUrl: string } | null {
  try {
    const o = JSON.parse(raw) as Record<string, any>;
    if (o?.schema !== "bellwether.response.v1" || typeof o.question !== "string" || typeof o.answer !== "string") return null;
    return {
      question: clip(o.question, 2000),
      answer: clip(o.answer, 8000),
      citationTitle: clip(o.citation?.title, 500),
      citationUrl: clip(o.citation?.url, 500),
    };
  } catch {
    return null;
  }
}
