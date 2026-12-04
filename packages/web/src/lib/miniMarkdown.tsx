// A very small Markdown reader for juror justifications (untrusted text from DisputeKitClassic VoteCast).
// It returns React elements only: never HTML strings, never dangerouslySetInnerHTML (see safe.ts). Supported:
// headings, paragraphs, **bold**, `code`, > blockquotes, - / 1. lists, pipe tables. Links stay plain text.
import type { ReactNode } from "react";

export type Block =
  | { kind: "h"; text: string }
  | { kind: "p"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] };

const isTableLine = (l: string) => /^\s*\|/.test(l);
const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
function cells(l: string): string[] {
  let t = l.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|")) t = t.slice(0, -1);
  return t.split("|").map((c) => c.trim());
}

export function parseBlocks(md: string): Block[] {
  // Final audit: U+2028 / U+2029 are line breaks too ('.' and '$' do not match them, so a heading line holding one
  // used to pass the paragraph's heading test but fail the heading's own, and the loop never advanced).
  const lines = md.replace(/\r\n?|\u2028|\u2029/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    const h = /^\s{0,3}#{1,6}\s+([\s\S]*)$/.exec(l);
    if (h) {
      out.push({ kind: "h", text: h[1].replace(/\s+#+\s*$/, "") });
      i++;
      continue;
    }
    if (/^\s*>/.test(l)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push({ kind: "quote", text: buf.join(" ").trim() });
      continue;
    }
    if (/^\s*[-*+]\s+/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, ""));
      out.push({ kind: "ul", items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      out.push({ kind: "ol", items });
      continue;
    }
    if (isTableLine(l)) {
      const rows: string[][] = [];
      while (i < lines.length && isTableLine(lines[i])) {
        if (!isSep(lines[i])) rows.push(cells(lines[i]));
        i++;
      }
      const [head = [], ...body] = rows;
      out.push({ kind: "table", head, rows: body });
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s{0,3}#{1,6}\s/.test(lines[i]) && !/^\s*>/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i]) && !isTableLine(lines[i]))
      buf.push(lines[i++].trim());
    // Final audit: always consume at least one line, whatever the tests above disagree on.
    if (buf.length === 0) buf.push(lines[i++].trim());
    out.push({ kind: "p", text: buf.join(" ") });
  }
  return out;
}

/** Inline: **bold**, `code`; everything else is text. */
export function inline(text: string, keyBase = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+?)\*\*|`([^`]+?)`/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong key={`${keyBase}-${k++}`}>{m[1]}</strong>);
    else out.push(
      <code key={`${keyBase}-${k++}`} className="rounded bg-sunken px-1 font-mono text-[0.9em]">
        {m[2]}
      </code>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The first prose paragraph (the juror's one-line verdict), with Markdown markers removed. */
export function firstParagraph(md: string): string | null {
  const p = parseBlocks(md).find((b) => b.kind === "p");
  return p && p.kind === "p" ? p.text.replace(/\*\*([^*]+?)\*\*/g, "$1").replace(/`([^`]+?)`/g, "$1") : null;
}

export function MiniMarkdown({ text, skipFirstParagraph = false }: { text: string; skipFirstParagraph?: boolean }) {
  let blocks = parseBlocks(text);
  if (skipFirstParagraph) {
    const i = blocks.findIndex((b) => b.kind === "p");
    if (i >= 0) blocks = blocks.filter((_, j) => j !== i);
  }
  return (
    <div className="space-y-2 break-words leading-relaxed">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "h":
            return (
              <h4 key={i} className="pt-1 text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                {inline(b.text, `h${i}`)}
              </h4>
            );
          case "quote":
            return (
              <blockquote key={i} className="border-l-2 border-line pl-3 text-muted">
                {inline(b.text, `q${i}`)}
              </blockquote>
            );
          case "ul":
          case "ol": {
            const L = b.kind === "ul" ? "ul" : "ol";
            return (
              <L key={i} className={`${b.kind === "ul" ? "list-disc" : "list-decimal"} space-y-1 pl-5`}>
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it, `l${i}-${j}`)}</li>
                ))}
              </L>
            );
          }
          case "table":
            return (
              <div key={i} className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  {b.head.length > 0 && (
                    <thead className="border-b border-line text-muted">
                      <tr>
                        {b.head.map((c, j) => (
                          <th key={j} scope="col" className="py-1 pr-3 font-medium">
                            {inline(c, `th${i}-${j}`)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                  )}
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j} className="border-b border-line last:border-0 align-top">
                        {r.map((c, k) => (
                          <td key={k} className="py-1 pr-3">
                            {inline(c, `td${i}-${j}-${k}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return <p key={i}>{inline(b.text, `p${i}`)}</p>;
        }
      })}
    </div>
  );
}
