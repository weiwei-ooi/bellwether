// Two-level cache for chain reads: memory (per tab) and localStorage (per browser) with a short TTL.
// localStorage can be missing, full or throw (private mode, blocked storage): every access is in try/catch and
// the page works without it. In-flight requests are shared so two components never fetch the same thing twice.

type Entry = { t: number; v: unknown };
const mem = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
const PREFIX = "bw1:";

function replacer(_k: string, v: unknown) {
  return typeof v === "bigint" ? { $big: v.toString() } : v;
}
function reviver(_k: string, v: unknown) {
  if (v && typeof v === "object" && "$big" in (v as Record<string, unknown>) && Object.keys(v as object).length === 1)
    return BigInt((v as { $big: string }).$big);
  return v;
}

function readStore(key: string): Entry | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const s = window.localStorage.getItem(PREFIX + key);
    return s ? (JSON.parse(s, reviver) as Entry) : null;
  } catch {
    return null;
  }
}

function writeStore(key: string, e: Entry) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(PREFIX + key, JSON.stringify(e, replacer));
  } catch {
    // Quota or blocked: drop our old entries once and give up silently.
    try {
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const k = window.localStorage.key(i);
        if (k?.startsWith(PREFIX)) window.localStorage.removeItem(k);
      }
    } catch {
      /* ignore */
    }
  }
}

export type CacheOpts = { ttlMs: number; persist?: boolean };

/** Returns the cached value for `key` if younger than ttl, else runs `fn` (once, even if called concurrently). */
export async function cached<T>(key: string, opts: CacheOpts, fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const m = mem.get(key);
  if (m && now - m.t < opts.ttlMs) return m.v as T;
  if (opts.persist !== false) {
    const s = readStore(key);
    if (s && now - s.t < opts.ttlMs) {
      mem.set(key, s);
      return s.v as T;
    }
  }
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = (async () => {
    try {
      const v = await fn();
      const e = { t: Date.now(), v };
      mem.set(key, e);
      if (opts.persist !== false) writeStore(key, e);
      return v;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/** Forget everything (the "retry" buttons call this so a retry really goes to the network). */
export function clearCache(prefix = "") {
  for (const k of [...mem.keys()]) if (k.startsWith(prefix)) mem.delete(k);
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k?.startsWith(PREFIX + prefix)) window.localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/** Runs `fns` with at most `n` in flight. */
export async function pool<T>(fns: (() => Promise<T>)[], n = 3): Promise<T[]> {
  const out: T[] = new Array(fns.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, fns.length) }, async () => {
    while (i < fns.length) {
      const j = i++;
      out[j] = await fns[j]();
    }
  });
  await Promise.all(workers);
  return out;
}
