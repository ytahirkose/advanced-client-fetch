/**
 * Security utilities for Advanced Client Fetch
 * Provides SSRF protection, header sanitization, and request validation
 */

import type {
  Middleware,
  Context,
  Client,
  SecurityOptions,
  SecurityViolation,
  SafeClientOptions
} from './types';
import { createClient } from './client';
import { SecurityError, RateLimitError } from './errors';
import {
  cloneRequest,
  copyResponseMeta,
  getRegisteredRequestBody,
  getRequestSize,
  isReadableStream,
  normalizeHeaderNames,
  registerRequestBody,
  RETURN_REDIRECT_RESPONSE
} from './utils';

export type { SecurityOptions, SecurityViolation, SafeClientOptions };

function reportViolation(
  options: SecurityOptions,
  violation: Omit<SecurityViolation, 'timestamp'>
): SecurityError {
  options.onSecurityViolation?.({ ...violation, timestamp: Date.now() });
  return new SecurityError(violation.message, violation.type, violation.url);
}

function parseIPv6Groups(addr: string): number[] | null {
  const zoneIdx = addr.indexOf('%');
  const raw = zoneIdx >= 0 ? addr.slice(0, zoneIdx) : addr;
  if (!raw.includes(':')) return null;

  const doubleColonParts = raw.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string, isTail: boolean): number[] | null => {
    if (!side) return [];
    const parts = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) return null;
      if (i === parts.length - 1 && isTail && part.includes('.')) {
        const octets = part.split('.');
        if (octets.length !== 4) return null;
        const nums = octets.map((o) => (/^\d{1,3}$/.test(o) ? Number(o) : NaN));
        if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
        groups.push((nums[0] << 8) | nums[1], (nums[2] << 8) | nums[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
        groups.push(parseInt(part, 16));
      }
    }
    return groups;
  };

  if (doubleColonParts.length === 2) {
    const head = parseSide(doubleColonParts[0], false);
    const tail = parseSide(doubleColonParts[1], true);
    if (!head || !tail) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    return [...head, ...new Array<number>(missing).fill(0), ...tail];
  }

  const all = parseSide(raw, true);
  if (!all || all.length !== 8) return null;
  return all;
}

function groupsToIPv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function canonicalizeIPv4(host: string): string {
  // Let the WHATWG URL parser canonicalise exotic IPv4 forms (2130706433, 0x7f.1, 127.1, ...)
  if (!/^[0-9a-fx.]+$/i.test(host) || !/^[0-9]/.test(host)) return host;
  try {
    return new URL(`http://${host}/`).hostname;
  } catch {
    return host;
  }
}

function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  const withoutBrackets =
    lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  const unbracketed = withoutBrackets.replace(/\.+$/, '');

  const groups = parseIPv6Groups(unbracketed);
  if (groups) {
    const prefixZero =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0;

    // Normalize IPv4-mapped IPv6 (::ffff:..., 0:0:0:0:0:ffff:...)
    if (prefixZero && groups[5] === 0xffff) {
      return groupsToIPv4(groups[6], groups[7]);
    }

    // Normalize IPv6 unspecified, loopback, and IPv4-compatible IPv6 (::127.0.0.1, ::10.0.0.1)
    if (prefixZero && groups[5] === 0) {
      if (groups[6] === 0 && groups[7] === 0) {
        return '::';
      }
      if (groups[6] === 0 && groups[7] === 1) {
        return '::1';
      }
      return groupsToIPv4(groups[6], groups[7]);
    }

    // Normalize RFC 2765 SIIT IPv4-translated IPv6 (::ffff:0:0:0/96 -> 0:0:0:0:ffff:0:w.x.y.z)
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0xffff &&
      groups[5] === 0
    ) {
      return groupsToIPv4(groups[6], groups[7]);
    }

    // NAT64 well-known prefix 64:ff9b::/96 embeds an IPv4 address in the last 32 bits
    if (
      groups[0] === 0x64 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0
    ) {
      return groupsToIPv4(groups[6], groups[7]);
    }

    // 6to4 2002::/16 embeds an IPv4 address in bits 16-48
    if (groups[0] === 0x2002) {
      return groupsToIPv4(groups[1], groups[2]);
    }

    return groups.map((g) => g.toString(16)).join(':');
  }

  return canonicalizeIPv4(unbracketed);
}

function parseIPv4(host: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  if (octets.some((o) => o > 255)) return null;
  return ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3];
}

