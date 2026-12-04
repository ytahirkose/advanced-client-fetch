/**
 * XSRF/CSRF protection plugin
 */

import type { Middleware, Context } from '@advanced-client-fetch/core';

export interface XSRFPluginOptions {
  /** XSRF cookie name */
  cookieName?: string;
  /** XSRF header name */
  headerName?: string;
  /** Cookie domain */
  domain?: string;
  /** Cookie path */
  path?: string;
  /** Secure cookie flag */
  secure?: boolean;
  /** SameSite cookie attribute */
  sameSite?: 'strict' | 'lax' | 'none';
  /** Custom token generator */
  tokenGenerator?: () => string;
  /** Custom token validator */
  tokenValidator?: (token: string) => boolean;
}

/**
 * XSRF protection middleware
 */
export function xsrf(options: XSRFPluginOptions = {}): Middleware {
  const {
    cookieName = 'XSRF-TOKEN',
    headerName = 'X-XSRF-TOKEN',
    domain,
    path = '/',
    secure = true,
    sameSite = 'lax',
    tokenGenerator = generateToken,
    tokenValidator = validateToken
  } = options;

  return async (ctx: Context, next: () => Promise<void>): Promise<void> => {
    const req = ctx.req;
    const method = req.method?.toUpperCase();
    if (!method || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return next();
    }

    const cookieHeader = req.headers.get('cookie');
    let xsrfToken: string | null = null;

    if (cookieHeader) {
      const cookies = parseCookies(cookieHeader);
      xsrfToken = cookies[cookieName] ?? null;
    }

    let generatedCookie: string | undefined;
    if (!xsrfToken || !tokenValidator(xsrfToken)) {
      xsrfToken = tokenGenerator();
      generatedCookie = buildCookie(cookieName, xsrfToken, {
        domain,
        path,
        secure,
        sameSite,
        httpOnly: false
      });
    }

    const headers = new Headers(req.headers);
    headers.set(headerName, xsrfToken);
    const updatedReq = new Request(req, { headers });
    ctx.req = updatedReq;
    ctx.request = updatedReq;

    await next();

    const res = ctx.res ?? ctx.response;
    if (generatedCookie && res) {
      const resHeaders = new Headers(res.headers);
      resHeaders.append('Set-Cookie', generatedCookie);
      const updatedRes = new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: resHeaders
      });
      ctx.res = updatedRes;
      ctx.response = updatedRes;
    }
  };
}

function generateToken(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function validateToken(token: string): boolean {
  return /^[a-f0-9]{64}$/.test(token);
}

function parseCookies(cookieHeader: string): Record<string, string> {
  const cookies: Record<string, string> = {};

  cookieHeader.split(';').forEach((cookie) => {
    const [name, value] = cookie.trim().split('=');
    if (name && value) {
      cookies[name] = decodeURIComponent(value);
    }
  });

  return cookies;
}

function buildCookie(
  name: string,
  value: string,
  options: {
    domain?: string;
    path?: string;
    secure?: boolean;
    sameSite?: 'strict' | 'lax' | 'none';
    httpOnly?: boolean;
    maxAge?: number;
    expires?: Date;
  } = {}
): string {
  let cookie = `${name}=${encodeURIComponent(value)}`;

  if (options.domain) cookie += `; Domain=${options.domain}`;
  if (options.path) cookie += `; Path=${options.path}`;
  if (options.secure) cookie += '; Secure';
  if (options.sameSite) cookie += `; SameSite=${options.sameSite}`;
  if (options.httpOnly) cookie += '; HttpOnly';
  if (options.maxAge !== undefined) cookie += `; Max-Age=${options.maxAge}`;
  if (options.expires) cookie += `; Expires=${options.expires.toUTCString()}`;

  return cookie;
}

export default xsrf;
