import { stripTrailingDots } from "../security/address";
import type { Cookie, CookieJar } from "../types";
import { parseCookie, splitNameValue } from "./parse";
import { KNOWN_PUBLIC_SUFFIXES } from "./public-suffixes";

interface StoredCookie {
  cookie: Cookie;
  /** Value exactly as received in Set-Cookie (sent back unchanged) */
  rawValue: string;
  /** No Domain attribute: only sent to the exact host that set it */
  hostOnly: boolean;
  /** Effective path (Path attribute or the RFC 6265 default-path) */
  path: string;
  /** Absolute expiry in ms since epoch (Max-Age wins over Expires), or undefined for session */
  expiresAt?: number;
  createdAt: number;
}

/** RFC 6265 §5.1.4 default-path: the directory of the request path */
function defaultCookiePath(pathname: string): string {
  if (!pathname.startsWith("/")) return "/";
  const idx = pathname.lastIndexOf("/");
  return idx <= 0 ? "/" : pathname.slice(0, idx);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  return (
    requestPath === cookiePath ||
    (requestPath.startsWith(cookiePath) &&
      (cookiePath.endsWith("/") || requestPath.charAt(cookiePath.length) === "/"))
  );
}

function normalizeCookieDomain(domain: string): string {
  return stripTrailingDots(domain.trim().replace(/^\./, "")).toLowerCase();
}

