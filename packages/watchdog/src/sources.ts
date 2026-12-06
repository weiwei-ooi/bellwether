// Verbatim source sections for a citation permalink, read from the watchdog's OWN local clones of
// ethereum/ERCs and ethereum/EIPs at the commits pinned in packages/showcase/data/question-pool.json
// (packages/showcase/scripts/build-pool.ts builds the pool from the same clones). Never fetched from the seller.
// `git show <commit>:<path>` reads the pinned blob, so the clone's working tree or HEAD does not matter.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SHOWCASE_DIR } from "../../ops/lib/config.js";

export const SOURCES_DIR = process.env.BELLWETHER_SOURCES_DIR ?? "/tmp/bellwether-sources";
const MAX_LINES = 200;

type Pool = { sources: Record<string, { repo: string; commit: string }> };
export function pinnedCommits(): Record<string, string> {
  const pool = JSON.parse(readFileSync(join(SHOWCASE_DIR, "data", "question-pool.json"), "utf8")) as Pool;
  return Object.fromEntries(Object.entries(pool.sources).map(([k, v]) => [k, v.commit]));
}

export type Permalink = { repo: string; commit: string; path: string; start: number; end: number };

/** A fact about the CITATION (bad URL, unpinned commit, path or lines not in the pinned commit): the model may see it. */
export class SourceError extends Error {}
/** The watchdog's OWN sources are unusable (clone missing, pinned commit absent). Never shown to the model as a fact
 *  about a receipt: it aborts the run before any judgment, claim or note (W2-R1, fail closed). */
export class InfraError extends Error {}

const ready = new Set<string>();
/** Throws InfraError unless <dir>/<repo> is a git clone that holds the pinned commit. Cached per (dir, repo, commit). */
function assertClone(dir: string, repo: string, commit: string) {
  const k = `${dir}\0${repo}\0${commit}`;
  if (ready.has(k)) return;
  const at = join(dir, repo);
  if (!existsSync(at)) throw new InfraError(`watchdog sources: no clone of ${repo} at ${at} (set BELLWETHER_SOURCES_DIR)`);
  try {
    execFileSync("git", ["-C", at, "cat-file", "-e", `${commit}^{commit}`], { stdio: ["ignore", "ignore", "ignore"] });
  } catch {
    throw new InfraError(`watchdog sources: ${at} does not hold the pinned ${repo} commit ${commit}`);
  }
  ready.add(k);
}

/** Every pinned source repo is cloned under `dir` at its pinned commit, or InfraError. Call before buying or judging. */
export function assertSourcesReady(dir = SOURCES_DIR) {
  for (const [repo, commit] of Object.entries(pinnedCommits())) assertClone(dir, repo, commit);
}

/** https://github.com/ethereum/<ERCs|EIPs>/blob/<40-hex commit>/<ERCS|EIPS>/<name>.md#L<a>[-L<b>] */
export function parsePermalink(url: string): Permalink {
  if (typeof url !== "string" || url.length > 300) throw new SourceError("not a permalink");
  const m = /^https:\/\/github\.com\/ethereum\/(ERCs|EIPs)\/blob\/([0-9a-f]{40})\/((?:ERCS|EIPS)\/[a-z0-9-]+\.md)#L(\d+)(?:-L(\d+))?$/.exec(url);
  if (!m) throw new SourceError("citation URL is not a github.com/ethereum/{ERCs,EIPs} line permalink");
  const start = Number(m[4]);
  const end = m[5] ? Number(m[5]) : start;
  if (start < 1 || end < start || end - start + 1 > MAX_LINES) throw new SourceError(`bad line range L${start}-L${end}`);
  return { repo: m[1], commit: m[2], path: m[3], start, end };
}

export type Section = Permalink & { text: string; fileLines: number };

/** The verbatim lines the permalink points at. Refuses commits other than the pinned ones. */
export function readSection(url: string, dir = SOURCES_DIR): Section {
  const p = parsePermalink(url);
  const pinned = pinnedCommits()[p.repo];
  if (p.commit !== pinned) throw new SourceError(`commit ${p.commit} is not the pinned ${p.repo} commit ${pinned}`);
  assertClone(dir, p.repo, p.commit); // InfraError: our clone is broken, which says nothing about the citation
  let file: string;
  try {
    file = execFileSync("git", ["-C", join(dir, p.repo), "show", `${p.commit}:${p.path}`], { encoding: "utf8", maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    throw new SourceError(`${p.path} does not exist at ${p.repo}@${p.commit}`);
  }
  const lines = file.split("\n");
  if (p.end > lines.length) throw new SourceError(`L${p.end} is past the end of ${p.path} (${lines.length} lines)`);
  return { ...p, text: lines.slice(p.start - 1, p.end).join("\n"), fileLines: lines.length };
}