// [network, prefixLength]
const PRIVATE_IPV4_CIDRS: Array<[string, number]> = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local / cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // deprecated 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved (includes 255.255.255.255 broadcast)
  ['255.255.255.255', 32] // limited broadcast (explicit)
];

const PRIVATE_IPV4_RANGES = PRIVATE_IPV4_CIDRS.map(([net, bits]) => {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { network: (parseIPv4(net)! & mask) >>> 0, mask };
});

function isPrivateIPv4(host: string): boolean {
  const value = parseIPv4(host);
  if (value === null) return false;
  return PRIVATE_IPV4_RANGES.some(({ network, mask }) => ((value & mask) >>> 0) === network);
}

function isPrivateIPv6(host: string): boolean {
  if (host === '::' || host === '::1') return true;
  const groups = parseIPv6Groups(host);
  if (!groups) return false;
  const g0 = groups[0];
  return (
    (g0 & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (g0 & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (g0 & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (g0 & 0xff00) === 0xff00 || // ff00::/8 multicast
    (g0 === 0x2001 && groups[1] === 0) || // 2001::/32 Teredo
    (g0 === 0x2001 && groups[1] === 0x0db8) || // 2001:db8::/32 documentation
    (g0 === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) || // 64:ff9b:1::/48 local NAT64
    (g0 === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) || // 100::/64 discard
    (g0 === 0x2001 && groups[1] === 0x0002 && groups[2] === 0) || // 2001:2::/48 benchmarking
    (g0 === 0x2001 && (groups[1] & 0xfff0) === 0x0010) || // 2001:10::/28 ORCHID
    (g0 === 0x2001 && (groups[1] & 0xfff0) === 0x0020) || // 2001:20::/28 ORCHIDv2
    (g0 === 0x3fff && (groups[1] & 0xf000) === 0) || // 3fff::/20 documentation (RFC 9637)
    g0 === 0x5f00 // 5f00::/16 SRv6 SIDs
  );
}

function matchesHostPattern(hostname: string, pattern: string): boolean {
  const normalizedHost = normalizeHostname(hostname);
  const normalizedPattern = normalizeHostname(pattern);
  return (
    normalizedHost === normalizedPattern ||
    normalizedHost.endsWith(`.${normalizedPattern}`)
  );
}

/**
 * Check if an IP address is private or reserved.
 *
 * Covers RFC 1918, loopback, link-local, CGNAT, documentation/benchmark nets, multicast,
 * reserved/broadcast, IPv6 ULA/link-local/site-local/multicast/Teredo/documentation, and decodes
 * IPv4 embedded in IPv4-mapped, IPv4-compatible, NAT64 (64:ff9b::/96) and 6to4 (2002::/16)
 * addresses. Hostnames (non-IP literals) always return false: DNS is NOT resolved here.
 */
export function isPrivateIP(ip: string): boolean {
  const clean = normalizeHostname(ip);
  return isPrivateIPv4(clean) || isPrivateIPv6(clean);
}

/** 127.0.0.0/8 for IPv4 literals only (a hostname such as `127.0.0.1.nip.io` is not one). */
function isLoopbackIPv4(host: string): boolean {
  const value = parseIPv4(host);
  return value !== null && value >>> 24 === 127;
}

/**
 * Check if a hostname resolves/refers to localhost
 */
export function isLocalhost(ip: string): boolean {
  const clean = normalizeHostname(ip);
  return (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    isLoopbackIPv4(clean) ||
    clean === '::1' ||
    clean === '::' ||
    clean === '0.0.0.0'
  );
}

/**
 * Address policy shared by URL validation, `resolveHost` checks and `createSafeLookup`:
 * loopback / unspecified addresses (`127.0.0.0/8`, `::1`, `0.0.0.0`, `::`, `localhost`) are governed
 * by `allowLocalhost` only; every other private/reserved range by `allowPrivateIPs`.
 */
export function isDisallowedAddress(
  host: string,
  options: { allowPrivateIPs?: boolean; allowLocalhost?: boolean } = {}
): boolean {
  if (isLocalhost(host)) return !options.allowLocalhost;
  return !options.allowPrivateIPs && isPrivateIP(host);
}

/**
 * Validate URL for SSRF protection
 */
export function validateUrlForSSRF(url: string, options: SecurityOptions = {}): boolean {
  try {
    const parsedUrl = new URL(url);
    const hostname = normalizeHostname(parsedUrl.hostname);
    const allowedProtocols = options.allowedProtocols ?? ['http:', 'https:'];

    if (!allowedProtocols.includes(parsedUrl.protocol)) {
      return false;
    }

    if (options.blockedHosts?.some((blocked) => matchesHostPattern(hostname, blocked))) {
      return false;
    }

    if (
      options.allowedHosts &&
      options.allowedHosts.length > 0 &&
      !options.allowedHosts.some((allowed) => matchesHostPattern(hostname, allowed))
    ) {
      return false;
    }

    if (isDisallowedAddress(hostname, options)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Convenience alias for validateUrlForSSRF
 */
export const isSafeUrl = validateUrlForSSRF;

/**
 * Clean hop-by-hop headers
 */
export function cleanHopByHopHeaders(headers: Headers): Headers {
  const hopByHopHeaders = [
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailers',
    'transfer-encoding',
    'upgrade'
  ];

  const cleaned = new Headers();

  for (const [key, value] of headers.entries()) {
    if (!hopByHopHeaders.includes(key.toLowerCase())) {
      cleaned.set(key, value);
    }
  }

  return cleaned;
}

/**
 * Block dangerous headers
 */
export function blockDangerousHeaders(headers: Headers): Headers {
  const dangerousHeaders = [
    'host',
    'origin',
    'referer',
    'user-agent',
    'x-forwarded-for',
    'x-forwarded-proto',
    'x-forwarded-host',
    'x-real-ip',
    'x-requested-with',
    'x-csrf-token',
    'x-xsrf-token'
  ];

  const cleaned = new Headers();

  for (const [key, value] of headers.entries()) {
    if (!dangerousHeaders.includes(key.toLowerCase())) {
      cleaned.set(key, value);
    }
  }

  return cleaned;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/**
 * Headers removed when a redirect leaves the original origin (credentials and API keys). Always
 * stripped; `SecurityOptions.sensitiveHeaders` adds more names, it cannot remove these.
 */
export const DEFAULT_SENSITIVE_HEADERS: readonly string[] = Object.freeze([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
  'x-goog-api-key',
  'x-csrf-token',
  'x-xsrf-token',
  'private-token',
  'x-amz-security-token'
]);

function isIPLiteral(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  return parseIPv4(normalized) !== null || parseIPv6Groups(normalized) !== null || normalized === '::';
}

/**
 * `true` when `value` is an IPv4 or IPv6 address literal (brackets, zone IDs and IPv4-mapped forms
 * accepted). Hostnames return `false`.
 */
export function isIPAddress(value: string): boolean {
  return typeof value === 'string' && isIPLiteral(value);
}

/**
 * Resolve a hostname with the user-supplied hook and verify every address.
 */
async function assertResolvedAddressesSafe(url: string, options: SecurityOptions): Promise<void> {
  if (!options.resolveHost) return;
  const hostname = normalizeHostname(new URL(url).hostname);
  if (isIPLiteral(hostname)) return;

  let addresses: string[];
  try {
    addresses = await options.resolveHost(hostname);
  } catch (error) {
    throw reportViolation(options, {
      type: 'ssrf',
      message: `SSRF protection: DNS resolution failed for ${hostname}: ${(error as Error)?.message ?? error}`,
      url
    });
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw reportViolation(options, {
      type: 'ssrf',
      message: `SSRF protection: ${hostname} did not resolve to any address`,
      url
    });
  }

  for (const address of addresses) {
    if (
      typeof address !== 'string' ||
      !isIPLiteral(address) ||
      isDisallowedAddress(address, options)
    ) {
      throw reportViolation(options, {
        type: 'ssrf',
        message: `SSRF protection: ${hostname} resolves to disallowed address ${address}`,
        url
      });
    }
  }
}

async function assertUrlAllowed(url: string, options: SecurityOptions, isRedirect: boolean): Promise<void> {
  if (!validateUrlForSSRF(url, options)) {
    throw reportViolation(options, {
      type: 'ssrf',
      message: isRedirect
        ? `SSRF protection: redirect URL ${url} is not allowed`
        : `SSRF protection: URL ${url} is not allowed`,
      url
    });
  }
  await assertResolvedAddressesSafe(url, options);
}

/**
 * Create SSRF protection middleware with per-hop redirect validation.
 *
 * Every URL (initial and each redirect hop) is checked against protocol/host allow- and
 * block-lists and private/reserved IP literals. Hostnames are only resolved when
 * `options.resolveHost` is provided; without it, a public hostname pointing at a private address
 * (including DNS rebinding) is NOT detected.
 *
 * Browsers return an opaque response for `redirect: 'manual'`, so redirect targets cannot be
 * inspected there: such responses are rejected with a `SecurityError`. Set
 * `validateRedirects: false` in browsers if you need redirects to be followed by the browser.
 */
export function createSSRFProtection(options: SecurityOptions = {}): Middleware {
  const validateRedirects = options.validateRedirects !== false;
  const rawMax = options.maxRedirects;
  const maxRedirects =
    rawMax !== undefined && Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : 5;

  // The configured names EXTEND the defaults (a custom list must never re-enable forwarding
  // Authorization / Cookie to another origin); validated once, at creation
  const sensitiveHeaders = [
    ...new Set([...DEFAULT_SENSITIVE_HEADERS, ...normalizeHeaderNames(options.sensitiveHeaders, 'sensitiveHeaders')])
  ];

  return async (ctx: Context, next: () => Promise<void>) => {
    const initialReq = ctx.req;
    const initialUrl = initialReq.url;

    await assertUrlAllowed(initialUrl, options, false);

    // The caller passed `maxRedirects: 0` to the client or the request and wants the 3xx itself. With `maxRedirects: 0` in these options a redirect stays a violation.
    if (!validateRedirects || (ctx.meta?.[RETURN_REDIRECT_RESPONSE as any] === true && maxRedirects > 0)) {
      await next();
      return;
    }

    let currentReq = initialReq;
    // Body to replay on 307/308. A body registered by the client (string, binary, Blob, FormData,
    // URLSearchParams) is reused as-is; a streamed body is never tee'd (that would buffer the
    // whole upload in memory) and cannot be replayed. Unregistered bodies fall back to a tee.
    const registeredBody = currentReq.body !== null ? getRegisteredRequestBody(currentReq) : undefined;
    const streamedBody = registeredBody !== undefined && isReadableStream(registeredBody);
    const replaySource =
      currentReq.body !== null && registeredBody === undefined ? currentReq.clone() : undefined;
    let cachedBodyBuffer: ArrayBuffer | undefined;

    if (currentReq.redirect !== 'manual') {
      currentReq = cloneRequest(currentReq, { redirect: 'manual' });
      ctx.req = currentReq;
      ctx.request = currentReq;
    }

    let redirectCount = 0;
    const releaseReplaySource = () => {
      if (replaySource && !replaySource.bodyUsed) {
        // Non-blocking: replaySource is a tee branch of currentReq.body, so awaiting cancel()
        // would deadlock if a transport/mock never consumed currentReq.body.
        replaySource.body?.cancel().catch(() => {});
      }
    };

    try {
      while (true) {
        await next();

        const res = ctx.res ?? ctx.response;
        if (res && res.type === 'opaqueredirect') {
          await res.body?.cancel().catch(() => {});
          throw reportViolation(options, {
            type: 'redirect',
            message:
              'SSRF protection: received an opaque redirect. Browsers do not expose redirect targets ' +
              'for redirect: "manual", so the redirect cannot be validated. Use validateRedirects: false ' +
              'in browsers or perform the request server-side.',
            url: currentReq.url
          });
        }
        if (!res || !REDIRECT_STATUSES.has(res.status)) {
          return;
        }

        const location = res.headers.get('location');
        if (!location) {
          return;
        }

        if (redirectCount >= maxRedirects) {
          await res.body?.cancel().catch(() => {});
          throw reportViolation(options, {
            type: 'redirect',
            message: `SSRF protection: Maximum redirects (${maxRedirects}) exceeded`,
            url: currentReq.url
          });
        }

        let nextUrl: string;
        try {
          const parsedNext = new URL(location, currentReq.url);
          if (parsedNext.username || parsedNext.password) {
            throw new TypeError('credentials in redirect location');
          }
          nextUrl = parsedNext.toString();
        } catch {
          await res.body?.cancel().catch(() => {});
          throw reportViolation(options, {
            type: 'redirect',
            message: `Invalid redirect location: ${location}`,
            url: currentReq.url
          });
        }

        if (
          options.blockHttpsDowngrade &&
          currentReq.url.startsWith('https:') &&
          nextUrl.startsWith('http:')
        ) {
          await res.body?.cancel().catch(() => {});
          throw reportViolation(options, {
            type: 'redirect',
            message: `Redirect from HTTPS to HTTP blocked: ${nextUrl}`,
            url: currentReq.url
          });
        }

        try {
          await assertUrlAllowed(nextUrl, options, true);
        } catch (err) {
          await res.body?.cancel().catch(() => {});
          throw err;
        }

        // Release the redirect response body before following
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }

        redirectCount++;

        const currentMethod = currentReq.method.toUpperCase();
        const shouldSwitchToGet =
          res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST');
        const nextMethod =
          res.status === 303 && currentMethod === 'HEAD'
            ? 'HEAD'
            : shouldSwitchToGet
              ? 'GET'
              : currentMethod;
        const preserveBody = !shouldSwitchToGet && nextMethod !== 'GET' && nextMethod !== 'HEAD';

        const isCrossOrigin = new URL(currentReq.url).origin !== new URL(nextUrl).origin;
        const nextHeaders = new Headers(currentReq.headers);
        if (isCrossOrigin) {
          for (const headerName of sensitiveHeaders) {
            nextHeaders.delete(headerName);
          }
        }
        if (!preserveBody) {
          nextHeaders.delete('content-length');
          nextHeaders.delete('content-type');
          releaseReplaySource();
        }

        let nextBody: BodyInit | undefined;
        if (preserveBody && streamedBody) {
          throw reportViolation(options, {
            type: 'redirect',
            message: `SSRF protection: cannot follow a ${res.status} redirect with a streamed request body (it cannot be replayed)`,
            url: currentReq.url
          });
        }
        if (preserveBody && registeredBody !== undefined) {
          nextBody = registeredBody as BodyInit;
          if (typeof FormData !== 'undefined' && registeredBody instanceof FormData) {
            // Re-encoding FormData picks a new multipart boundary: let Request regenerate the
            // Content-Type (with that boundary) instead of sending the stale one.
            nextHeaders.delete('content-type');
            nextHeaders.delete('content-length');
          }
        } else if (preserveBody && replaySource) {
          if (cachedBodyBuffer === undefined) {
            cachedBodyBuffer = await replaySource.arrayBuffer();
          }
          nextBody = cachedBodyBuffer.slice(0);
        }

        const nextCredentials: RequestCredentials | undefined =
          currentReq.credentials === 'include' && isCrossOrigin
            ? 'omit'
            : currentReq.credentials;

        const hopReq = new Request(nextUrl, {
          method: nextMethod,
          headers: nextHeaders,
          ...(nextBody !== undefined ? { body: nextBody } : {}),
          redirect: 'manual',
          signal: ctx.signal ?? currentReq.signal,
          ...(nextCredentials ? { credentials: nextCredentials } : {})
        });
        if (nextBody !== undefined) {
          registerRequestBody(hopReq, nextBody);
        }

        currentReq = hopReq;
        ctx.req = hopReq;
        ctx.request = hopReq;
        ctx.res = undefined;
        ctx.response = undefined;
        ctx.error = undefined;
      }
    } finally {
      releaseReplaySource();
    }
  };
}

/**
 * Wrap a response so that reading more than `maxBytes` errors the body stream with a SecurityError.
 */
function limitResponseBody(
  res: Response,
  maxBytes: number,
  options: SecurityOptions,
  url: string
): Response {
  // HEAD / 204 / 304: Content-Length describes a body that is not sent
  if (res.body === null) return res;
  const contentLength = res.headers.get('content-length');
  if (contentLength) {
    const parsed = parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      res.body?.cancel().catch(() => {});
      throw reportViolation(options, {
        type: 'size',
        message: `Response size ${contentLength} exceeds maximum allowed size of ${maxBytes} bytes`,
        url
      });
    }
  }

  if (!res.body) return res; // fetch implementations without body streams
  let total = 0;
  const limiter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        controller.error(
          reportViolation(options, {
            type: 'size',
            message: `Response size exceeds maximum allowed size of ${maxBytes} bytes`,
            url
          })
        );
        return;
      }
      controller.enqueue(chunk);
    }
  });

  return copyResponseMeta(
    new Response(res.body.pipeThrough(limiter), {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers
    }),
    res
  );
}

/**
 * Request/response guards used by `createSafeClient`: blocked headers, request/response size
 * limits, per-host sliding-window rate limiting and custom validators.
 */
export function createSecurityGuards(options: SecurityOptions = {}): Middleware {
  const blocked = (options.blockedHeaders ?? []).map((h) => h.toLowerCase());
  const sizeLimits = [options.maxRequestSize, options.maxBodySize].filter(
    (v): v is number => typeof v === 'number' && v >= 0
  );
  const maxRequestSize = sizeLimits.length > 0 ? Math.min(...sizeLimits) : undefined;
  const maxResponseSize = options.maxResponseSize;
  const rateLimitWindow = options.rateLimitWindow ?? 60000;
  let lastRateLimitPrune = 0;
  const rateLimitMax = options.rateLimitMax ?? 100;
  const rateLimitStore = new Map<string, number[]>();

  return async (ctx: Context, next: () => Promise<void>) => {
    const url = ctx.req.url;

    if (blocked.length > 0) {
      const headers = new Headers(ctx.req.headers);
      const removed: string[] = [];
      for (const name of blocked) {
        if (headers.has(name)) {
          headers.delete(name);
          removed.push(name);
        }
      }
      if (removed.length > 0) {
        options.onSecurityViolation?.({
          type: 'header',
          message: `Blocked headers removed: ${removed.join(', ')}`,
          url,
          timestamp: Date.now()
        });
        const updated = cloneRequest(ctx.req, { headers });
        ctx.req = updated;
        ctx.request = updated;
      }
    }

    if (maxRequestSize !== undefined) {
      const size = getRequestSize(ctx.req);
      if (size > maxRequestSize) {
        throw reportViolation(options, {
          type: 'size',
          message: `Request size ${size} exceeds maximum allowed size of ${maxRequestSize} bytes`,
          url
        });
      }
    }

    if (options.enableRateLimiting) {
      let key = 'unknown';
      try {
        key = new URL(url).host;
      } catch {
        // keep default key
      }
      const now = Date.now();
      const timestamps = (rateLimitStore.get(key) ?? []).filter((t) => now - t < rateLimitWindow);
      if (timestamps.length >= rateLimitMax) {
        rateLimitStore.set(key, timestamps);
        const retryAfter = Math.max(0, rateLimitWindow - (now - timestamps[0]));
        const message = `Rate limit exceeded: ${rateLimitMax} requests per ${rateLimitWindow}ms for ${key}`;
        options.onSecurityViolation?.({ type: 'rate_limit', message, url, timestamp: now });
        throw new RateLimitError(message, ctx.req, undefined, retryAfter, rateLimitMax, 0);
      }
      timestamps.push(now);
      // Re-insert so Map order is least-recently-used first
      rateLimitStore.delete(key);
      rateLimitStore.set(key, timestamps);
      // Amortised pruning: a full scan at most once per window, plus an LRU cap, so many distinct
      // hosts never make every request O(n).
      if (rateLimitStore.size > 1000 && now - lastRateLimitPrune >= rateLimitWindow) {
        lastRateLimitPrune = now;
        for (const [k, ts] of rateLimitStore) {
          if (ts.length === 0 || now - ts[ts.length - 1] >= rateLimitWindow) rateLimitStore.delete(k);
        }
      }
      while (rateLimitStore.size > 10000) {
        const oldest = rateLimitStore.keys().next().value;
        if (oldest === undefined) break;
        rateLimitStore.delete(oldest);
      }
    }

    for (const validator of options.customValidators ?? []) {
      if (!(await validator(ctx))) {
        throw reportViolation(options, {
          type: 'validator',
          message: `Security: request to ${url} rejected by custom validator`,
          url
        });
      }
    }

    await next();

    const res = ctx.res ?? ctx.response;
    if (res && maxResponseSize !== undefined && maxResponseSize >= 0) {
      const limited = limitResponseBody(res, maxResponseSize, options, ctx.req.url);
      ctx.res = limited;
      ctx.response = limited;
    }
  };
}

/**
 * Create an SSRF-safe HTTP client with redirect-hop validation enabled out of the box.
 * Ideal for AI agent `fetch_url` tools, webhook dispatchers, and server-side fetchers.
 *
 * Without `resolveHost`, only IP-literal hostnames are checked against private ranges; there is no
 * DNS-rebinding protection. Supply `resolveHost` (e.g. using `dns.promises.lookup`) to check every
 * resolved address.
 */
export function createSafeClient(options: SafeClientOptions = {}): Client {
  const {
    allowedHosts,
    blockedHosts,
    allowedProtocols,
    blockedHeaders,
    validateRedirects,
    maxRedirects,
    maxRequestSize,
    maxResponseSize,
    maxBodySize,
    allowPrivateIPs,
    allowLocalhost,
    enableRateLimiting,
    rateLimitWindow,
    rateLimitMax,
    onSecurityViolation,
    customValidators,
    resolveHost,
    sensitiveHeaders,
    blockHttpsDowngrade,
    security,
    plugins = [],
    ...clientOptions
  } = options;

  const securityOptions: SecurityOptions = {
    validateRedirects: true,
    maxRedirects: 5,
    ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    ...(blockedHosts !== undefined ? { blockedHosts } : {}),
    ...(allowedProtocols !== undefined ? { allowedProtocols } : {}),
    ...(blockedHeaders !== undefined ? { blockedHeaders } : {}),
    ...(validateRedirects !== undefined ? { validateRedirects } : {}),
    ...(maxRedirects !== undefined ? { maxRedirects } : {}),
    ...(maxRequestSize !== undefined ? { maxRequestSize } : {}),
    ...(maxResponseSize !== undefined ? { maxResponseSize } : {}),
    ...(maxBodySize !== undefined ? { maxBodySize } : {}),
    ...(allowPrivateIPs !== undefined ? { allowPrivateIPs } : {}),
    ...(allowLocalhost !== undefined ? { allowLocalhost } : {}),
    ...(enableRateLimiting !== undefined ? { enableRateLimiting } : {}),
    ...(rateLimitWindow !== undefined ? { rateLimitWindow } : {}),
    ...(rateLimitMax !== undefined ? { rateLimitMax } : {}),
    ...(onSecurityViolation !== undefined ? { onSecurityViolation } : {}),
    ...(customValidators !== undefined ? { customValidators } : {}),
    ...(resolveHost !== undefined ? { resolveHost } : {}),
    ...(sensitiveHeaders !== undefined ? { sensitiveHeaders } : {}),
    ...(blockHttpsDowngrade !== undefined ? { blockHttpsDowngrade } : {}),
    ...security
  };

  return createClient({
    ...clientOptions,
    // also visible to plugins (cache / dedupe treat them as credentials)
    ...(securityOptions.sensitiveHeaders !== undefined ? { sensitiveHeaders: securityOptions.sensitiveHeaders } : {}),
    maxRedirects: securityOptions.maxRedirects,
    plugins: [
      createSecurityGuards(securityOptions),
      createSSRFProtection(securityOptions),
      ...plugins
    ]
  });
}

/**
 * Strip spoofable / sensitive headers (Host, Origin, Referer, User-Agent, X-Forwarded-*,
 * X-Real-IP, X-Requested-With, X-CSRF-Token, X-XSRF-Token) from the outgoing request.
 *
 * NOTE: despite its historical name this middleware does NOT validate redirects. Use
 * `createSSRFProtection` (or `createSafeClient`) for per-hop redirect validation.
 */
export function createRedirectSecurity(_options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    const originalHeaders = new Headers(ctx.req.headers);
    const cleanedHeaders = blockDangerousHeaders(originalHeaders);
    const updatedReq = cloneRequest(ctx.req, { headers: cleanedHeaders });

    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();
  };
}

