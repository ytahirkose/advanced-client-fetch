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

export type { SecurityOptions, SecurityViolation, SafeClientOptions };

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
  }

  return unbracketed;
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
 * Check if an IP address is private or reserved
 */
export function isPrivateIP(ip: string): boolean {
  const clean = normalizeHostname(ip);

  const privateRanges = [
    /^10\./, // 10.0.0.0/8
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./, // 172.16.0.0/12
    /^192\.168\./, // 192.168.0.0/16
    /^127\./, // 127.0.0.0/8 (loopback)
    /^169\.254\./, // 169.254.0.0/16 (link-local / cloud metadata)
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // 100.64.0.0/10 (CGNAT)
    /^0\./, // 0.0.0.0/8
    /^2(2[4-9]|3[0-9])\./, // 224.0.0.0/4 (IPv4 multicast)
    /^2(4[0-9]|5[0-5])\./, // 240.0.0.0/4 (IPv4 reserved)
    /^::1$/, // IPv6 loopback
    /^::$/, // IPv6 unspecified
    /^fe[89ab][0-9a-f]:/i, // IPv6 link-local fe80::/10
    /^f[cd][0-9a-f]{2}:/i, // IPv6 unique local fc00::/7
    /^ff[0-9a-f]{2}:/i // IPv6 multicast ff00::/8
  ];

  return privateRanges.some((range) => range.test(clean));
}

/**
 * Check if a hostname resolves/refers to localhost
 */
export function isLocalhost(ip: string): boolean {
  const clean = normalizeHostname(ip);
  return (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    /^127\./.test(clean) ||
    clean === '::1' ||
    clean === '::' ||
    clean === '0.0.0.0'
  );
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

    if (!options.allowPrivateIPs && isPrivateIP(hostname)) {
      return false;
    }

    if (!options.allowLocalhost && isLocalhost(hostname)) {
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
const CROSS_ORIGIN_STRIP_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

/**
 * Create SSRF protection middleware with per-hop redirect validation
 */
export function createSSRFProtection(options: SecurityOptions = {}): Middleware {
  const validateRedirects = options.validateRedirects !== false;
  const rawMax = options.maxRedirects;
  const maxRedirects =
    rawMax !== undefined && Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : 5;

  return async (ctx: Context, next: () => Promise<void>) => {
    const initialReq = ctx.req;
    const initialUrl = initialReq.url;

    if (!validateUrlForSSRF(initialUrl, options)) {
      options.onSecurityViolation?.({
        type: 'ssrf',
        message: `SSRF protection: URL ${initialUrl} is not allowed`,
        url: initialUrl,
        timestamp: Date.now()
      });
      throw new Error(`SSRF protection: URL ${initialUrl} is not allowed`);
    }

    if (!validateRedirects) {
      await next();
      return;
    }

    let currentReq = initialReq;
    const replaySource = currentReq.body !== null ? currentReq.clone() : undefined;
    let cachedBodyBuffer: ArrayBuffer | undefined;

    if (currentReq.redirect !== 'manual') {
      currentReq = new Request(currentReq, { redirect: 'manual' });
      ctx.req = currentReq;
      ctx.request = currentReq;
    }

    let redirectCount = 0;

    while (true) {
      await next();

      const res = ctx.res ?? ctx.response;
      if (!res || !REDIRECT_STATUSES.has(res.status)) {
        return;
      }

      const location = res.headers.get('location');
      if (!location) {
        return;
      }

      if (redirectCount >= maxRedirects) {
        options.onSecurityViolation?.({
          type: 'redirect',
          message: `SSRF protection: exceeded maximum redirects (${maxRedirects})`,
          url: currentReq.url,
          timestamp: Date.now()
        });
        throw new Error(`Maximum redirects (${maxRedirects}) exceeded`);
      }

      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentReq.url).toString();
      } catch {
        options.onSecurityViolation?.({
          type: 'redirect',
          message: `Invalid redirect location: ${location}`,
          url: currentReq.url,
          timestamp: Date.now()
        });
        throw new Error(`Invalid redirect location: ${location}`);
      }

      if (!validateUrlForSSRF(nextUrl, options)) {
        options.onSecurityViolation?.({
          type: 'ssrf',
          message: `SSRF protection: redirect URL ${nextUrl} is not allowed`,
          url: nextUrl,
          timestamp: Date.now()
        });
        throw new Error(`SSRF protection: redirect URL ${nextUrl} is not allowed`);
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

      const nextHeaders = new Headers(currentReq.headers);
      if (new URL(currentReq.url).origin !== new URL(nextUrl).origin) {
        for (const headerName of CROSS_ORIGIN_STRIP_HEADERS) {
          nextHeaders.delete(headerName);
        }
      }
      if (!preserveBody) {
        nextHeaders.delete('content-length');
        nextHeaders.delete('content-type');
      }

      let nextBody: BodyInit | undefined;
      if (preserveBody && replaySource) {
        if (cachedBodyBuffer === undefined) {
          cachedBodyBuffer = await replaySource.arrayBuffer();
        }
        nextBody = cachedBodyBuffer;
      }

      const isCrossOrigin = new URL(currentReq.url).origin !== new URL(nextUrl).origin;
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

      currentReq = hopReq;
      ctx.req = hopReq;
      ctx.request = hopReq;
      ctx.res = undefined;
      ctx.response = undefined;
      ctx.error = undefined;
    }
  };
}

/**
 * Create an SSRF-safe HTTP client with redirect-hop validation enabled out of the box.
 * Ideal for AI agent `fetch_url` tools, webhook dispatchers, and server-side fetchers.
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
    ...security
  };

  return createClient({
    ...clientOptions,
    maxRedirects: securityOptions.maxRedirects,
    plugins: [createSSRFProtection(securityOptions), ...plugins]
  });
}

/**
 * Create redirect security middleware
 */
export function createRedirectSecurity(_options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    const originalHeaders = new Headers(ctx.req.headers);
    const cleanedHeaders = blockDangerousHeaders(originalHeaders);
    const updatedReq = new Request(ctx.req, { headers: cleanedHeaders });

    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();
  };
}

