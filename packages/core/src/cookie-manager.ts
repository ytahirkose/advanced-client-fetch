/**
 * Cookie management for Advanced Client Fetch
 * Provides cookie parsing, formatting, and middleware
 */

import type { Middleware, Context, Cookie, CookieOptions, CookieJar } from './types';
import { cloneRequest } from './utils';

/**
 * Parse cookies from a cookie string
 */
export function parseCookies(cookieString: string): Map<string, string> {
  const cookies = new Map<string, string>();
  
  if (!cookieString) {
    return cookies;
  }
  
  const pairs = cookieString.split(';');
  
  for (const pair of pairs) {
    const [name, value] = splitNameValue(pair);
    if (name && value) {
      cookies.set(name, safeDecode(value));
    }
  }
  
  return cookies;
}

/**
 * Split "name=value" on the FIRST '=' only (cookie values may contain '=', e.g. base64)
 */
function splitNameValue(pair: string): [string, string] {
  const trimmed = pair.trim();
  const idx = trimmed.indexOf('=');
  if (idx === -1) return [trimmed, ''];
  return [trimmed.slice(0, idx).trim(), trimmed.slice(idx + 1).trim()];
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Split a combined `Set-Cookie` header value (several cookies joined with ", ") into individual
 * cookie strings. Commas inside attribute values such as `Expires=Wed, 21 Oct 2015 07:28:00 GMT`
 * are preserved: a comma only separates cookies when it is followed by a `name=` token.
 */
export function splitSetCookieHeader(header: string | null | undefined): string[] {
  if (!header) return [];
  const result: string[] = [];
  let start = 0;
  let i = 0;
  const len = header.length;

  while (i < len) {
    if (header[i] === ',') {
      // Look ahead: skip whitespace, read a token, expect '=' before any ';' or ','
      let j = i + 1;
      while (j < len && /\s/.test(header[j])) j++;
      const tokenStart = j;
      while (j < len && header[j] !== '=' && header[j] !== ';' && header[j] !== ',') j++;
      if (j < len && header[j] === '=' && j > tokenStart) {
        const part = header.slice(start, i).trim();
        if (part) result.push(part);
        start = tokenStart;
        i = tokenStart;
        continue;
      }
    }
    i++;
  }
  const last = header.slice(start).trim();
  if (last) result.push(last);
  return result;
}

/**
 * Get every `Set-Cookie` header of a response.
 * Uses `Headers.getSetCookie()` when available, otherwise falls back to an Expires-aware splitter.
 */
export function getSetCookies(headers: Headers): string[] {
  const getSetCookie = (headers as any).getSetCookie;
  if (typeof getSetCookie === 'function') {
    const values = getSetCookie.call(headers) as string[];
    if (Array.isArray(values)) return values;
  }
  return splitSetCookieHeader(headers.get('set-cookie'));
}

/**
 * Format cookies for HTTP headers
 */
export function formatCookies(cookies: Map<string, string>): string {
  const pairs: string[] = [];
  
  for (const [name, value] of cookies.entries()) {
    pairs.push(`${name}=${encodeURIComponent(value)}`);
  }
  
  return pairs.join('; ');
}

/**
 * Parse a single cookie with attributes
 */
export function parseCookie(cookieString: string): Cookie | null {
  const parts = cookieString.split(';');
  const [nameValue] = parts;
  const [name, value] = splitNameValue(nameValue);
  
  if (!name) {
    return null;
  }
  
  const cookie: Cookie = {
    name,
    value: safeDecode(value)
  };
  
  // Parse attributes
  for (let i = 1; i < parts.length; i++) {
    const [attrName, attrValue] = splitNameValue(parts[i]);
    const lowerAttrName = attrName.toLowerCase();
    
    switch (lowerAttrName) {
      case 'domain':
        cookie.domain = attrValue.replace(/^\./, '').toLowerCase();
        break;
      case 'path':
        cookie.path = attrValue;
        break;
      case 'expires':
        cookie.expires = new Date(attrValue);
        break;
      case 'max-age': {
        const parsed = parseInt(attrValue, 10);
        if (Number.isFinite(parsed)) cookie.maxAge = parsed;
        break;
      }
      case 'secure':
        cookie.secure = true;
        break;
      case 'httponly':
        cookie.httpOnly = true;
        break;
      case 'samesite':
        cookie.sameSite = attrValue.toLowerCase() as 'strict' | 'lax' | 'none';
        break;
    }
  }
  
  return cookie;
}

/**
 * Format a cookie for Set-Cookie header
 */
export function formatCookie(cookie: Cookie): string {
  let cookieString = `${cookie.name}=${encodeURIComponent(cookie.value)}`;
  
  if (cookie.domain) {
    cookieString += `; Domain=${cookie.domain}`;
  }
  
  if (cookie.path) {
    cookieString += `; Path=${cookie.path}`;
  }
  
  if (cookie.expires) {
    cookieString += `; Expires=${cookie.expires.toUTCString()}`;
  }
  
  if (cookie.maxAge !== undefined) {
    cookieString += `; Max-Age=${cookie.maxAge}`;
  }
  
  if (cookie.secure) {
    cookieString += `; Secure`;
  }
  
  if (cookie.httpOnly) {
    cookieString += `; HttpOnly`;
  }
  
  if (cookie.sameSite) {
    cookieString += `; SameSite=${cookie.sameSite}`;
  }
  
  return cookieString;
}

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
  if (!pathname.startsWith('/')) return '/';
  const idx = pathname.lastIndexOf('/');
  return idx <= 0 ? '/' : pathname.slice(0, idx);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  return (
    requestPath === cookiePath ||
    (requestPath.startsWith(cookiePath) &&
      (cookiePath.endsWith('/') || requestPath.charAt(cookiePath.length) === '/'))
  );
}

