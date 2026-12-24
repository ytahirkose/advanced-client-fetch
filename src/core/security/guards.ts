import { declaredLength, limitStream } from "../bytes";
import { RateLimitError } from "../errors";
import { cloneRequest, getRequestSize } from "../request-body";
import { copyResponseMeta } from "../response";
import type { Context, Middleware, SecurityOptions } from "../types";
import { RateWindow } from "./rate-window";
import { reportViolation } from "./url-policy";

/**
 * Wrap a response so that reading more than `maxBytes` errors the body stream with a SecurityError.
 */
export function limitResponseBody(
  res: Response,
  maxBytes: number,
  options: SecurityOptions,
  url: string
): Response {
  // HEAD / 204 / 304: Content-Length describes a body that is not sent
  if (res.body === null) return res;
  const tooLarge = (size: number | "") =>
    reportViolation(options, {
      type: "size",
      message: `Response size ${size === "" ? "" : `${size} `}exceeds maximum allowed size of ${maxBytes} bytes`,
      url
    });
  const declared = declaredLength(res.headers);
  if (declared !== undefined && declared > maxBytes) {
    res.body?.cancel().catch(() => {});
    throw tooLarge(declared);
  }
  if (!res.body) return res; // fetch implementations without body streams

  return copyResponseMeta(
    new Response(
      limitStream(res.body, maxBytes, () => tooLarge("")),
      { status: res.status, statusText: res.statusText, headers: res.headers }
    ),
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
    (v): v is number => typeof v === "number" && v >= 0
  );
  const maxRequestSize = sizeLimits.length > 0 ? Math.min(...sizeLimits) : undefined;
  const maxResponseSize = options.maxResponseSize;
  const rateLimitWindow = options.rateLimitWindow ?? 60000;
  const rateLimitMax = options.rateLimitMax ?? 100;
  const rateWindow = new RateWindow(rateLimitWindow, rateLimitMax);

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
          type: "header",
          message: `Blocked headers removed: ${removed.join(", ")}`,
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
          type: "size",
          message: `Request size ${size} exceeds maximum allowed size of ${maxRequestSize} bytes`,
          url
        });
      }
    }

    if (options.enableRateLimiting) {
      let key = "unknown";
      try {
        key = new URL(url).host;
      } catch {
        // keep default key
      }
      const now = Date.now();
      const retryAfter = rateWindow.hit(key, now);
      if (retryAfter !== undefined) {
        const message = `Rate limit exceeded: ${rateLimitMax} requests per ${rateLimitWindow}ms for ${key}`;
        options.onSecurityViolation?.({ type: "rate_limit", message, url, timestamp: now });
        throw new RateLimitError(message, ctx.req, undefined, retryAfter, rateLimitMax, 0);
      }
    }

    for (const validator of options.customValidators ?? []) {
      if (!(await validator(ctx))) {
        throw reportViolation(options, {
          type: "validator",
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
