/**
 * Utility functions for Advanced Client Fetch
 */

import type { Headers, Request, Response, KeyGeneratorOptions } from './types';
import { TimeoutError } from './errors';

export type { KeyGeneratorOptions };

/**
 * Check if value is a plain object
 */
export function isPlainObject(value: any): value is Record<string, any> {
  return value !== null && 
         typeof value === 'object' && 
         Object.prototype.toString.call(value) === '[object Object]';
}

/**
 * Check if value is a URL
 */
export function isURL(value: any): value is URL {
  return value instanceof URL;
}

/**
 * Check if value is Headers
 */
export function isHeaders(value: any): value is Headers {
  return value instanceof Headers;
}

/**
 * Check if HTTP method is idempotent
 */
export function isIdempotentMethod(method: string): boolean {
  const idempotentMethods = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'];
  return idempotentMethods.includes(method.toUpperCase());
}

const URL_PLACEHOLDER_BASE = 'http://base.invalid';

/**
 * `true` when `url` resolves to the same origin as `baseURL` and to its path or below it (after
 * WHATWG dot-segment normalisation, so `../` and `%2e%2e/` are taken into account). Relative
 * `baseURL`s (e.g. `/api` in a browser) are compared as paths.
 */
export function isWithinBaseURL(url: string, baseURL: string): boolean {
  let target: URL;
  let base: URL;
  try {
    base = new URL(baseURL, URL_PLACEHOLDER_BASE);
    target = new URL(url, base);
  } catch {
    return false;
  }
  if (target.origin !== base.origin) return false;
  if (hasEncodedDotSegment(target.pathname)) return false;
  const basePath = base.pathname.replace(/\/+$/, '');
  return target.pathname === basePath || target.pathname.startsWith(`${basePath}/`) || basePath === '';
}

/** Overlong UTF-8 / IIS `%uXXXX` spellings of `.`, `/` and `\` that some servers still decode. */
const NONSTANDARD_SEPARATORS: [RegExp, string][] = [
  [/%c0%ae|%e0%80%ae|%c0%2e/gi, '.'],
  [/%c0%af|%e0%80%af|%c0%2f/gi, '/'],
  [/%c1%9c|%c0%5c|%e0%81%9c/gi, '\\']
];