function normalizeCookieDomain(domain: string): string {
  return domain.trim().replace(/^\./, '').replace(/\.+$/, '').toLowerCase();
}

/**
 * Multi-label public suffixes and shared-hosting domains under which a `Domain` cookie would reach
 * unrelated sites. A small, conservative built-in list (no full Public Suffix List is bundled to
 * keep the package small); single-label domains (`com`, `localhost`) are always treated as public.
 * Pass `isPublicSuffix` to `new MemoryCookieJar({ isPublicSuffix })` to plug in a full PSL.
 */
const KNOWN_PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'ltd.uk', 'plc.uk', 'me.uk', 'net.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'co.nz', 'org.nz', 'co.za', 'co.in', 'co.kr', 'or.kr', 'co.il', 'co.id',
  'com.br', 'com.cn', 'com.tr', 'org.tr', 'net.tr', 'gov.tr', 'edu.tr', 'com.mx', 'com.ar',
  'com.tw', 'com.hk', 'com.sg', 'com.my', 'com.ua', 'com.pl', 'com.es',
  'github.io', 'gitlab.io', 'herokuapp.com', 'vercel.app', 'netlify.app', 'pages.dev',
  'workers.dev', 'appspot.com', 'web.app', 'firebaseapp.com', 'blogspot.com', 'cloudfront.net',
  'amazonaws.com', 's3.amazonaws.com', 'azurewebsites.net', 'onrender.com', 'fly.dev',
  'glitch.me', 'ngrok.io', 'ngrok-free.app', 'netlify.com', 'surge.sh', 'deno.dev', 'repl.co'
]);