/**
 * Create security middleware: validates the request URL (SSRF rules, optional DNS check) and
 * strips hop-by-hop headers.
 *
 * NOTE: only the initial URL is validated; redirects are followed by fetch without validation.
 * Use `createSSRFProtection` / `createSafeClient` for per-hop redirect validation.
 */
export function createSecurityMiddleware(options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    if (!validateUrlForSSRF(ctx.req.url, options)) {
      throw reportViolation(options, {
        type: 'ssrf',
        message: `Security: URL ${ctx.req.url} is not allowed`,
        url: ctx.req.url
      });
    }
    await assertResolvedAddressesSafe(ctx.req.url, options);

    const cleanedHeaders = cleanHopByHopHeaders(ctx.req.headers);
    const updatedReq = cloneRequest(ctx.req, { headers: cleanedHeaders });
    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();
  };
}

/**
 * Sanitize headers
 */
export function sanitizeHeaders(headers: Headers): Headers {
  const sanitized = new Headers();

  for (const [key, value] of headers.entries()) {
     
    const sanitizedKey = key.replace(/[\x00-\x1F\x7F]/g, '');
     
    const sanitizedValue = value.replace(/[\x00-\x1F\x7F]/g, '');

    if (sanitizedKey && sanitizedValue) {
      sanitized.set(sanitizedKey, sanitizedValue);
    }
  }

  return sanitized;
}