function decodeSegmentOnce(value: string): string {
  let out = value;
  for (const [pattern, replacement] of NONSTANDARD_SEPARATORS) out = out.replace(pattern, replacement);
  out = out.replace(/%u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  try {
    out = decodeURIComponent(out);
  } catch {
    // malformed sequences elsewhere: decode the ASCII escapes only
    out = out.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
  // fullwidth `．` `／` `＼` (normalised to ASCII by some stacks)
  return out.replace(/\uff0e/g, '.').replace(/\uff0f/g, '/').replace(/\uff3c/g, '\\');
}

/** `..`, also with a `;param` suffix (Tomcat/Spring) or surrounding whitespace/control characters. */
function isDotDotPart(part: string): boolean {
  const withoutParams = part.split(';')[0];
  return withoutParams.replace(/[\u0000-\u0020]/g, '') === '..';
}

/**
 * True when a path segment is a `..` segment in disguise: `..;` path parameters, or a form that
 * percent-decodes (repeatedly, until stable, at most 5 rounds) to one, including encoded `/` `\`,
 * double encoding, overlong UTF-8 (`%c0%ae`), IIS `%u002e` and fullwidth separators. Encoded slashes
 * that do not form a dot segment (`group%2Fproject`, `a%2F..b`) are fine.
 */
function hasEncodedDotSegment(pathname: string): boolean {
  for (const segment of pathname.split('/')) {
    let value = segment;
    for (let round = 0; round <= 5; round++) {
      if (value.split(/[\\/]/).some(isDotDotPart)) return true;
      if (!/%|\uff0e|\uff0f|\uff3c/i.test(value)) break;
      const next = decodeSegmentOnce(value);
      if (next === value) break;
      value = next;
    }
  }
  return false;
}


/**
 * Build the request URL from `baseURL`, `url` and `query`.
 *
 * By default an absolute `url` (`https://...`, or another scheme) replaces `baseURL`; a
 * protocol-relative `//host/...` is passed through unchanged (browsers resolve it against the page
 * origin; Node's `Request` rejects it). With `allowAbsoluteUrls = false` it is treated as a path
 * below `baseURL` (`//users` -> `<baseURL>/users`), like any absolute URL. Pass
 * `allowAbsoluteUrls = false` to always resolve `url` below `baseURL`, path included (`../` is
 * rejected); use this when the path can come from user/LLM input, so default headers such as
 * `Authorization` can never be sent to another host or another part of the API.
 */
export function buildURL(
  baseURL?: string,
  url?: string | URL,
  query?: Record<string, any>,
  paramsSerializer?: (params: Record<string, any>) => string,
  allowAbsoluteUrls: boolean = true
): string {
  if (!url) {
    throw new Error('URL is required');
  }

  let fullURL: string;

  if (baseURL && !allowAbsoluteUrls) {
    // Untrusted paths can never escape baseURL (absolute / protocol-relative / other-scheme URLs
    // are treated as a path below baseURL, as axios does with `allowAbsoluteUrls: false`).
    const raw = typeof url === 'string' ? url : url.toString();
    fullURL = joinBaseAndPath(baseURL, raw);
    // Dot segments (`../`, `%2e%2e/`) must not climb out of the baseURL path either.
    if (!isWithinBaseURL(fullURL, baseURL)) {
      throw new Error(`URL ${raw} resolves outside baseURL ${baseURL} (allowAbsoluteUrls: false)`);
    }
  } else if (typeof url === 'string') {
    // Check if URL is absolute (including non-http schemes so SSRF guards see them as schemes, not relative paths)
    if (isAbsoluteURL(url) || /^(?:[a-z][a-z0-9+.-]*:\/\/|data:|javascript:|vbscript:|blob:|about:|file:)/i.test(url)) {
      fullURL = url;
    } else if (baseURL) {
      // Combine base URL with relative path
      fullURL = joinBaseAndPath(baseURL, url);
    } else {
      fullURL = url;
    }
  } else {
    fullURL = url.toString();
  }
  
  // Add query parameters
  if (query && Object.keys(query).length > 0) {
    const serializer = paramsSerializer || defaultParamsSerializer;
    const queryString = serializer(query);
    if (queryString) {
      // Query parameters go before a `#fragment` (after it they would never be sent)
      const hashIndex = fullURL.indexOf('#');
      const target = hashIndex === -1 ? fullURL : fullURL.slice(0, hashIndex);
      const hash = hashIndex === -1 ? '' : fullURL.slice(hashIndex);
      const separator = target.includes('?') ? '&' : '?';
      fullURL = `${target}${separator}${queryString}${hash}`;
    }
  }
  
  return fullURL;
}

/**
 * Default query parameter serializer
 */
/** Dates as ISO 8601, plain objects as JSON (instead of a local date string / `[object Object]`). */
function serializeQueryValue(value: unknown): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (value !== null && typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Join a base URL and a path, keeping a query string that is part of the base after the path. */
function joinBaseAndPath(baseURL: string, path: string): string {
  const queryIndex = baseURL.indexOf('?');
  const basePath = queryIndex === -1 ? baseURL : baseURL.slice(0, queryIndex);
  const baseQuery = queryIndex === -1 ? '' : baseURL.slice(queryIndex);
  const base = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  const joined = `${base}/${path.replace(/^\/+/, '')}`;
  if (!baseQuery) return joined;
  const hashIndex = joined.indexOf('#');
  const target = hashIndex === -1 ? joined : joined.slice(0, hashIndex);
  const hash = hashIndex === -1 ? '' : joined.slice(hashIndex);
  return `${target}${target.includes('?') ? `&${baseQuery.slice(1)}` : baseQuery}${hash}`;
}

function defaultParamsSerializer(params: Record<string, any>): string {
  const searchParams = new URLSearchParams();
  
  Object.entries(params).forEach(([key, value]) => {
    if (value !== null && value !== undefined) {
      if (Array.isArray(value)) {
        value.forEach(v => searchParams.append(key, serializeQueryValue(v)));
      } else {
        searchParams.set(key, serializeQueryValue(value));
      }
    }
  });
  
  return searchParams.toString();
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
 * Normalize request body.
 * Binary payloads (ArrayBuffer, typed arrays incl. Node Buffer, DataView), Blob, FormData,
 * URLSearchParams and ReadableStream are passed through untouched; plain objects and arrays are
 * JSON-encoded; other primitives are stringified.
 */
export function normalizeBody(body: any, headers: Headers): BodyInit | undefined {
  if (body === null || body === undefined) {
    return undefined;
  }

  if (typeof body === 'string' || isPassThroughBody(body)) {
    return body;
  }

  // Plain object - stringify as JSON
  if (isPlainObject(body) || Array.isArray(body)) {
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json; charset=utf-8');
    }
    return JSON.stringify(body);
  }

  // Convert primitives (number, boolean, bigint, ...) to string
  return String(body);
}

function isPassThroughBody(body: any): boolean {
  return (
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    (typeof SharedArrayBuffer !== 'undefined' && body instanceof SharedArrayBuffer) ||
    (typeof Blob !== 'undefined' && body instanceof Blob) ||
    (typeof FormData !== 'undefined' && body instanceof FormData) ||
    (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) ||
    isReadableStream(body)
  );
}

/**
 * Check whether a value is a WHATWG ReadableStream
 */
export function isReadableStream(value: any): value is ReadableStream {
  return (
    (typeof ReadableStream !== 'undefined' && value instanceof ReadableStream) ||
    (value !== null && typeof value === 'object' && typeof value.getReader === 'function')
  );
}

/**
 * Size in bytes of a raw body value, or `undefined` when it cannot be determined synchronously
 * (streams, FormData).
 */
export function getBodySize(body: unknown): number | undefined {
  if (body === null || body === undefined) return 0;
  if (typeof body === 'string') return new TextEncoder().encode(body).length;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size;
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return new TextEncoder().encode(body.toString()).length;
  }
  return undefined;
}

/**
 * Registry of the original (pre-stream) body of requests created by the client.
 * `Request.body` is always a ReadableStream, so key generators and size checks use this to
 * inspect the payload synchronously without consuming it.
 */
const requestBodyRegistry = new WeakMap<object, BodyInit>();

/**
 * Remember the original body of a request (used by key generators / size checks)
 */
export function registerRequestBody(request: Request, body: BodyInit | undefined | null): void {
  if (body !== undefined && body !== null) {
    requestBodyRegistry.set(request, body);
  }
}

/**
 * Get the original body registered for a request, if known
 */
export function getRegisteredRequestBody(request: Request): BodyInit | undefined {
  return requestBodyRegistry.get(request);
}

/**
 * Generate a request ID for correlation/logging (NOT a secret).
 *
 * Uses Web Crypto when the runtime exposes it as a global and falls back to `Math.random()` otherwise
 * (Node.js 18 has no global `crypto` unless started with `--experimental-global-webcrypto`).
 */
export function generateRequestId(): string {
  const timestamp = performance.now().toString(36);
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  let random: Uint8Array;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    random = webCrypto.getRandomValues(new Uint8Array(4));
  } else {
    random = new Uint8Array(4);
    for (let i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256);
  }
  const randomStr = Array.from(random, byte => byte.toString(36)).join('');
  return `req_${timestamp}_${randomStr}`;
}

const UNSAFE_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Deep merge objects (own enumerable keys only; blocks prototype pollution keys)
 */
export function deepMerge<T extends Record<string, any>>(target: T, ...sources: Partial<T>[]): T {
  const result = { ...target };

  for (const source of sources) {
    if (!source) continue;

    for (const key of Object.keys(source)) {
      if (UNSAFE_MERGE_KEYS.has(key)) continue;
      const sourceVal = source[key];
      if (sourceVal !== undefined) {
        if (isPlainObject(sourceVal) && isPlainObject(result[key])) {
          (result as Record<string, any>)[key] = deepMerge(result[key], sourceVal as any);
        } else {
          (result as Record<string, any>)[key] = sourceVal as any;
        }
      }
    }
  }

  return result;
}

/**
 * Sleep utility. Rejects with the signal's reason (or an AbortError) when aborted and always
 * removes its abort listener.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }

    const onAbort = () => {
      clearTimeout(timeoutId);
      reject(abortReason(signal!));
    };

    const timeoutId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' ? reason : 'Aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Calculate exponential backoff delay
 */
export function calculateBackoffDelay(
  attempt: number,
  minDelay: number = 100,
  maxDelay: number = 2000,
  factor: number = 2,
  jitter: boolean = true
): number {
  const baseDelay = Math.min(minDelay * Math.pow(factor, attempt - 1), maxDelay);
  
  if (jitter) {
    // Full jitter: random value between 0 and baseDelay
    return Math.random() * baseDelay;
  }
  
  return baseDelay;
}

/**
 * IMF-fixdate (weekday optional), obsolete RFC 850 and asctime() forms of an HTTP-date
 * (RFC 9110 §5.6.7), case-insensitive, `GMT` or `UTC` (both were accepted by earlier releases).
 */
const HTTP_DATE =
  /^(?:(?:(?:mon|tue|wed|thu|fri|sat|sun), ?)?\d{1,2} [a-z]{3} \d{4} \d{2}:\d{2}:\d{2} (?:gmt|utc)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday), \d{2}-[a-z]{3}-\d{2} \d{2}:\d{2}:\d{2} (?:gmt|utc)|(?:mon|tue|wed|thu|fri|sat|sun) [a-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/i;

/** Not an HTTP-date, but unambiguous and accepted by earlier releases */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * Parse an HTTP-date (RFC 9110 §5.6.7: IMF-fixdate, RFC 850, asctime; `GMT`/`UTC`,
 * case-insensitive) or an ISO 8601 timestamp to epoch milliseconds. Anything else is `NaN`
 * (V8's lenient `Date.parse` would turn values such as `"x 2030"` or `"+5"` into dates).
 */
export function parseHttpDate(value: string | null | undefined): number {
  if (typeof value !== 'string') return NaN;
  const trimmed = value.trim();
  if (ISO_DATE.test(trimmed)) return Date.parse(trimmed);
  if (!HTTP_DATE.test(trimmed)) return NaN;
  // asctime() has no zone and is GMT (Date.parse would read it as local time)
  return Date.parse(/(?:gmt|utc)$/i.test(trimmed) ? trimmed : `${trimmed} GMT`);
}

/**
 * Parse Retry-After header
 */
export function parseRetryAfter(retryAfter: string): number {
  const trimmed = retryAfter.trim();
  // Only treat plain non-negative numbers as delay-seconds (avoids misparsing ISO dates like "2026-...")
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const value = Number(trimmed);
    if (Number.isFinite(value) && value >= 0) {
      return value * 1000;
    }
  }

  // Reject negative numeric delays before falling through to Date parsing (V8 parses "-5" as a year).
  if (/^-\d/.test(trimmed)) {
    return 1000;
  }

  // HTTP-date (RFC 9110 §5.6.7) only: V8's lenient Date parser turns garbage such as "+5" or
  // "x 2030" into dates (0 ms or years of delay)
  const time = parseHttpDate(trimmed);
  if (!Number.isNaN(time)) {
    return Math.max(0, time - Date.now());
  }

  // Default to 1 second
  return 1000;
}

/**
 * Check if URL is absolute
 */
export function isAbsoluteURL(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://') || url.startsWith('//');
}

/**
 * Get content type from response
 */
export function getContentType(response: Response): string | null {
  const contentType = response.headers.get('content-type');
  return contentType || null;
}

/**
 * Check if response is JSON
 */
export function isJSONResponse(response: Response): boolean {
  const contentType = getContentType(response);
  return contentType?.includes('application/json') ?? false;
}

/**
 * Check if response is text
 */
export function isTextResponse(response: Response): boolean {
  const contentType = getContentType(response);
  return contentType?.startsWith('text/') ?? false;
}

/**
 * Safe JSON parse
 */
export function safeJSONParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Clone request (keeps the registered original body when the body is not overridden)
 */
export function cloneRequest(request: Request, overrides: RequestInit = {}): Request {
  const cloned = new Request(request, overrides);
  if (!('body' in overrides)) {
    const body = requestBodyRegistry.get(request);
    if (body !== undefined) requestBodyRegistry.set(cloned, body);
  }
  return cloned;
}

/**
 * Get request size in bytes: Content-Length if present, otherwise the size of the registered
 * original body. Returns 0 when unknown (e.g. streams).
 */
export function getRequestSize(request: Request): number {
  const registeredSize = request.body ? getBodySize(requestBodyRegistry.get(request)) : 0;
  const contentLength = request.headers.get('content-length');
  if (contentLength) {
    const trimmed = contentLength.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.max(parsed, registeredSize ?? 0);
      }
    }
  }
  return registeredSize ?? 0;
}

