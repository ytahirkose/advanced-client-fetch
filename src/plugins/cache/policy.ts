import type { Context } from "../../core/index";
import { parseHttpDate } from "../../core/index";
import { reuseDirectives } from "../shared/cache-control";
import { DEFAULT_MAX_ENTRY_BYTES } from "../shared/stored-response";

export const STREAMING_CONTENT_TYPE: RegExp =
  /text\/event-stream|application\/(?:x-)?ndjson|application\/jsonl/i;

/** `maxEntryBytes` with the default for anything that is not a usable limit. */
export function entryLimit(maxEntryBytes: number | undefined): number {
  return maxEntryBytes !== undefined && Number.isFinite(maxEntryBytes) && maxEntryBytes >= 0
    ? maxEntryBytes
    : DEFAULT_MAX_ENTRY_BYTES;
}

/** Streaming responses are consumed incrementally and must never be buffered into a cache. */
export function isStreamingExchange(ctx: Context, response?: Response): boolean {
  // Raw `Response` (document) and stream results are read by the caller at its own pace (or never):
  // caching them would keep reading the body in the background after the caller cancelled it.
  if (ctx.meta?.responseType === "stream" || ctx.meta?.responseType === "document") return true;
  const type = response?.headers.get("content-type") ?? ctx.req.headers.get("accept") ?? "";
  return STREAMING_CONTENT_TYPE.test(type);
}

export function hasExplicitFreshness(response: Response): boolean {
  const cc = response.headers.get("cache-control") ?? "";
  return /(?:^|,)\s*(?:max-age|s-maxage)="?\d+/i.test(cc) || response.headers.has("expires");
}

export function isBypassed(meta: Record<string, any> | undefined): boolean {
  return meta?.cache === false;
}

export function defaultValidateResponse(response: Response): boolean {
  if (!isStorableStatus(response)) return false;
  const directives = reuseDirectives(response);
  return !directives.noStore && !directives.private;
}

/**
 * How long (ms) a response may be reused. The time it already spent in a CDN or proxy cache (`Age`)
 * counts (RFC 9111 §4.2.3); without freshness headers it is `defaultTTL`.
 */
export function calculateTTL(response: Response, defaultTTL: number): number {
  const lifetime = freshnessLifetime(response);
  if (lifetime === undefined) return defaultTTL;
  const age = /^\s*(\d+)/.exec(response.headers.get("age") ?? "");
  return Math.max(lifetime - (age ? Number(age[1]) * 1000 : 0), 0);
}

/** `Cache-Control: must-revalidate`: never serve it stale (RFC 9111 §5.2.2.2) */
export function mustRevalidate(response: Response): boolean {
  return /must-revalidate/i.test(response.headers.get("cache-control") ?? "");
}

/** Freshness lifetime (ms) the server gave; `undefined` when it gave none. */
function freshnessLifetime(response: Response): number | undefined {
  const cacheControl = response.headers.get("cache-control")?.toLowerCase();
  if (!cacheControl) return expiresTTL(response);

  // no-cache requires revalidation before every reuse; no-store forbids storage
  const directives = reuseDirectives(response);
  if (directives.noCache || directives.noStore) {
    return 0;
  }

  const maxAgeMatch = cacheControl.match(/(?:^|,\s*)max-age="?(\d+)/);
  if (maxAgeMatch) {
    return parseInt(maxAgeMatch[1]!, 10) * 1000;
  }

  const sMaxAgeMatch = cacheControl.match(/(?:^|,\s*)s-maxage="?(\d+)/);
  if (sMaxAgeMatch) {
    return parseInt(sMaxAgeMatch[1]!, 10) * 1000;
  }
  // Present but unreadable (`public max-age=0`, `max-age=-1`): stale (RFC 9111 §4.2.1), never the
  // default TTL
  if (/max-age|s-maxage/.test(cacheControl)) return 0;

  return expiresTTL(response);
}

/**
 * Freshness from `Expires` (RFC 9111 §4.2.1: `Expires` minus the response `Date`, or now). An
 * invalid date or one in the past means "already expired" (§5.3): 0. `undefined` when absent.
 */
function expiresTTL(response: Response): number | undefined {
  const expires = response.headers.get("expires");
  if (expires === null) return undefined;
  // Strict HTTP-date: V8's lenient Date.parse reads "2030" or "x 2030" as dates (RFC 9111 §5.3:
  // an invalid Expires means already expired)
  const expiresAt = parseHttpDate(expires);
  if (Number.isNaN(expiresAt)) return 0;
  const date = parseHttpDate(response.headers.get("date"));
  const ttl = expiresAt - (Number.isNaN(date) ? Date.now() : date);
  return Math.max(ttl, 0);
}

/** Only complete representations may be stored (never 206 partial content, 304, ...). */
export function isStorableStatus(response: Response): boolean {
  return response.status === 200 || response.status === 203;
}

/** Range requests produce partial (206) responses; they are never served from or stored in the cache. */
export function isRangeRequest(request: Request): boolean {
  return request.headers.has("range");
}
