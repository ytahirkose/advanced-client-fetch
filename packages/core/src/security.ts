/**
 * Security utilities for Advanced Client Fetch
 * Provides SSRF protection, header sanitization, and request validation
 */

import type { Middleware, Context } from './types';

/**
 * Security options interface
 */
export interface SecurityOptions {
  allowedHosts?: string[];
  blockedHosts?: string[];
  allowedProtocols?: string[];
  blockedHeaders?: string[];
  maxRedirects?: number;
  maxRequestSize?: number;
  maxResponseSize?: number;
  maxBodySize?: number;
  allowPrivateIPs?: boolean;
  allowLocalhost?: boolean;
  enableRateLimiting?: boolean;
  rateLimitWindow?: number;
  rateLimitMax?: number;
  onSecurityViolation?: (violation: SecurityViolation) => void;
  customValidators?: Array<(ctx: Context) => Promise<boolean>>;
}

/**
 * Security violation interface
 */
export interface SecurityViolation {
  type: 'ssrf' | 'redirect' | 'header' | 'size' | 'rate_limit';
  message: string;
  url?: string;
  headers?: Record<string, string>;
  size?: number;
  maxSize?: number;
  timestamp: number;
}

function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  const unbracketed = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;

  // Normalize IPv4-mapped IPv6 (both dotted ::ffff:127.0.0.1 and WHATWG hex ::ffff:7f00:1)
  if (unbracketed.startsWith('::ffff:')) {
    const mapped = unbracketed.slice('::ffff:'.length);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
    return mapped;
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
    /^::1$/, // IPv6 loopback
    /^::$/, // IPv6 unspecified
    /^fe[89ab][0-9a-f]:/i, // IPv6 link-local fe80::/10
    /^f[cd][0-9a-f]{2}:/i // IPv6 unique local fc00::/7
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
    clean === '127.0.0.1' ||
    clean === '::1' ||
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

/**
 * Create SSRF protection middleware
 */
export function createSSRFProtection(options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    const url = ctx.req.url;

    if (!validateUrlForSSRF(url, options)) {
      options.onSecurityViolation?.({
        type: 'ssrf',
        message: `SSRF protection: URL ${url} is not allowed`,
        url,
        timestamp: Date.now()
      });
      throw new Error(`SSRF protection: URL ${url} is not allowed`);
    }

    await next();
  };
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

  return async (ctx: Context, next: () => Promise<void>) => {
    await createComprehensiveSecurity(securityOptions)(ctx, next);

    if (enableRateLimiting && typeof globalThis !== 'undefined') {
      const clientId = ctx.req.headers.get('x-forwarded-for') || 'unknown';
      const now = Date.now();
      const rateLimitStore = (globalThis as any).__rateLimitStore || new Map();
      (globalThis as any).__rateLimitStore = rateLimitStore;

      const key = `rate_limit:${clientId}`;
      const requests = rateLimitStore.get(key) || [];
      const validRequests = requests.filter((time: number) => now - time < rateLimitWindow);

      if (validRequests.length >= rateLimitMax) {
        const violation: SecurityViolation = {
          type: 'rate_limit',
          message: `Rate limit exceeded: ${validRequests.length}/${rateLimitMax} requests in ${rateLimitWindow}ms`,
          timestamp: now
        };

        onSecurityViolation?.(violation);
        throw new Error(violation.message);
      }

      validRequests.push(now);
      rateLimitStore.set(key, validRequests);
    }
  };
}