/**
 * Get response size
 */
export function getResponseSize(response: Response): number {
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const trimmed = contentLength.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
      }
    }
  }

  // Estimate size when content-length is missing
  return 1000; // Default estimate
}

/**
 * Calculate retry delay with exponential backoff and jitter
 */
export function calculateRetryDelay(
  attempt: number,
  response: Response | undefined,
  config: {
    minDelay: number;
    maxDelay: number;
    factor: number;
    jitter: boolean;
    respectRetryAfter: boolean;
    retryAfterCap: number;
  }
): number {
  // Check for Retry-After header
  if (response && config.respectRetryAfter) {
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      const delay = parseRetryAfter(retryAfter);
      return Math.min(delay, config.retryAfterCap);
    }
  }
  
  // Calculate exponential backoff
  return calculateBackoffDelay(
    attempt,
    config.minDelay,
    config.maxDelay,
    config.factor,
    config.jitter
  );
}

/**
 * Wait for retry with abort signal support (listener is always removed)
 */
export async function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  if (delay <= 0) {
    if (signal?.aborted) throw abortReason(signal);
    return;
  }
  return sleep(delay, signal);
}

function armAbortTimer(
  controller: AbortController,
  ms: number,
  reason?: unknown
): ReturnType<typeof setTimeout> | undefined {
  if (controller.signal.aborted) return undefined;
  const id = setTimeout(
    () => controller.abort(reason ?? new TimeoutError(ms, controller.signal)),
    Math.max(0, ms)
  );
  if (typeof (id as any).unref === 'function') (id as any).unref();
  return id;
}