/**
 * Validate request size
 */
export function validateRequestSize(
  request: Request,
  maxSize: number = 10 * 1024 * 1024
): boolean {
  const contentLength = request.headers.get('content-length');

  if (contentLength) {
    const size = parseInt(contentLength, 10);
    return size <= maxSize;
  }

  return true;
}

/**
 * Create request size validation middleware
 */
export function createRequestSizeValidation(maxSize: number = 10 * 1024 * 1024): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    if (!validateRequestSize(ctx.req, maxSize)) {
      throw new SecurityError(
        `Request size exceeds maximum allowed size of ${maxSize} bytes`,
        'size',
        ctx.req.url
      );
    }

    await next();
  };
}

/**
 * Validate response size
 */
export function validateResponseSize(
  response: Response,
  maxSize: number = 50 * 1024 * 1024
): boolean {
  const contentLength = response.headers.get('content-length');

  if (contentLength) {
    const size = parseInt(contentLength, 10);
    return size <= maxSize;
  }

  return true;
}

/**
 * Create response size validation middleware
 */
export function createResponseSizeValidation(maxSize: number = 50 * 1024 * 1024): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    await next();

    if (ctx.res && !validateResponseSize(ctx.res, maxSize)) {
      ctx.res.body?.cancel().catch(() => {});
      throw new SecurityError(
        `Response size exceeds maximum allowed size of ${maxSize} bytes`,
        'size',
        ctx.req.url
      );
    }
  };
}

