import { normalizeHeaderNames, RETURN_REDIRECT_RESPONSE } from "../headers";
import {
  cloneRequest,
  getRegisteredRequestBody,
  isReadableStream,
  registerRequestBody
} from "../request-body";
import type { Context, Middleware, SecurityOptions } from "../types";
import { DEFAULT_SENSITIVE_HEADERS } from "./header-policy";
import { assertUrlAllowed, reportViolation } from "./url-policy";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Headers that describe a request body; dropped with it when a redirect turns into a GET (Fetch). */
const BODY_HEADERS = [
  "content-encoding",
  "content-language",
  "content-length",
  "content-location",
  "content-type"
];

/**
 * Release a body nobody reads. Not awaited: for a tee branch (a clone, a response shared by
 * `dedupe()`) `cancel()` only settles once the other branch has ended too.
 */
function discardBody(response: Response): void {
  response.body?.cancel().catch(() => {});
}

/** Absolute URL of a `Location` header; throws a SecurityError when it must not be followed. */
function resolveRedirectTarget(location: string, from: string, options: SecurityOptions): string {
  const reject = (message: string) =>
    reportViolation(options, { type: "redirect", message, url: from });

  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    throw reject(`Invalid redirect location: ${location}`);
  }
  // fetch refuses URLs with credentials
  if (target.username || target.password) {
    throw reject(`Invalid redirect location: ${location}`);
  }
  if (options.blockHttpsDowngrade && from.startsWith("https:") && target.protocol === "http:") {
    throw reject(`Redirect from HTTPS to HTTP blocked: ${target.href}`);
  }
  return target.href;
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
    ...new Set([
      ...DEFAULT_SENSITIVE_HEADERS,
      ...normalizeHeaderNames(options.sensitiveHeaders, "sensitiveHeaders")
    ])
  ];

  return async (ctx: Context, next: () => Promise<void>) => {
    const initialReq = ctx.req;
    const initialUrl = initialReq.url;

    await assertUrlAllowed(initialUrl, options, false, ctx.signal);

    if (!validateRedirects) {
      await next();
      return;
    }

    // Before anything else runs: an interceptor may have rebuilt the request without `manual`, and
    // fetch would then follow redirects that nobody checks
    let currentReq = initialReq;
    if (currentReq.redirect !== "manual") {
      currentReq = cloneRequest(currentReq, { redirect: "manual" });
      ctx.req = currentReq;
      ctx.request = currentReq;
    }

    // The caller passed `maxRedirects: 0` to the client or the request and wants the 3xx itself.
    // With `maxRedirects: 0` in these options a redirect stays a violation.
    if (
      (ctx.meta as Record<symbol, unknown> | undefined)?.[RETURN_REDIRECT_RESPONSE] === true &&
      maxRedirects > 0
    ) {
      await next();
      return;
    }

    // Body to replay on 307/308. A body registered by the client (string, binary, Blob, FormData,
    // URLSearchParams) is reused as-is; a streamed body is never tee'd (that would buffer the
    // whole upload in memory) and cannot be replayed. Unregistered bodies fall back to a tee.
    const registeredBody =
      currentReq.body !== null ? getRegisteredRequestBody(currentReq) : undefined;
    const streamedBody = registeredBody !== undefined && isReadableStream(registeredBody);
    const replaySource =
      currentReq.body !== null && registeredBody === undefined ? currentReq.clone() : undefined;
    let cachedBodyBuffer: ArrayBuffer | undefined;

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
        if (res && res.type === "opaqueredirect") {
          discardBody(res);
          throw reportViolation(options, {
            type: "redirect",
            message:
              "SSRF protection: received an opaque redirect. Browsers do not expose redirect targets " +
              'for redirect: "manual", so the redirect cannot be validated. Use validateRedirects: false ' +
              "in browsers or perform the request server-side.",
            url: currentReq.url
          });
        }
        if (!res || !REDIRECT_STATUSES.has(res.status)) {
          return;
        }

        const location = res.headers.get("location");
        if (!location) {
          return;
        }

        if (redirectCount >= maxRedirects) {
          discardBody(res);
          throw reportViolation(options, {
            type: "redirect",
            message: `SSRF protection: Maximum redirects (${maxRedirects}) exceeded`,
            url: currentReq.url
          });
        }

        let nextUrl: string;
        try {
          nextUrl = resolveRedirectTarget(location, currentReq.url, options);
          await assertUrlAllowed(nextUrl, options, true, ctx.signal);
        } catch (err) {
          discardBody(res);
          throw err;
        }

        // Release the redirect response body before following
        discardBody(res);

        redirectCount++;

        const currentMethod = currentReq.method.toUpperCase();
        const shouldSwitchToGet =
          res.status === 303 ||
          ((res.status === 301 || res.status === 302) && currentMethod === "POST");
        const nextMethod =
          res.status === 303 && currentMethod === "HEAD"
            ? "HEAD"
            : shouldSwitchToGet
              ? "GET"
              : currentMethod;
        const preserveBody = !shouldSwitchToGet && nextMethod !== "GET" && nextMethod !== "HEAD";

        const isCrossOrigin = new URL(currentReq.url).origin !== new URL(nextUrl).origin;
        const nextHeaders = new Headers(currentReq.headers);
        if (isCrossOrigin) {
          for (const headerName of sensitiveHeaders) {
            nextHeaders.delete(headerName);
          }
        }
        if (!preserveBody) {
          for (const name of BODY_HEADERS) nextHeaders.delete(name);
          releaseReplaySource();
        }

        let nextBody: BodyInit | undefined;
        if (preserveBody && streamedBody) {
          throw reportViolation(options, {
            type: "redirect",
            message: `SSRF protection: cannot follow a ${res.status} redirect with a streamed request body (it cannot be replayed)`,
            url: currentReq.url
          });
        }
        if (preserveBody && registeredBody !== undefined) {
          nextBody = registeredBody as BodyInit;
          if (typeof FormData !== "undefined" && registeredBody instanceof FormData) {
            // Re-encoding FormData picks a new multipart boundary: let Request regenerate the
            // Content-Type (with that boundary) instead of sending the stale one.
            nextHeaders.delete("content-type");
            nextHeaders.delete("content-length");
          }
        } else if (preserveBody && replaySource) {
          if (cachedBodyBuffer === undefined) {
            cachedBodyBuffer = await replaySource.arrayBuffer();
          }
          nextBody = cachedBodyBuffer.slice(0);
        }

        const nextCredentials: RequestCredentials | undefined =
          currentReq.credentials === "include" && isCrossOrigin ? "omit" : currentReq.credentials;

        const hopReq = new Request(nextUrl, {
          method: nextMethod,
          headers: nextHeaders,
          ...(nextBody !== undefined ? { body: nextBody } : {}),
          redirect: "manual",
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
