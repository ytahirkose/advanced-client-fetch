import type { Cookie } from "../types";

/**
 * Parse cookies from a cookie string
 */
export function parseCookies(cookieString: string): Map<string, string> {
  const cookies = new Map<string, string>();

  if (!cookieString) {
    return cookies;
  }

  const pairs = cookieString.split(";");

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
export function splitNameValue(pair: string): [string, string] {
  const trimmed = pair.trim();
  const idx = trimmed.indexOf("=");
  if (idx === -1) return [trimmed, ""];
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
    if (header[i] === ",") {
      // Look ahead: skip whitespace, read a token, expect '=' before any ';' or ','
      let j = i + 1;
      while (j < len && /\s/.test(header[j]!)) j++;
      const tokenStart = j;
      while (j < len && header[j] !== "=" && header[j] !== ";" && header[j] !== ",") j++;
      if (j < len && header[j] === "=" && j > tokenStart) {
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
  if (typeof getSetCookie === "function") {
    const values = getSetCookie.call(headers) as string[];
    if (Array.isArray(values)) return values;
  }
  return splitSetCookieHeader(headers.get("set-cookie"));
}

/**
 * Format cookies for HTTP headers
 */
export function formatCookies(cookies: Map<string, string>): string {
  const pairs: string[] = [];

  for (const [name, value] of cookies.entries()) {
    pairs.push(`${name}=${encodeURIComponent(value)}`);
  }

  return pairs.join("; ");
}

/**
 * Parse a single cookie with attributes
 */
export function parseCookie(cookieString: string): Cookie | null {
  const parts = cookieString.split(";");
  const [nameValue] = parts;
  const [name, value] = splitNameValue(nameValue!);

  if (!name) {
    return null;
  }

  const cookie: Cookie = {
    name,
    value: safeDecode(value)
  };

  // Parse attributes
  for (let i = 1; i < parts.length; i++) {
    const [attrName, attrValue] = splitNameValue(parts[i]!);
    const lowerAttrName = attrName.toLowerCase();

    switch (lowerAttrName) {
      case "domain":
        cookie.domain = attrValue.replace(/^\./, "").toLowerCase();
        break;
      case "path":
        cookie.path = attrValue;
        break;
      case "expires":
        cookie.expires = new Date(attrValue);
        break;
      case "max-age": {
        const parsed = parseInt(attrValue, 10);
        if (Number.isFinite(parsed)) cookie.maxAge = parsed;
        break;
      }
      case "secure":
        cookie.secure = true;
        break;
      case "httponly":
        cookie.httpOnly = true;
        break;
      case "samesite":
        cookie.sameSite = attrValue.toLowerCase() as "strict" | "lax" | "none";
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