/**
 * Create attempt-specific abort signal.
 *
 * The returned signal carries a `cleanup()` function (also exposed as `signal.cleanup`) that clears
 * the timer and detaches the listener from `originalSignal`; call it when the attempt finishes.
 */
export function createAttemptSignal(
  originalSignal: AbortSignal | undefined,
  timeoutMs: number
): AbortSignal & { cleanup: () => void; clearTimer: () => void; rearm: (ms: number, reason?: unknown) => void } {
  const controller = new AbortController();
  if (timeoutMs <= 0) {
    // No timeout: a linked signal (the caller's signal is never mutated)
    const onParentAbort = () => controller.abort(originalSignal?.reason);
    if (originalSignal?.aborted) {
      controller.abort(originalSignal.reason);
    } else {
      originalSignal?.addEventListener('abort', onParentAbort, { once: true });
    }
    let rearmed: ReturnType<typeof setTimeout> | undefined;
    return Object.assign(controller.signal, {
      cleanup: () => {
        if (rearmed !== undefined) clearTimeout(rearmed);
        originalSignal?.removeEventListener('abort', onParentAbort);
      },
      clearTimer: () => {
        if (rearmed !== undefined) clearTimeout(rearmed);
      },
      rearm: (ms: number, reason?: unknown) => {
        if (rearmed !== undefined) clearTimeout(rearmed);
        rearmed = armAbortTimer(controller, ms, reason);
      }
    });
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    originalSignal?.removeEventListener('abort', onAbort);
    // A typed TimeoutError, so a timeout that fires while the body is read surfaces as one
    controller.abort(new TimeoutError(timeoutMs, controller.signal));
  }, timeoutMs);
  if (typeof (timeoutId as any).unref === 'function') {
    (timeoutId as any).unref();
  }

  function onAbort() {
    clearTimeout(timeoutId);
    controller.abort(originalSignal?.reason);
  }

  if (originalSignal?.aborted) {
    clearTimeout(timeoutId);
    controller.abort(originalSignal.reason);
  } else if (originalSignal) {
    originalSignal.addEventListener('abort', onAbort, { once: true });
  }

  const cleanup = () => {
    clearTimeout(timeoutId);
    originalSignal?.removeEventListener('abort', onAbort);
  };
  return Object.assign(controller.signal, {
    cleanup,
    clearTimer: () => clearTimeout(timeoutId),
    /** Replace the timer: abort after `ms` with `reason` (default: a TimeoutError of `ms`). */
    rearm: (ms: number, reason?: unknown) => {
      clearTimeout(timeoutId);
      timeoutId = armAbortTimer(controller, ms, reason);
    }
  });
}

