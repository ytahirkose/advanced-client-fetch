import { RateLimitError, SecurityError } from "../errors";
import { cloneRequest, getRequestSize } from "../request-body";
import type { Context, Middleware, SecurityOptions } from "../types";
import { limitResponseBody } from "./guards";
import { blockDangerousHeaders, cleanHopByHopHeaders, sanitizeHeaders } from "./header-policy";
import { RateWindow } from "./rate-window";
import { assertResolvedAddressesSafe, reportViolation, validateUrlForSSRF } from "./url-policy";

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

async function assertRequestUrlSafe(
  url: string,
  options: SecurityOptions,
  signal?: AbortSignal
): Promise<void> {
  if (!validateUrlForSSRF(url, options)) {
    throw reportViolation(options, {
      type: "ssrf",
      message: `Security: URL ${url} is not allowed`,
      url
    });
  }
  await assertResolvedAddressesSafe(url, options, signal);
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
    await assertRequestUrlSafe(ctx.req.url, options, ctx.signal);

    const cleanedHeaders = cleanHopByHopHeaders(ctx.req.headers);
    const updatedReq = cloneRequest(ctx.req, { headers: cleanedHeaders });
    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();
  };
}

/**
 * Validate request size
 */
export function validateRequestSize(request: Request, maxSize: number = 10 * 1024 * 1024): boolean {
  const contentLength = request.headers.get("content-length");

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
        "size",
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
  const contentLength = response.headers.get("content-length");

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
    limitContextResponse(ctx, maxSize, {});
  };
}

/** Enforce a size limit on the response body, also when `Content-Length` is absent or wrong. */
function limitContextResponse(ctx: Context, maxSize: number, options: SecurityOptions): void {
  const res = ctx.res ?? ctx.response;
  if (!res) return;
  ctx.res = limitResponseBody(res, maxSize, options, ctx.req.url);
  ctx.response = ctx.res;
}

/**
 * Create comprehensive security middleware
 */
export function createComprehensiveSecurity(options: SecurityOptions = {}): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    await assertRequestUrlSafe(ctx.req.url, options, ctx.signal);

    if (
      options.maxRequestSize !== undefined &&
      options.maxRequestSize >= 0 &&
      getRequestSize(ctx.req) > options.maxRequestSize
    ) {
      throw reportViolation(options, {
        type: "size",
        message: "Request size exceeds maximum allowed size",
        url: ctx.req.url
      });
    }

    const sanitizedHeaders = sanitizeHeaders(ctx.req.headers);
    const cleanedHeaders = cleanHopByHopHeaders(sanitizedHeaders);

    const updatedReq = cloneRequest(ctx.req, { headers: cleanedHeaders });
    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();

    if (options.maxResponseSize !== undefined && options.maxResponseSize >= 0) {
      limitContextResponse(ctx, options.maxResponseSize, options);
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

  const rateWindow = new RateWindow(rateLimitWindow, rateLimitMax);
  const comprehensiveSecurity = createComprehensiveSecurity({
    ...securityOptions,
    onSecurityViolation
  });

  return async (ctx: Context, next: () => Promise<void>) => {
    if (enableRateLimiting) {
      const now = Date.now();
      const retryAfter = rateWindow.hit(ctx.req.headers.get("x-forwarded-for") || "unknown", now);
      if (retryAfter !== undefined) {
        const message = `Rate limit exceeded: ${rateLimitMax}/${rateLimitMax} requests in ${rateLimitWindow}ms`;
        onSecurityViolation?.({
          type: "rate_limit",
          message,
          url: ctx.req.url,
          timestamp: now
        });
        throw new RateLimitError(message, ctx.req, undefined, retryAfter, rateLimitMax, 0);
      }
    }

    await comprehensiveSecurity(ctx, next);
  };
}
