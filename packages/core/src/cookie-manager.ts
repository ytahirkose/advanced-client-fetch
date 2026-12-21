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
 * In-memory cookie jar following the essentials of RFC 6265:
 * - `Domain` cookies are sent to the domain and its subdomains; host-only cookies only to the host.
 * - Cookies are identified by name + domain + path (same name on different paths coexist).
 * - `Path` (or the default-path) is matched on segment boundaries; more specific paths first.
 * - `Max-Age` takes precedence over `Expires`; `Max-Age<=0` / past `Expires` delete the cookie.
 * - `Secure` cookies are only stored from and sent to `https:`; `__Secure-` / `__Host-` prefix
 *   rules are enforced.
 * - Values are sent back exactly as received (no re-encoding of base64/JWT values).
 */
export class MemoryCookieJar implements CookieJar {
  /** domain (or host for host-only cookies) -> "name;path" -> cookie */
  private store = new Map<string, Map<string, StoredCookie>>();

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
    const labels = host.split('.');
    for (let i = 0; i < labels.length; i++) {
      const domainKey = labels.slice(i).join('.');
      const bucket = this.store.get(domainKey);
      if (!bucket) continue;
      for (const [key, entry] of bucket) {
        if (this.isExpired(entry, now)) {
          bucket.delete(key);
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
    const cookie = parseCookie(cookieString);
    if (!cookie) return;

    const host = normalizeCookieDomain(parsed.hostname);
    const isSecure = parsed.protocol === 'https:';
    const rawValue = splitNameValue(cookieString.split(';')[0])[1];

    // Secure cookies may only be set from secure origins; enforce cookie name prefixes
    if (cookie.secure && !isSecure) return;
    if (cookie.name.startsWith('__Secure-') && !(cookie.secure && isSecure)) return;
    if (
      cookie.name.startsWith('__Host-') &&
      !(cookie.secure && isSecure && !cookie.domain && cookie.path === '/')
    ) {
      return;
    }

    let domainKey = host;
    let hostOnly = true;
    if (cookie.domain) {
      const cookieDomain = normalizeCookieDomain(cookie.domain);
      // Reject Set-Cookie whose Domain does not domain-match the request host (RFC 6265 §5.3)
      if (!cookieDomain || (host !== cookieDomain && !host.endsWith(`.${cookieDomain}`))) {
        return;
      }
      domainKey = cookieDomain;
      hostOnly = false;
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

    const key = `${cookie.name};${path}`;
    let bucket = this.store.get(domainKey);

    if (expiresAt !== undefined && expiresAt <= now) {
      bucket?.delete(key);
      if (bucket && bucket.size === 0) this.store.delete(domainKey);
      return;
    }

    if (!bucket) {
      bucket = new Map();
      this.store.set(domainKey, bucket);
    }
    const previous = bucket.get(key);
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
        }
      }
      if (bucket.size === 0) this.store.delete(domainKey);
    }
  }

  async clear(): Promise<void> {
    this.store.clear();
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
export function createCookieJar(): CookieJar {
  return new MemoryCookieJar();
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
      for (const cookie of getSetCookies(ctx.res.headers)) {
        await cookieJar.set(ctx.req.url, cookie);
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
      for (const cookie of getSetCookies(ctx.res.headers)) {
        await cookieJar.set(ctx.req.url, cookie);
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
  return async (ctx: Context, next: () => Promise<void>) => {
    try {
      const url = new URL(ctx.req.url);
      const hostname = url.hostname;
      
      // Check if domain is allowed (exact match or label-boundary subdomain match)
      const normalizedHost = hostname.replace(/\.+$/, '').toLowerCase();
      const isAllowed = allowedDomains.some((domain) => {
        const normalizedDomain = domain.replace(/^\./, '').replace(/\.+$/, '').toLowerCase();
        return (
          normalizedDomain.length > 0 &&
          (normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`))
        );
      });
      if (!isAllowed) {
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
      
      await next();
      
      // Extract cookies from response
      if (ctx.res) {
        for (const cookie of getSetCookies(ctx.res.headers)) {
          await cookieJar.set(ctx.req.url, cookie);
        }
      }
    } catch {
      // Invalid URL, skip cookie handling
      await next();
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