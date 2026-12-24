import { cloneRequest } from "../request-body";
import { stripTrailingDots } from "../security/address";
import type { Context, CookieJar, Middleware } from "../types";
import { getSetCookies } from "./parse";

/**
 * URL a response's `Set-Cookie` headers belong to: when fetch followed redirects itself the
 * response comes from its final URL, not from the request URL.
 */
function responseCookieUrl(ctx: Context): string {
  const res = ctx.res as Response | undefined;
  return (res && typeof res.url === "string" && res.url) || ctx.req.url;
}

interface CookieExchange {
  send?: boolean;
  receive?: boolean;
  /** Hosts that may get cookies from, or store cookies in, the jar */
  allows?: (url: string) => boolean;
}

/** Add the jar's cookies to the request and store those of the response. */
function exchangeCookies(
  jar: CookieJar,
  { send = true, receive = true, allows = () => true }: CookieExchange = {}
): Middleware {
  return async (ctx: Context, next: () => Promise<void>) => {
    const requestAllowed = allows(ctx.req.url);
    const cookies = send && requestAllowed ? await jar.get(ctx.req.url) : "";
    if (cookies) {
      const headers = new Headers(ctx.req.headers);
      headers.set("Cookie", cookies);
      ctx.req = cloneRequest(ctx.req, { headers });
      ctx.request = ctx.req;
    }

    await next();

    if (!receive || !requestAllowed || !ctx.res) return;
    const target = responseCookieUrl(ctx);
    if (!allows(target)) return;
    for (const cookie of getSetCookies(ctx.res.headers)) {
      await jar.set(target, cookie);
    }
  };
}

/**
 * Create cookie middleware
 */
export function createCookieMiddleware(cookieJar: CookieJar): Middleware {
  return exchangeCookies(cookieJar);
}

/**
 * Create cookie middleware with options
 */
export function createCookieMiddlewareWithOptions(
  cookieJar: CookieJar,
  options: {
    autoSend?: boolean;
    autoReceive?: boolean;
    /** @deprecated Has no effect; the jar applies each cookie's own `Secure` attribute. */
    secure?: boolean;
    /** @deprecated Has no effect. */
    sameSite?: "strict" | "lax" | "none";
  } = {}
): Middleware {
  return exchangeCookies(cookieJar, { send: options.autoSend, receive: options.autoReceive });
}

/**
 * Create cookie middleware for specific domains
 */
export function createDomainCookieMiddleware(
  cookieJar: CookieJar,
  allowedDomains: string[]
): Middleware {
  const domains = allowedDomains
    .map((domain) => stripTrailingDots(domain.replace(/^\./, "")).toLowerCase())
    .filter(Boolean);

  const allows = (url: string): boolean => {
    let host: string;
    try {
      host = stripTrailingDots(new URL(url).hostname).toLowerCase();
    } catch {
      return false;
    }
    // Exact match or subdomain match at a label boundary
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  };

  return exchangeCookies(cookieJar, { allows });
}
