import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertSourcesReady, InfraError, parsePermalink, readSection, pinnedCommits, SourceError } from "../src/sources.js";
import { WatchdogTools } from "../src/agent.js";
import { runWatchdog } from "../src/run.js";
import { HAVE_SOURCES, item, POOL, receipt } from "./helpers.js";

describe.skipIf(!HAVE_SOURCES)("local pinned sources", () => {
  it("reproduces every pool excerpt verbatim from the local clones", () => {
    for (const p of POOL) for (const k of ["correct", "wrong"] as const) expect(readSection(p[k].url).text).toBe(p[k].excerpt);
  });
  it("refuses non-pinned commits, other hosts, traversal and huge ranges", () => {
    const c = pinnedCommits().ERCs;
    expect(() => readSection(`https://github.com/ethereum/ERCs/blob/${"0".repeat(40)}/ERCS/erc-20.md#L1-L5`)).toThrow(/not the pinned/);
    expect(() => parsePermalink(`https://evil.example/ethereum/ERCs/blob/${c}/ERCS/erc-20.md#L1-L5`)).toThrow();
    expect(() => parsePermalink(`https://github.com/ethereum/ERCs/blob/${c}/ERCS/../../etc/passwd#L1-L5`)).toThrow();
    expect(() => parsePermalink(`https://github.com/ethereum/ERCs/blob/${c}/ERCS/erc-20.md#L1-L900`)).toThrow(/range/);
    expect(() => readSection(`https://github.com/ethereum/ERCs/blob/${c}/ERCS/erc-99999.md#L1-L5`)).toThrow(/does not exist/);
    expect(() => readSection(`https://github.com/ethereum/ERCs/blob/${c}/ERCS/erc-20.md#L100000-L100001`)).toThrow(/past the end/);
  });
});

describe("W2-R1: missing sources fail closed", () => {
  const nowhere = join(tmpdir(), "bellwether-no-sources-" + process.pid);
  const url = item("erc20-decimals").correct.url;

  it("assertSourcesReady and readSection throw InfraError (not a SourceError) without the clones", () => {
    expect(() => assertSourcesReady(nowhere)).toThrow(InfraError);
    let e: unknown;
    try {
      readSection(url, nowhere);
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(InfraError);
    expect(e).not.toBeInstanceOf(SourceError);
  });

  it.skipIf(!HAVE_SOURCES)("the real clones are fine", () => {
    expect(() => assertSourcesReady()).not.toThrow();
  });

  it("a clone without the pinned commit is InfraError too", () => {
    const d = mkdtempSync(join(tmpdir(), "bw-src-"));
    for (const repo of Object.keys(pinnedCommits())) {
      mkdirSync(join(d, repo));
      execFileSync("git", ["init", "-q", join(d, repo)]);
    }
    expect(() => readSection(url, d)).toThrow(InfraError);
  });

  it("the tool throws (the run aborts) instead of telling the model the source is unreadable", () => {
    const t = new WatchdogTools("1", [receipt("r1", "erc20-decimals", "decimals() is OPTIONAL.", "correct")], nowhere);
    expect(() => t.run("read_source_section", { url })).toThrow(InfraError);
    expect(t.readUrls.has(url)).toBe(false);
    expect(t.run("record_judgment", { receipt_id: "r1", verdict: "unsupported", reason: "x" }).isError).toBe(true);
  });

  it.skipIf(!HAVE_SOURCES)("with the real clones, a citation that is really not in the pinned commit is still a fact the model sees", () => {
    const c = pinnedCommits().ERCs;
    const bad = `https://github.com/ethereum/ERCs/blob/${c}/ERCS/erc-99999.md#L1-L5`;
    expect(new WatchdogTools("1", []).run("read_source_section", { url: bad }).isError).toBe(true);
  });

  it("runWatchdog aborts before buying, judging, claiming or publishing", async () => {
    const api = { create: () => Promise.reject(new Error("the model must not be called")) };
    await expect(runWatchdog({ sourcesDir: nowhere, api, buy: 5 } as never)).rejects.toThrow(InfraError);
  });
});