/**
 * Create security middleware
 */
export function createSecurityMiddleware(options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    if (!validateUrlForSSRF(ctx.req.url, options)) {
      options.onSecurityViolation?.({
        type: 'ssrf',
        message: `Security: URL ${ctx.req.url} is not allowed`,
        url: ctx.req.url,
        timestamp: Date.now()
      });
      throw new Error(`Security: URL ${ctx.req.url} is not allowed`);
    }

    const cleanedHeaders = cleanHopByHopHeaders(ctx.req.headers);
    const updatedReq = new Request(ctx.req, { headers: cleanedHeaders });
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
    // eslint-disable-next-line no-control-regex
    const sanitizedKey = key.replace(/[\x00-\x1F\x7F]/g, '');
    // eslint-disable-next-line no-control-regex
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
      throw new Error(`Request size exceeds maximum allowed size of ${maxSize} bytes`);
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
      throw new Error(`Response size exceeds maximum allowed size of ${maxSize} bytes`);
    }
  };
}

/**
 * Create comprehensive security middleware
 */
export function createComprehensiveSecurity(options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    if (!validateUrlForSSRF(ctx.req.url, options)) {
      throw new Error(`Security: URL ${ctx.req.url} is not allowed`);
    }

    if (options.maxRequestSize && !validateRequestSize(ctx.req, options.maxRequestSize)) {
      throw new Error('Request size exceeds maximum allowed size');
    }

    const sanitizedHeaders = sanitizeHeaders(ctx.req.headers);
    const cleanedHeaders = cleanHopByHopHeaders(sanitizedHeaders);

    const updatedReq = new Request(ctx.req, { headers: cleanedHeaders });
    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();

    if (
      ctx.res &&
      options.maxResponseSize &&
      !validateResponseSize(ctx.res, options.maxResponseSize)
    ) {
      throw new Error('Response size exceeds maximum allowed size');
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
  const comprehensiveSecurity = createComprehensiveSecurity(securityOptions);

  return async (ctx: Context, next: () => Promise<void>) => {
    if (enableRateLimiting) {
      const clientId = ctx.req.headers.get('x-forwarded-for') || 'unknown';
      const now = Date.now();

      for (const [entryKey, timestamps] of rateLimitStore.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= rateLimitWindow) {
          rateLimitStore.delete(entryKey);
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
        throw new Error(violation.message);
      }

      validRequests.push(now);
      rateLimitStore.set(key, validRequests);
    }

    await comprehensiveSecurity(ctx, next);
  };
}