/**
 * Wrap a body stream so that `cleanup` runs exactly once when the stream ends, errors or is
 * cancelled by the consumer.
 */
export function attachStreamCleanup(
  stream: ReadableStream<Uint8Array>,
  cleanup: () => void
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      cleanup();
    }
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            finish();
            controller.close();
            return;
          }
          controller.enqueue(value);
        } catch (error) {
          finish();
          controller.error(error);
        }
      },
      cancel(reason) {
        finish();
        return reader.cancel(reason);
      }
    },
    { highWaterMark: 0 }
  );
}

/**
 * Return a Response whose body runs `cleanup` once it has been read to the end, errored or been
 * cancelled (used to keep an abort signal linked to a download until the body is finished, then
 * detach its listeners). `url`, `redirected` and `type` of the original response are preserved.
 * Responses without a body (or already consumed) run `cleanup` immediately and are returned as-is.
 */
export function attachResponseCleanup(response: Response, cleanup: () => void): Response {
  if (!response.body || response.bodyUsed) {
    cleanup();
    return response;
  }
  let wrapped: Response;
  try {
    wrapped = new Response(attachStreamCleanup(response.body, cleanup), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    });
  } catch {
    cleanup();
    return response;
  }
  return copyResponseMeta(wrapped, response);
}

/**
 * Copy `url` / `redirected` / `type` from `source` onto a wrapper `Response` built around its body,
 * also onto the wrapper's clones (a plain `clone()` would report `url === ''`). Exported for the
 * bundled plugins; not part of the documented API.
 * @internal
 */