function isIPHost(host: string): boolean {
  // WHATWG URL hostnames: IPv4 is canonical dotted-decimal, IPv6 is bracketed
  return host.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

/** Cookie strings must not contain control characters (header injection, RFC 6265 §4.1.1). */
const COOKIE_CTL = /[\u0000-\u0008\u000a-\u001f\u007f]/;

export interface MemoryCookieJarOptions {
  /**
   * Return `true` for public suffixes (e.g. from a Public Suffix List library). `Domain` cookies
   * for a public suffix are rejected (or stored host-only when the suffix is the request host).
   * Single-label domains and a small built-in list (`co.uk`, `github.io`, ...) are always checked.
   */
  isPublicSuffix?: (domain: string) => boolean;
  /** Maximum cookies per domain/host; the oldest is evicted (default: 50, RFC 6265 §6.1) */
  maxCookiesPerDomain?: number;
  /** Maximum cookies in the jar; the oldest is evicted (default: 3000, RFC 6265 §6.1) */
  maxCookies?: number;
  /** Maximum size of one cookie (name + value + attributes) in bytes (default: 4096) */
  maxCookieSize?: number;
}

/**
 * In-memory cookie jar following the essentials of RFC 6265:
 * - `Domain` cookies are sent to the domain and its subdomains; host-only cookies only to the host.
 * - Cookies are identified by name + domain + path (same name on different paths coexist).
 * - `Path` (or the default-path) is matched on segment boundaries; more specific paths first.
 * - `Max-Age` takes precedence over `Expires`; `Max-Age<=0` / past `Expires` delete the cookie.
 * - `Secure` cookies are only stored from and sent to `https:`; `__Secure-` / `__Host-` prefix
 *   rules are enforced.
 * - Values are sent back exactly as received (no re-encoding of base64/JWT values).
 * - `Domain` attributes naming a public suffix (`com`, `co.uk`, `github.io`, ...) or a parent of an
 *   IP address are refused (no "supercookies"); size and count limits bound memory.
 */
export class MemoryCookieJar implements CookieJar {
  /** domain (or host for host-only cookies) -> "name;path" -> cookie */
  private store = new Map<string, Map<string, StoredCookie>>();
  private count = 0;
  private readonly isPublicSuffixHook?: (domain: string) => boolean;
  private readonly maxPerDomain: number;
  private readonly maxTotal: number;
  private readonly maxSize: number;

  constructor(options: MemoryCookieJarOptions = {}) {
    this.isPublicSuffixHook = options.isPublicSuffix;
    const positive = (value: number | undefined, fallback: number) =>
      typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : fallback;
    this.maxPerDomain = positive(options.maxCookiesPerDomain, 50);
    this.maxTotal = positive(options.maxCookies, 3000);
    this.maxSize = positive(options.maxCookieSize, 4096);
  }

  private isPublicSuffix(domain: string): boolean {
    if (!domain.includes(".")) return true;
    if (KNOWN_PUBLIC_SUFFIXES.has(domain)) return true;
    try {
      return this.isPublicSuffixHook?.(domain) === true;
    } catch {
      return true;
    }
  }

  /**
   * `true` when a stored Secure cookie called `name` has a domain that domain-matches `domain` (or
   * the other way round) and a path that path-matches `path`.
   */
  private shadowsSecureCookie(name: string, domain: string, path: string): boolean {
    const now = Date.now();
    for (const [storedDomain, bucket] of this.store) {
      const overlaps =
        storedDomain === domain ||
        storedDomain.endsWith(`.${domain}`) ||
        domain.endsWith(`.${storedDomain}`);
      if (!overlaps) continue;
      for (const entry of bucket.values()) {
        if (
          entry.cookie.secure &&
          entry.cookie.name === name &&
          !this.isExpired(entry, now) &&
          pathMatches(path, entry.path)
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private deleteEntry(domainKey: string, key: string): void {
    const bucket = this.store.get(domainKey);
    if (bucket?.delete(key)) {
      this.count--;
      if (bucket.size === 0) this.store.delete(domainKey);
    }
  }

  private evictOldest(only?: string): void {
    let oldest: { domain: string; key: string; createdAt: number } | undefined;
    const buckets = only !== undefined ? [[only, this.store.get(only)] as const] : [...this.store];
    for (const [domain, bucket] of buckets) {
      if (!bucket) continue;
      for (const [key, entry] of bucket) {
        if (!oldest || entry.createdAt < oldest.createdAt)
          oldest = { domain, key, createdAt: entry.createdAt };
      }
    }
    if (oldest) this.deleteEntry(oldest.domain, oldest.key);
  }

  private parseUrl(url: string): URL | undefined {
    try {
      return new URL(url);
    } catch {
      return undefined;
    }
  }

  private isExpired(entry: StoredCookie, now: number): boolean {
    return entry.expiresAt !== undefined && entry.expiresAt <= now;
  }

  async get(url: string): Promise<string> {
    const parsed = this.parseUrl(url);
    if (!parsed) return "";
    const host = normalizeCookieDomain(parsed.hostname);
    const isSecure = parsed.protocol === "https:";
    const now = Date.now();
    const matches: StoredCookie[] = [];

    // Walk the host and its parent domains: a.b.example.com, b.example.com, example.com, com
    // (an IP address has no parent domains)
    const labels = isIPHost(host) ? [host] : host.split(".");
    for (let i = 0; i < labels.length; i++) {
      const domainKey = labels.slice(i).join(".");
      const bucket = this.store.get(domainKey);
      if (!bucket) continue;
      for (const [key, entry] of bucket) {
        if (this.isExpired(entry, now)) {
          bucket.delete(key);
          this.count--;
          continue;
        }
        if (entry.hostOnly && domainKey !== host) continue;
        if (entry.cookie.secure && !isSecure) continue;
        if (!pathMatches(parsed.pathname || "/", entry.path)) continue;
        matches.push(entry);
      }
      if (bucket.size === 0) this.store.delete(domainKey);
    }

    // RFC 6265 §5.4: longer paths first, then earlier creation time
    matches.sort((a, b) => b.path.length - a.path.length || a.createdAt - b.createdAt);
    return matches.map((entry) => `${entry.cookie.name}=${entry.rawValue}`).join("; ");
  }

  async set(url: string, cookieString: string): Promise<void> {
    const parsed = this.parseUrl(url);
    if (!parsed) return;
    if (typeof cookieString !== "string" || COOKIE_CTL.test(cookieString)) return;
    if (cookieString.length > this.maxSize) return;
    const cookie = parseCookie(cookieString);
    if (!cookie) return;

    const host = normalizeCookieDomain(parsed.hostname);
    const isSecure = parsed.protocol === "https:";
    const rawValue = splitNameValue(cookieString.split(";")[0]!)[1];

    // Secure cookies may only be set from secure origins; enforce cookie name prefixes, matched
    // case-insensitively (RFC 6265bis §5.7, as browsers do: `__host-` is a `__Host-` cookie)
    if (cookie.secure && !isSecure) return;
    const lowerName = cookie.name.toLowerCase();
    if (lowerName.startsWith("__secure-") && !(cookie.secure && isSecure)) return;
    if (
      lowerName.startsWith("__host-") &&
      !(cookie.secure && isSecure && !cookie.domain && cookie.path === "/")
    ) {
      return;
    }

    let domainKey = host;
    let hostOnly = true;
    if (cookie.domain) {
      const cookieDomain = normalizeCookieDomain(cookie.domain);
      if (isIPHost(host)) {
        // An IP address only domain-matches itself (RFC 6265 §5.1.3): no parent "domains"
        if (cookieDomain !== host) return;
      } else {
        // Reject Set-Cookie whose Domain does not domain-match the request host (RFC 6265 §5.3)
        if (!cookieDomain || (host !== cookieDomain && !host.endsWith(`.${cookieDomain}`))) {
          return;
        }
        // RFC 6265 §5.3 step 5: a public suffix is only accepted as a host-only cookie of that host
        if (this.isPublicSuffix(cookieDomain)) {
          if (cookieDomain !== host) return;
        } else {
          domainKey = cookieDomain;
          hostOnly = false;
        }
      }
    }

    const path = cookie.path?.startsWith("/") ? cookie.path : defaultCookiePath(parsed.pathname);
    const now = Date.now();
    let expiresAt: number | undefined;
    if (cookie.maxAge !== undefined && Number.isFinite(cookie.maxAge)) {
      expiresAt = cookie.maxAge <= 0 ? 0 : now + cookie.maxAge * 1000;
    } else if (cookie.expires && !Number.isNaN(cookie.expires.getTime())) {
      expiresAt = cookie.expires.getTime();
    }

    // RFC 6265bis §5.7 ("leave Secure cookies alone"): a non-Secure cookie set from an insecure
    // URL must not overwrite or shadow a Secure cookie of the same name for an overlapping domain
    // and path.
    if (!cookie.secure && !isSecure && this.shadowsSecureCookie(cookie.name, domainKey, path))
      return;

    const key = `${cookie.name};${path}`;
    let bucket = this.store.get(domainKey);

    if (expiresAt !== undefined && expiresAt <= now) {
      this.deleteEntry(domainKey, key);
      return;
    }

    if (!bucket) {
      bucket = new Map();
      this.store.set(domainKey, bucket);
    }
    const previous = bucket.get(key);
    if (!previous) {
      if (bucket.size >= this.maxPerDomain) this.evictOldest(domainKey);
      if (this.count >= this.maxTotal) this.evictOldest();
      if (!this.store.has(domainKey)) this.store.set(domainKey, bucket);
      this.count++;
    }
    bucket.set(key, {
      cookie: { ...cookie, path, ...(hostOnly ? {} : { domain: domainKey }) },
      rawValue,
      hostOnly,
      path,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      createdAt: previous?.createdAt ?? now
    });
  }

  /** Delete every cookie called `name` that would be sent to `url`'s host (all paths). */
  async delete(url: string, name: string): Promise<void> {
    const parsed = this.parseUrl(url);
    if (!parsed) return;
    const host = normalizeCookieDomain(parsed.hostname);
    const labels = host.split(".");
    for (let i = 0; i < labels.length; i++) {
      const domainKey = labels.slice(i).join(".");
      const bucket = this.store.get(domainKey);
      if (!bucket) continue;
      for (const [key, entry] of bucket) {
        if (entry.cookie.name === name && (!entry.hostOnly || domainKey === host)) {
          bucket.delete(key);
          this.count--;
        }
      }
      if (bucket.size === 0) this.store.delete(domainKey);
    }
  }

  async clear(): Promise<void> {
    this.store.clear();
    this.count = 0;
  }

  /**
   * Get the cookies stored for a domain (or host), keyed by name. When several cookies share a
   * name (different paths), the most specific path wins.
   */
  getCookiesForDomain(domain: string): Map<string, Cookie> {
    const result = new Map<string, Cookie>();
    const bucket = this.store.get(normalizeCookieDomain(domain));
    if (!bucket) return result;
    const entries = [...bucket.values()].sort((a, b) => a.path.length - b.path.length);
    for (const entry of entries) result.set(entry.cookie.name, entry.cookie);
    return result;
  }

  /**
   * Get all cookies, grouped by domain/host.
   */
  getAllCookies(): Map<string, Map<string, Cookie>> {
    const result = new Map<string, Map<string, Cookie>>();
    for (const domain of this.store.keys()) {
      result.set(domain, this.getCookiesForDomain(domain));
    }
    return result;
  }
}

/**
 * Create a cookie jar
 */
export function createCookieJar(options?: MemoryCookieJarOptions): CookieJar {
  return new MemoryCookieJar(options);
}