/**
 * Create comprehensive security middleware
 */
export function createComprehensiveSecurity(options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    if (!validateUrlForSSRF(ctx.req.url, options)) {
      throw reportViolation(options, {
        type: 'ssrf',
        message: `Security: URL ${ctx.req.url} is not allowed`,
        url: ctx.req.url
      });
    }
    await assertResolvedAddressesSafe(ctx.req.url, options);

    if (
      options.maxRequestSize !== undefined &&
      options.maxRequestSize >= 0 &&
      getRequestSize(ctx.req) > options.maxRequestSize
    ) {
      throw reportViolation(options, {
        type: 'size',
        message: 'Request size exceeds maximum allowed size',
        url: ctx.req.url
      });
    }

    const sanitizedHeaders = sanitizeHeaders(ctx.req.headers);
    const cleanedHeaders = cleanHopByHopHeaders(sanitizedHeaders);

    const updatedReq = cloneRequest(ctx.req, { headers: cleanedHeaders });
    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();

    if (
      ctx.res &&
      options.maxResponseSize !== undefined &&
      options.maxResponseSize >= 0 &&
      !validateResponseSize(ctx.res, options.maxResponseSize)
    ) {
      ctx.res.body?.cancel().catch(() => {});
      throw reportViolation(options, {
        type: 'size',
        message: 'Response size exceeds maximum allowed size',
        url: ctx.req.url
      });
    }
  };
}

