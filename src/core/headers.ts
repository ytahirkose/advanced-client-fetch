import { ConfigurationError } from "./errors";
import type { Headers } from "./types";

/**
 * Check if value is Headers
 */
export function isHeaders(value: any): value is Headers {
  return value instanceof Headers;
}

/**
 * Merge headers
 */
export function mergeHeaders(
  ...sources: (Record<string, string> | Headers | undefined)[]
): Headers {
  const headers = new Headers();

  for (const source of sources) {
    if (!source) continue;

    if (isHeaders(source)) {
      source.forEach((value, key) => {
        headers.set(key, value);
      });
    } else {
      Object.entries(source).forEach(([key, value]) => {
        headers.set(key, value);
      });
    }
  }

  return headers;
}

/**
 * `ctx.meta` key (registered symbol) holding the client's frozen `sensitiveHeaders`: unlike
 * `ctx.meta.sensitiveHeaders` a request's `meta` cannot replace it. Plugins union both.
 * @internal
 */
export const CLIENT_SENSITIVE_HEADERS: unique symbol = Symbol.for(
  "advanced-client-fetch.clientSensitiveHeaders"
) as any;

/**
 * `ctx.meta` key set by the client when the caller passed `maxRedirects: 0`. `redirect: 'manual'` on
 * the request does not tell: an outer `createSSRFProtection()` sets it while it follows redirects.
 * @internal
 */
export const RETURN_REDIRECT_RESPONSE: unique symbol = Symbol.for(
  "advanced-client-fetch.returnRedirectResponse"
) as any;

/** RFC 9110 §5.6.2 token, lower-case (header names are compared lower-case) */
export const HEADER_NAME_TOKEN: RegExp = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;

/**
 * Normalise a list of header names: trimmed, lower-case, de-duplicated; empty entries are skipped.
 * Invalid names (not an RFC 9110 token) throw a `ConfigurationError` naming `option`, or are
 * dropped when `lenient` (per-request input must never throw).
 * @internal
 */
export function normalizeHeaderNames(list: unknown, option: string, lenient = false): string[] {
  if (list === undefined || list === null) return [];
  const items: unknown[] | undefined =
    typeof list === "string" ? [list] : Array.isArray(list) ? list : undefined;
  if (!items) {
    if (lenient) return [];
    throw new ConfigurationError(`${option} must be an array of header names`, option);
  }
  const names = new Set<string>();
  for (const item of items) {
    const name = typeof item === "string" ? item.trim().toLowerCase() : undefined;
    if (name === "") continue;
    if (name === undefined || !HEADER_NAME_TOKEN.test(name)) {
      if (lenient) continue;
      throw new ConfigurationError(
        `${option}: ${JSON.stringify(item)} is not a valid header name`,
        option
      );
    }
    names.add(name);
  }
  return [...names];
}
