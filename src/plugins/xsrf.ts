/**
 * XSRF/CSRF token plugin (axios-style double-submit cookie support).
 *
 * Reads the XSRF token from a cookie and echoes it in a request header. In browsers the cookie is
 * read from `document.cookie`; elsewhere it is read from the outgoing request's `Cookie` header.
 * The plugin never generates tokens and never modifies responses — issuing the token cookie is
 * the server's job.
 */

import type { Context, HttpMethod, Middleware } from "../core/index";
import { cloneRequest } from "../core/index";

export interface XSRFPluginOptions {
  /** XSRF cookie name (default: 'XSRF-TOKEN'; per-request override: `RequestOptions.xsrfCookieName`) */
  cookieName?: string;
  /** XSRF header name (default: 'X-XSRF-TOKEN'; per-request override: `RequestOptions.xsrfHeaderName`) */
  headerName?: string;
  /** Methods that receive the header (default: POST, PUT, PATCH, DELETE) */
  methods?: HttpMethod[];
  /**
   * Also send the token to cross-origin URLs (default: false). In browsers, sending the token to
   * another origin would leak it, so it is only attached to same-origin requests by default.
   */
  allowCrossOrigin?: boolean;
  /** Custom token reader (overrides cookie lookup) */
  getToken?: (ctx: Context) => string | null | undefined;
  /** @deprecated Has no effect (the plugin no longer sets cookies). */
  domain?: string;
  /** @deprecated Has no effect (the plugin no longer sets cookies). */
  path?: string;
  /** @deprecated Has no effect (the plugin no longer sets cookies). */
  secure?: boolean;
  /** @deprecated Has no effect (the plugin no longer sets cookies). */
  sameSite?: "strict" | "lax" | "none";
  /** @deprecated Has no effect (the plugin no longer generates tokens). */
  tokenGenerator?: () => string;
  /** @deprecated Has no effect (the plugin no longer generates tokens). */
  tokenValidator?: (token: string) => boolean;
}

function readCookie(cookieString: string, name: string): string | null {
  for (const part of cookieString.split(";")) {
    const trimmed = part.trim();
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    if (trimmed.slice(0, idx).trim() === name) {
      const value = trimmed.slice(idx + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

function getBrowserLocation(): { origin: string } | undefined {
  const loc = (globalThis as any).location;
  return loc && typeof loc.origin === "string" ? loc : undefined;
}

function getDocumentCookie(): string | undefined {
  const doc = (globalThis as any).document;
  return doc && typeof doc.cookie === "string" ? doc.cookie : undefined;
}

/**
 * XSRF token middleware
 */
export function xsrf(options: XSRFPluginOptions = {}): Middleware {
  const {
    cookieName = "XSRF-TOKEN",
    headerName = "X-XSRF-TOKEN",
    methods = ["POST", "PUT", "PATCH", "DELETE"],
    allowCrossOrigin = false,
    getToken
  } = options;
  const allowedMethods = new Set(methods.map((m) => m.toUpperCase()));

  return async (ctx: Context, next: () => Promise<void>): Promise<void> => {
    const req = ctx.req;
    const method = (req.method || "GET").toUpperCase();
    if (!allowedMethods.has(method)) {
      return next();
    }

    const effectiveCookieName = (ctx.meta?.xsrfCookieName as string | undefined) ?? cookieName;
    const effectiveHeaderName = (ctx.meta?.xsrfHeaderName as string | undefined) ?? headerName;

    if (req.headers.has(effectiveHeaderName)) {
      return next();
    }

    const location = getBrowserLocation();
    if (location && !allowCrossOrigin) {
      try {
        if (new URL(req.url, location.origin).origin !== location.origin) {
          return next();
        }
      } catch {
        return next();
      }
    }

    let token: string | null | undefined;
    if (getToken) {
      token = getToken(ctx);
    } else {
      const documentCookie = getDocumentCookie();
      const source = documentCookie ?? req.headers.get("cookie") ?? "";
      token = readCookie(source, effectiveCookieName);
    }

    if (token) {
      const headers = new Headers(req.headers);
      headers.set(effectiveHeaderName, token);
      const updatedReq = cloneRequest(req, { headers });
      ctx.req = updatedReq;
      ctx.request = updatedReq;
    }

    await next();
  };
}

export default xsrf;