/**
 * Enhanced security validation with rate limiting
 */
export function createEnhancedSecurity(options: SecurityOptions = {}): Middleware {
  const {
    enableRateLimiting = true,
    rateLimitWindow = 60000,
    rateLimitMax = 100,
    onSecurityViolation,
    ...securityOptions
  } = options;

  const rateLimitStore = new Map<string, number[]>();
  const comprehensiveSecurity = createComprehensiveSecurity({ ...securityOptions, onSecurityViolation });

  return async (ctx: Context, next: () => Promise<void>) => {
    if (enableRateLimiting) {
      const clientId = ctx.req.headers.get('x-forwarded-for') || 'unknown';
      const now = Date.now();

      if (rateLimitStore.size > 1000) {
        for (const [entryKey, timestamps] of rateLimitStore.entries()) {
          if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= rateLimitWindow) {
            rateLimitStore.delete(entryKey);
          }
        }
      }

      const key = `rate_limit:${clientId}`;
      const requests = rateLimitStore.get(key) || [];
      const validRequests = requests.filter((time) => now - time < rateLimitWindow);

      if (validRequests.length === 0) {
        rateLimitStore.delete(key);
      }

      if (validRequests.length >= rateLimitMax) {
        if (validRequests.length > 0) {
          rateLimitStore.set(key, validRequests);
        }
        const violation: SecurityViolation = {
          type: 'rate_limit',
          message: `Rate limit exceeded: ${validRequests.length}/${rateLimitMax} requests in ${rateLimitWindow}ms`,
          url: ctx.req.url,
          timestamp: now
        };

        onSecurityViolation?.(violation);
        const retryAfter = Math.max(0, rateLimitWindow - (now - validRequests[0]));
        throw new RateLimitError(
          violation.message,
          ctx.req,
          undefined,
          retryAfter,
          rateLimitMax,
          0
        );
      }

      validRequests.push(now);
      rateLimitStore.set(key, validRequests);
    }

    await comprehensiveSecurity(ctx, next);
  };
}