function isIPHost(host: string): boolean {
  // WHATWG URL hostnames: IPv4 is canonical dotted-decimal, IPv6 is bracketed
  return host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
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
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
    this.maxPerDomain = positive(options.maxCookiesPerDomain, 50);
    this.maxTotal = positive(options.maxCookies, 3000);
    this.maxSize = positive(options.maxCookieSize, 4096);
  }

  private isPublicSuffix(domain: string): boolean {
    if (!domain.includes('.')) return true;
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
        if (!oldest || entry.createdAt < oldest.createdAt) oldest = { domain, key, createdAt: entry.createdAt };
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
    if (!parsed) return '';
    const host = normalizeCookieDomain(parsed.hostname);
    const isSecure = parsed.protocol === 'https:';
    const now = Date.now();
    const matches: StoredCookie[] = [];

    // Walk the host and its parent domains: a.b.example.com, b.example.com, example.com, com
    // (an IP address has no parent domains)
    const labels = isIPHost(host) ? [host] : host.split('.');
    for (let i = 0; i < labels.length; i++) {
      const domainKey = labels.slice(i).join('.');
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
        if (!pathMatches(parsed.pathname || '/', entry.path)) continue;
        matches.push(entry);
      }
      if (bucket.size === 0) this.store.delete(domainKey);
    }

    // RFC 6265 §5.4: longer paths first, then earlier creation time
    matches.sort((a, b) => b.path.length - a.path.length || a.createdAt - b.createdAt);
    return matches.map((entry) => `${entry.cookie.name}=${entry.rawValue}`).join('; ');
  }

  async set(url: string, cookieString: string): Promise<void> {
    const parsed = this.parseUrl(url);
    if (!parsed) return;
    if (typeof cookieString !== 'string' || COOKIE_CTL.test(cookieString)) return;
    if (cookieString.length > this.maxSize) return;
    const cookie = parseCookie(cookieString);
    if (!cookie) return;

    const host = normalizeCookieDomain(parsed.hostname);
    const isSecure = parsed.protocol === 'https:';
    const rawValue = splitNameValue(cookieString.split(';')[0])[1];

    // Secure cookies may only be set from secure origins; enforce cookie name prefixes, matched
    // case-insensitively (RFC 6265bis §5.7, as browsers do: `__host-` is a `__Host-` cookie)
    if (cookie.secure && !isSecure) return;
    const lowerName = cookie.name.toLowerCase();
    if (lowerName.startsWith('__secure-') && !(cookie.secure && isSecure)) return;
    if (
      lowerName.startsWith('__host-') &&
      !(cookie.secure && isSecure && !cookie.domain && cookie.path === '/')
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

    const path =
      cookie.path && cookie.path.startsWith('/') ? cookie.path : defaultCookiePath(parsed.pathname);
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
    if (!cookie.secure && !isSecure && this.shadowsSecureCookie(cookie.name, domainKey, path)) return;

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
    const labels = host.split('.');
    for (let i = 0; i < labels.length; i++) {
      const domainKey = labels.slice(i).join('.');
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

/**
 * URL a response's `Set-Cookie` headers belong to: when fetch followed redirects itself the
 * response comes from its final URL, not from the request URL.
 */
function responseCookieUrl(ctx: Context): string {
  const res = ctx.res as Response | undefined;
  return (res && typeof res.url === 'string' && res.url) || ctx.req.url;
}

/**
 * Create cookie middleware
 */
export function createCookieMiddleware(cookieJar: CookieJar): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    // Add cookies to request
    const cookieString = await cookieJar.get(ctx.req.url);
    if (cookieString) {
      const headers = new Headers(ctx.req.headers);
      headers.set('Cookie', cookieString);
      ctx.req = cloneRequest(ctx.req, { headers });
      ctx.request = ctx.req;
    }
    
    await next();
    
    // Extract cookies from response
    if (ctx.res) {
      const target = responseCookieUrl(ctx);
      for (const cookie of getSetCookies(ctx.res.headers)) {
        await cookieJar.set(target, cookie);
      }
    }
  };
}

/**
 * Create cookie middleware with options
 */
export function createCookieMiddlewareWithOptions(
  cookieJar: CookieJar,
  options: {
    autoSend?: boolean;
    autoReceive?: boolean;
    secure?: boolean;
    sameSite?: 'strict' | 'lax' | 'none';
  } = {}
): Middleware {
  const { autoSend = true, autoReceive = true, secure = false, sameSite = 'lax' } = options;
  
  return async (ctx: Context, next: () => Promise<void>) => {
    // Add cookies to request
    if (autoSend) {
      const cookieString = await cookieJar.get(ctx.req.url);
      if (cookieString) {
        const headers = new Headers(ctx.req.headers);
        headers.set('Cookie', cookieString);
        ctx.req = cloneRequest(ctx.req, { headers });
        ctx.request = ctx.req;
      }
    }
    
    await next();
    
    // Extract cookies from response
    if (autoReceive && ctx.res) {
      const target = responseCookieUrl(ctx);
      for (const cookie of getSetCookies(ctx.res.headers)) {
        await cookieJar.set(target, cookie);
      }
    }
  };
}

/**
 * Create cookie middleware for specific domains
 */
export function createDomainCookieMiddleware(
  cookieJar: CookieJar,
  allowedDomains: string[]
): Middleware {
  const isAllowedHost = (rawUrl: string): boolean => {
    let hostname: string;
    try {
      hostname = new URL(rawUrl).hostname;
    } catch {
      return false;
    }
    // Exact match or label-boundary subdomain match
    const normalizedHost = hostname.replace(/\.+$/, '').toLowerCase();
    return allowedDomains.some((domain) => {
      const normalizedDomain = domain.replace(/^\./, '').replace(/\.+$/, '').toLowerCase();
      return (
        normalizedDomain.length > 0 &&
        (normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`))
      );
    });
  };

  return async (ctx: Context, next: () => Promise<void>) => {
    if (!isAllowedHost(ctx.req.url)) {
      await next();
      return;
    }

    // Add cookies to request
    const cookieString = await cookieJar.get(ctx.req.url);
    if (cookieString) {
      const headers = new Headers(ctx.req.headers);
      headers.set('Cookie', cookieString);
      ctx.req = cloneRequest(ctx.req, { headers });
      ctx.request = ctx.req;
    }

    // Errors from the rest of the chain propagate (they used to trigger a second next() call)
    await next();

    // Extract cookies from response (only when the responding host is allowed too)
    if (ctx.res) {
      const target = responseCookieUrl(ctx);
      if (!isAllowedHost(target)) return;
      for (const cookie of getSetCookies(ctx.res.headers)) {
        await cookieJar.set(target, cookie);
      }
    }
  };
}

/**
 * Cookie utilities
 */
export class CookieUtils {
  /**
   * Check if a cookie is expired
   */
  static isExpired(cookie: Cookie): boolean {
    if (cookie.expires) {
      return cookie.expires < new Date();
    }
    return false;
  }
  
  /**
   * Check if a cookie is secure
   */
  static isSecure(cookie: Cookie): boolean {
    return cookie.secure === true;
  }
  
  /**
   * Check if a cookie is HTTP-only
   */
  static isHttpOnly(cookie: Cookie): boolean {
    return cookie.httpOnly === true;
  }
  
  /**
   * Get cookie age in milliseconds
   */
  static getAge(cookie: Cookie): number | null {
    if (cookie.maxAge !== undefined) {
      return cookie.maxAge * 1000;
    }
    if (cookie.expires) {
      return cookie.expires.getTime() - Date.now();
    }
    return null;
  }
  
  /**
   * Create a simple cookie
   */
  static createSimple(name: string, value: string, options: CookieOptions = {}): Cookie {
    return {
      name,
      value,
      ...options
    };
  }
  
  /**
   * Create a session cookie (no expiration)
   */
  static createSession(name: string, value: string, options: CookieOptions = {}): Cookie {
    return {
      name,
      value,
      ...options
    };
  }
  
  /**
   * Create a persistent cookie with expiration
   */
  static createPersistent(
    name: string, 
    value: string, 
    maxAge: number, 
    options: CookieOptions = {}
  ): Cookie {
    return {
      name,
      value,
      maxAge,
      ...options
    };
  }
}