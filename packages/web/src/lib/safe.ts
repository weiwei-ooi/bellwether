// Everything read from the chain, IPFS or ENS is untrusted text. It is rendered as React text only (never as
// HTML), and turned into a link only through these checks.

/** Hosts a "source" link may point to: the explorer, the Kleros court UI, the IPFS gateways. */
export const SOURCE_HOSTS = [
  "sepolia.arbiscan.io",
  "sepolia.etherscan.io",
  "v2-testnet.kleros.builders",
  "cdn.kleros.link",
  "ipfs.io",
  "sepolia.app.ens.domains",
] as const;

/** Hosts a seller's citation may point to (shown as "cited source"). */
export const CITATION_HOSTS = ["github.com"] as const;

/** Returns a normalized https URL string, or null. Rejects http:, javascript:, data:, credentials, odd ports. */
export function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== "443") return null;
  return u.toString();
}

/** A safe URL whose host is exactly one of `hosts` (or a subdomain of one), else null. */
export function safeUrlFor(raw: unknown, hosts: readonly string[]): string | null {
  const s = safeHttpUrl(raw);
  if (!s) return null;
  const host = new URL(s).hostname.toLowerCase();
  return hosts.some((h) => host === h || host.endsWith(`.${h}`)) ? s : null;
}

export const safeSourceUrl = (raw: unknown) => safeUrlFor(raw, SOURCE_HOSTS);
export const safeCitationUrl = (raw: unknown) => safeUrlFor(raw, CITATION_HOSTS);

/** IPFS CID charset the vault enforces on disclosure ([A-Za-z0-9]{46,64}). */
export const isCid = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9]{46,64}$/.test(s);

/** "/ipfs/<cid>" or "ipfs://<cid>" or a bare CID -> gateway URL; anything else -> null. */
export function ipfsGatewayUrl(uri: unknown, gateway = "https://cdn.kleros.link"): string | null {
  if (typeof uri !== "string") return null;
  const m = /^(?:\/ipfs\/|ipfs:\/\/)?([A-Za-z0-9]{46,64})$/.exec(uri.trim());
  return m ? `${gateway}/ipfs/${m[1]}` : null;
}

export const isAddressLike = (s: unknown): s is `0x${string}` => typeof s === "string" && /^0x[0-9a-fA-F]{40}$/.test(s);
export const isTxHash = (s: unknown): s is `0x${string}` => typeof s === "string" && /^0x[0-9a-fA-F]{64}$/.test(s);

/** Trim and cap untrusted text before display (no HTML is ever produced from it). */
export function clip(s: unknown, max = 8000): string {
  if (typeof s !== "string") return "";
  // Drop control characters except tab/newline; keep the rest verbatim.
  const t = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
export const shortHash = (h: string) => (h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h);

/** "Kleros case #231" only for a real Kleros court UI case URL; otherwise null (show the URL as host + path). */
export function klerosCaseLabel(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "v2-testnet.kleros.builders" || u.search) return null;
    const m = /^#\/cases\/(\d+)(?:\/overview)?\/?$/.exec(u.hash);
    return m && (u.pathname === "/" || u.pathname === "") ? `Kleros case #${m[1]}` : null;
  } catch {
    return null;
  }
}

/** "tx 0x65a9e6…af4d66" only for an Arbiscan (Sepolia) transaction URL; otherwise null. */
export function arbiscanTxLabel(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "sepolia.arbiscan.io" || u.search || u.hash) return null;
    const m = /^\/tx\/(0x[0-9a-fA-F]{64})\/?$/.exec(u.pathname);
    return m ? `tx ${shortHash(m[1])}` : null;
  } catch {
    return null;
  }
}

/** Plain host + path of a URL, for a link that is not one of the recognised shapes. */
export const hostPath = (url: string) => url.replace(/^https?:\/\//, "");

/** Loopback, private or link-local hosts (a seller's local demo endpoint): not reachable by a buyer elsewhere. */
export function isLocalUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const h = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h === "0.0.0.0" || h === "::1" || h === "::") return true;
    const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
    }
    return /^(fc|fd|fe8|fe9|fea|feb)[0-9a-f]*:/.test(h);
  } catch {
    return false;
  }
}