export function copyResponseMeta(wrapped: Response, source: Response): Response {
  for (const key of ['url', 'redirected', 'type'] as const) {
    try {
      Object.defineProperty(wrapped, key, { value: source[key], configurable: true });
    } catch {
      // ignore
    }
  }
  const clone = wrapped.clone.bind(wrapped);
  try {
    Object.defineProperty(wrapped, 'clone', {
      value: () => copyResponseMeta(clone(), source),
      configurable: true,
      writable: true
    });
  } catch {
    // ignore
  }
  return wrapped;
}

/**
 * Check if error is retryable
 */
export function isRetryableError(error: any): boolean {
  if (!error) return false;
  
  // Network errors are retryable
  if (error.name === 'NetworkError' || error.name === 'TypeError') {
    return true;
  }
  
  // Timeout errors are retryable
  if (error.name === 'TimeoutError' || error.reason === 'timeout' || error.code === 'TIMEOUT_ERROR') {
    return true;
  }
  
  // HTTP 5xx errors are retryable
  if (error.status >= 500 && error.status < 600) {
    return true;
  }
  
  // HTTP 429 (Too Many Requests) is retryable
  if (error.status === 429) {
    return true;
  }
  
  // HTTP 4xx errors (except 429) are not retryable
  if (error.status >= 400 && error.status < 500) {
    return false;
  }
  
  // Abort errors (except timeout) are not retryable
  if (error.name === 'AbortError' && error.reason !== 'timeout') {
    return false;
  }
  
  return false;
}

/**
 * Check if response is retryable
 */
export function isRetryableResponse(response: Response): boolean {
  if (!response) return false;
  
  // 5xx responses are retryable
  if (response.status >= 500 && response.status < 600) {
    return true;
  }
  
  // 429 (Too Many Requests) is retryable
  if (response.status === 429) {
    return true;
  }
  
  // 2xx responses are not retryable
  if (response.status >= 200 && response.status < 300) {
    return false;
  }
  
  // 4xx responses (except 429) are not retryable
  if (response.status >= 400 && response.status < 500) {
    return false;
  }
  
  return false;
}

/**
 * Create a key generator with configurable options
 */
export function createKeyGenerator(options: KeyGeneratorOptions = {}) {
  const {
    includeMethod = true,
    includeBody = false,
    includeHeaders = [],
    includeAllHeaders = false,
    hashAlgorithm = 'fnv',
    prefix = '',
    suffix = '',
    includeQuery = true,
    includeFragment = false,
  } = options;

  return (request: Request): string => {
    let key = prefix;

    // Add method
    if (includeMethod) {
      key += `${request.method}:`;
    }

    // Parse URL
    const url = new URL(request.url);
    
    // Add origin and pathname
    key += `${url.origin}${url.pathname}`;

    // Add query parameters
    if (includeQuery && url.search) {
      key += url.search;
    }

    // Add fragment
    if (includeFragment && url.hash) {
      key += url.hash;
    }

    // Add headers
    if (includeAllHeaders || includeHeaders.length > 0) {
      const headersToInclude = includeAllHeaders 
        ? Array.from(request.headers.keys())
        : includeHeaders;

      for (const headerName of headersToInclude) {
        const headerValue = request.headers.get(headerName);
        if (headerValue) {
          key += `:${headerName}:${headerValue}`;
        }
      }
    }

    // Add body (if enabled and present)
    if (includeBody && request.body) {
      key += `:body:${getBodyKey(request)}`;
    }

    key += suffix;

    // Hash the key if requested
    return hashKey(key, hashAlgorithm);
  };
}

function fnv1aHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

let uniqueBodyKeyCounter = 0;

/**
 * Compute a key fragment for the body of a request.
 *
 * Uses the original body registered by the client (string, URLSearchParams, binary). When the body
 * cannot be inspected synchronously (streams, FormData, Blob, or requests whose body was not
 * registered) a unique fragment is returned so that such requests are never shared/deduplicated.
 */
export function getBodyKey(request: Request): string {
  if (!request.body) return '';
  const body = requestBodyRegistry.get(request);
  if (typeof body === 'string') return fnv1aHash(body);
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return fnv1aHash(body.toString());
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const bytes =
      body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    let str = '';
    for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
    return `bin:${fnv1aHash(str)}`;
  }
  uniqueBodyKeyCounter = (uniqueBodyKeyCounter + 1) % Number.MAX_SAFE_INTEGER;
  return `unique:${Date.now().toString(36)}:${uniqueBodyKeyCounter}`;
}

/**
 * Hash a key using a cross-platform UTF-8-safe algorithm.
 *
 * NOTE: 'md5' and 'sha256' are legacy option names kept for backward compatibility. All of
 * 'fnv', 'md5' and 'sha256' produce the same fast, NON-cryptographic 64-bit FNV-1a based hash.
 * Do not rely on these keys for security.
 */
export function hashKey(
  key: string,
  algorithm: 'fnv' | 'md5' | 'sha256' | 'base64' | 'none' = 'fnv'
): string {
  switch (algorithm) {
    case 'fnv':
    case 'md5':
    case 'sha256':
      return fnv1aHash(key);

    case 'base64': {
      const bytes = new TextEncoder().encode(key);
      let bin = '';
      for (const b of bytes) {
        bin += String.fromCharCode(b);
      }
      return btoa(bin);
    }

    case 'none':
    default:
      return key;
  }
}

/**
 * Default key generator for most use cases
 */
export const defaultKeyGenerator = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  hashAlgorithm: 'fnv',
});

/**
 * Cleanup function for key cache
 */
export function cleanupKeyCache(): void {
  if (typeof globalThis !== 'undefined' && (globalThis as any).__keyCache) {
    (globalThis as any).__keyCache.clear();
  }
}

/**
 * Simple key generator (no hashing)
 */
export const simpleKeyGenerator = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  hashAlgorithm: 'none',
});

/**
 * Body-aware key generator (for POST/PUT requests)
 */
export const bodyAwareKeyGenerator = createKeyGenerator({
  includeMethod: true,
  includeQuery: true,
  includeBody: true,
  hashAlgorithm: 'fnv',
});

/**
 * Header-aware key generator (for auth-sensitive requests)
 */
export const headerAwareKeyGenerator = (authHeaders: string[] = ['authorization', 'x-api-key']) => 
  createKeyGenerator({
    includeMethod: true,
    includeQuery: true,
    includeHeaders: authHeaders,
    hashAlgorithm: 'fnv',
  });