import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  createClient,
  createSafeClient,
  createSSRFProtection,
  createComprehensiveSecurity,
  isPrivateIP,
  isLocalhost,
  validateUrlForSSRF,
  SecurityError,
  ValidationError,
  RateLimitError,
  CircuitBreakerError,
  ClientError,
  ServerError,
  isTimeoutError,
  normalizeBody,
  getRequestSize,
  getResponseSize,
  registerRequestBody,
  bodyAwareKeyGenerator,
  defaultKeyGenerator,
  hashKey,
  deepMerge,
  parseRetryAfter,
  buildURL,
  sleep,
  waitForRetry,
  createAttemptSignal,
  combineSignalsWithCleanup,
  splitSetCookieHeader,
  getSetCookies,
  createCookieJar,
  parseCookie,
  getRegisteredRequestBody,
  isRetryableError,
  AdvancedClientFetchAbortError,
  CancelToken,
  raceCancelTokens,
  VERSION,
  type Middleware,
  type SecurityViolation
} from '../index';
import { createDomainCookieMiddleware } from '../cookie-manager';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers as any) }
  });

describe('typed errors', () => {
  it('passes BaseError subclasses thrown by middleware through unchanged', async () => {
    const thrown = new CircuitBreakerError('Circuit breaker is open', 'open', 3);
    const client = createClient({
      plugins: [async () => {
        throw thrown;
      }],
      transport: async () => new Response('ok')
    });
    await expect(client.get('https://api.example.com/x')).rejects.toBe(thrown);
  });

  it('does not re-wrap or re-classify plain middleware errors by message text', async () => {
    const original = new Error('fetch config is broken (timeout setting)');
    const client = createClient({
      plugins: [async () => {
        throw original;
      }],
      transport: async () => new Response('ok')
    });
    const err = await client.get('https://api.example.com/x').catch((e) => e);
    expect(err).toBe(original);
    expect(err.requestId).toMatch(/^req_/);
  });

  it('rejects invalid URLs with a ValidationError instead of a raw TypeError', async () => {
    const onError = vi.fn();
    const client = createClient({ transport: async () => new Response('ok') });
    await expect(client.get('not a url', { onError })).rejects.toBeInstanceOf(ValidationError);
    expect(onError).toHaveBeenCalledWith(expect.any(ValidationError));
  });

  it('surfaces client timeouts as timeout errors (isTimeoutError)', async () => {
    const client = createClient({
      timeout: 10,
      transport: (req) =>
        new Promise((_r, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason)))
    });
    const err = await client.get('https://api.example.com/slow').catch((e) => e);
    expect(isTimeoutError(err)).toBe(true);
  });

  it('attaches parsed error body data to HTTP errors while keeping error.response readable', async () => {
    const client = createClient({
      transport: async (req) =>
        req.url.endsWith('/422')
          ? json({ error: 'bad' }, { status: 422 })
          : new Response('upstream down', { status: 502 })
    });
    const e1 = await client.get('https://api.example.com/422').catch((e) => e);
    expect(e1).toBeInstanceOf(ClientError);
    expect(e1.data).toEqual({ error: 'bad' });
    expect(await e1.response.json()).toEqual({ error: 'bad' });
    const e2 = await client.get('https://api.example.com/502').catch((e) => e);
    expect(e2).toBeInstanceOf(ServerError);
    expect(e2.data).toBe('upstream down');
  });
});

describe('SSRF ranges and hooks', () => {
  it('blocks newly covered IPv4/IPv6 reserved ranges', () => {
    for (const ip of [
      '192.0.0.8',
      '192.0.2.1',
      '198.18.0.1',
      '198.19.255.255',
      '198.51.100.7',
      '203.0.113.9',
      '255.255.255.255',
      'fec0::1',
      '2001::1',
      '2001:db8::1',
      '64:ff9b::7f00:1', // NAT64 -> 127.0.0.1
      '64:ff9b::10.0.0.1',
      '2002:a9fe:a9fe::1' // 6to4 -> 169.254.169.254
    ]) {
      expect(isPrivateIP(ip), ip).toBe(true);
    }
    expect(isPrivateIP('64:ff9b::8.8.8.8')).toBe(false);
    expect(isPrivateIP('2002:0808:0808::1')).toBe(false);
    expect(isPrivateIP('198.20.0.1')).toBe(false);
    expect(isPrivateIP('2606:4700::1111')).toBe(false);
    expect(validateUrlForSSRF('http://[64:ff9b::a9fe:a9fe]/latest')).toBe(false);
    expect(validateUrlForSSRF('http://[2002:7f00:1::]/')).toBe(false);
  });

  it('checks every resolved address when resolveHost is provided (initial URL and redirect hops)', async () => {
    const transport = vi.fn(async (req: Request) =>
      req.url.startsWith('https://public.example.com')
        ? new Response(null, { status: 302, headers: { location: 'https://rebind.example.com/' } })
        : new Response('ok')
    );
    const resolveHost = vi.fn(async (host: string) =>
      host === 'internal.example.com' || host === 'rebind.example.com'
        ? ['93.184.216.34', '10.0.0.5']
        : ['93.184.216.34']
    );
    const client = createSafeClient({ resolveHost, transport });

    await expect(client.get('https://internal.example.com/')).rejects.toBeInstanceOf(SecurityError);
    expect(transport).not.toHaveBeenCalled();

    const err = await client.get('https://public.example.com/').catch((e) => e);
    expect(err).toBeInstanceOf(SecurityError);
    expect(err.message).toMatch(/10\.0\.0\.5/);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('rejects opaque redirects (browser redirect: manual) with a clear SecurityError', async () => {
    const opaque = new Response(null, { status: 200 });
    Object.defineProperty(opaque, 'type', { value: 'opaqueredirect' });
    Object.defineProperty(opaque, 'status', { value: 0 });
    const client = createClient({
      plugins: [createSSRFProtection()],
      transport: async () => opaque
    });
    const err = await client.get('https://api.example.com/').catch((e) => e);
    expect(err).toBeInstanceOf(SecurityError);
    expect(err.type).toBe('redirect');
    expect(err.message).toMatch(/cannot be validated/);
  });

  it('throws typed SecurityError for blocked URLs and redirect limits', async () => {
    const client = createSafeClient({
      maxRedirects: 0,
      transport: async () => new Response(null, { status: 301, headers: { location: '/next' } })
    });
    await expect(client.get('http://127.0.0.1/')).rejects.toBeInstanceOf(SecurityError);
    await expect(client.get('https://api.example.com/')).rejects.toBeInstanceOf(SecurityError);
  });

  it('createSafeClient implements blockedHeaders, size limits, custom validators and rate limiting', async () => {
    const violations: SecurityViolation[] = [];
    const seen: Request[] = [];
    const client = createSafeClient({
      blockedHeaders: ['X-Internal-Token'],
      maxRequestSize: 10,
      maxResponseSize: 5,
      customValidators: [async (ctx) => !ctx.req.url.includes('forbidden')],
      enableRateLimiting: true,
      rateLimitMax: 4,
      rateLimitWindow: 60000,
      onSecurityViolation: (v) => violations.push(v),
      transport: async (req) => {
        seen.push(req);
        return new Response(req.url.endsWith('/big') ? 'way too large' : 'ok');
      }
    });

    await client.get('https://api.example.com/a', { headers: { 'x-internal-token': 's3cret' } });
    expect(seen[0].headers.has('x-internal-token')).toBe(false);
    expect(violations.some((v) => v.type === 'header')).toBe(true);

    await expect(
      client.post('https://api.example.com/upload', 'this body is too long')
    ).rejects.toMatchObject({ name: 'SecurityError', type: 'size' });

    await expect(client.get('https://api.example.com/big')).rejects.toMatchObject({
      name: 'SecurityError',
      type: 'size'
    });

    await expect(client.get('https://api.example.com/forbidden')).rejects.toMatchObject({
      type: 'validator'
    });

    await client.get('https://api.example.com/b');
    const err = await client.get('https://api.example.com/c').catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.retryAfter).toBeGreaterThan(0);
  });
});

describe('request bodies', () => {
  it('passes binary bodies through untouched', async () => {
    const seen: Request[] = [];
    const client = createClient({
      transport: async (req) => {
        seen.push(req);
        return new Response('ok');
      }
    });
    const bytes = new Uint8Array([0, 1, 2, 255]);
    await client.post('https://api.example.com/u8', bytes);
    await client.post('https://api.example.com/buf', Buffer.from([0, 1, 2, 255]));
    await client.post('https://api.example.com/dv', new DataView(bytes.buffer));
    for (const req of seen) {
      expect(Array.from(new Uint8Array(await req.arrayBuffer()))).toEqual([0, 1, 2, 255]);
    }
    const headers = new Headers();
    expect(normalizeBody(bytes, headers)).toBe(bytes);
    expect(headers.has('content-type')).toBe(false);
  });

  it('sends ReadableStream bodies (duplex: half)', async () => {
    let received = '';
    const client = createClient({
      transport: async (req) => {
        received = await req.text();
        return new Response('ok');
      }
    });
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('streamed'));
        c.close();
      }
    });
    await client.post('https://api.example.com/stream', stream);
    expect(received).toBe('streamed');
  });

  it('getRequestSize uses the registered body instead of JSON.stringify(stream)', () => {
    const req = new Request('https://api.example.com', { method: 'POST', body: 'héllo' });
    registerRequestBody(req, 'héllo');
    expect(getRequestSize(req)).toBe(6);
    const stream = new Request('https://api.example.com', {
      method: 'POST',
      body: new ReadableStream(),
      duplex: 'half'
    } as RequestInit);
    expect(getRequestSize(stream)).toBe(0);
  });

  it('enforces maxBodyLength and maxContentLength', async () => {
    const client = createClient({ transport: async () => new Response('0123456789') });
    await expect(
      client.post('https://api.example.com/', 'abcdef', { maxBodyLength: 3 })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      client.get('https://api.example.com/', { maxContentLength: 5 })
    ).rejects.toBeInstanceOf(ValidationError);
    const ok = await client.get('https://api.example.com/', { maxContentLength: 50 });
    expect(ok.data).toBe('0123456789');
  });
});

describe('key generation', () => {
  it('bodyAwareKeyGenerator includes the body; unknown bodies get unique keys', () => {
    const mk = (body: string) => {
      const req = new Request('https://api.example.com/x', { method: 'POST', body });
      registerRequestBody(req, body);
      return req;
    };
    expect(bodyAwareKeyGenerator(mk('a'))).toBe(bodyAwareKeyGenerator(mk('a')));
    expect(bodyAwareKeyGenerator(mk('a'))).not.toBe(bodyAwareKeyGenerator(mk('b')));
    const unregistered = () =>
      new Request('https://api.example.com/x', { method: 'POST', body: 'a' });
    expect(bodyAwareKeyGenerator(unregistered())).not.toBe(bodyAwareKeyGenerator(unregistered()));
    expect(defaultKeyGenerator(mk('a'))).toBe(defaultKeyGenerator(mk('b')));
  });

  it("'md5'/'sha256' are the real algorithms since 1.9.1 (earlier: aliases of the FNV hash)", () => {
    expect(hashKey('abc', 'md5')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(hashKey('abc', 'sha256')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hashKey('abc')).toHaveLength(16);
  });
});

describe('listener / timer leaks', () => {
  it('sleep and waitForRetry remove their abort listener when they resolve', async () => {
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
    await sleep(1, controller.signal);
    await waitForRetry(1, controller.signal);
    expect(removeSpy).toHaveBeenCalledTimes(2);
  });

  it('combineSignalsWithCleanup detaches listeners from long-lived signals', () => {
    const longLived = new AbortController();
    const removeSpy = vi.spyOn(longLived.signal, 'removeEventListener');
    const { signal, cleanup } = combineSignalsWithCleanup(longLived.signal, new AbortController().signal);
    cleanup();
    expect(removeSpy).toHaveBeenCalledTimes(1);
    longLived.abort();
    expect(signal.aborted).toBe(false);
  });

  it('createAttemptSignal exposes cleanup() that clears its timer and listener', () => {
    vi.useFakeTimers();
    try {
      const outer = new AbortController();
      const signal = createAttemptSignal(outer.signal, 50);
      signal.cleanup();
      vi.advanceTimersByTime(100);
      expect(signal.aborted).toBe(false);
      outer.abort();
      expect(signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('cookies', () => {
  it('splits combined Set-Cookie headers without breaking Expires dates', () => {
    const header =
      'a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Path=/, b=2; HttpOnly, c=x=y; Max-Age=60';
    expect(splitSetCookieHeader(header)).toEqual([
      'a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Path=/',
      'b=2; HttpOnly',
      'c=x=y; Max-Age=60'
    ]);
    const headers = new Headers();
    headers.append('set-cookie', 'a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT');
    headers.append('set-cookie', 'b=2');
    expect(getSetCookies(headers)).toEqual(['a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT', 'b=2']);
    expect(parseCookie('token=abc==; Path=/')?.value).toBe('abc==');
  });

  it('cookies option stores and replays cookies, respecting domain boundaries and Secure', async () => {
    const seen: Request[] = [];
    const jar = createCookieJar();
    const client = createClient({
      cookies: jar,
      transport: async (req) => {
        seen.push(req);
        const headers = new Headers();
        headers.append('set-cookie', 'sid=abc; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Path=/');
        headers.append('set-cookie', 'sec=1; Secure');
        return new Response('ok', { headers });
      }
    });
    await client.get('https://example.com/login');
    await client.get('https://example.com/me');
    expect(seen[1].headers.get('cookie')).toBe('sid=abc; sec=1');
    expect(await jar.get('http://example.com/')).toBe('sid=abc');

    await jar.set('https://example.com/', 'scoped=1; Domain=example.com');
    expect(await jar.get('https://evil-example.com/')).toBe('');
  });
});

describe('per-request options wiring', () => {
  it('exposes retry/cache/progress options on ctx.meta and supports onResponse + maxRedirects: 0', async () => {
    let meta: Record<string, any> = {};
    let redirectMode: string | undefined;
    const spy: Middleware = async (ctx, next) => {
      meta = ctx.meta;
      redirectMode = ctx.req.redirect;
      await next();
    };
    const onResponse = vi.fn();
    const onUploadProgress = vi.fn();
    const client = createClient({ plugins: [spy], transport: async () => new Response('ok') });
    const res = await client.get('https://api.example.com/', {
      retry: false,
      cache: false,
      onUploadProgress,
      maxRedirects: 0,
      onResponse
    });
    expect(meta.retry).toBe(false);
    expect(meta.cache).toBe(false);
    expect(meta.onUploadProgress).toBe(onUploadProgress);
    expect(redirectMode).toBe('manual');
    expect(onResponse).toHaveBeenCalledWith(expect.any(Response));
    // ClientResponse envelope typing
    const status: number = res.status;
    const data: string = res.data;
    expect([status, data]).toEqual([200, 'ok']);
  });
});

it('VERSION matches the root package version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
  expect(VERSION).toBe(pkg.version);
});

describe('1.6.1 audit regressions', () => {
  it('enforces maxRequestSize even after blockedHeaders rewrites Request without Content-Length', async () => {
    const violations: SecurityViolation[] = [];
    const client = createSafeClient({
      blockedHeaders: ['x-secret'],
      maxRequestSize: 10,
      onSecurityViolation: (v) => violations.push(v),
      transport: async () => new Response('ok')
    });

    await expect(
      client.post('https://api.example.com/upload', '0123456789abcdef', {
        headers: { 'x-secret': 'leak' }
      })
    ).rejects.toBeInstanceOf(SecurityError);
    expect(violations.some((v) => v.type === 'size')).toBe(true);
  });

  it('createSSRFProtection preserves registered request body for downstream middleware', async () => {
    let seenBody: unknown;
    let seenSize = 0;
    const inspect: Middleware = async (ctx, next) => {
      seenBody = getRegisteredRequestBody(ctx.req);
      seenSize = getRequestSize(ctx.req);
      await next();
    };
    const client = createClient({
      plugins: [createSSRFProtection(), inspect],
      transport: async () => new Response('ok')
    });

    await client.post('https://api.example.com/items', { hello: 'world' });
    expect(seenBody).toBe('{"hello":"world"}');
    expect(seenSize).toBe(17);
  });

  it('createAttemptSignal aborts with TimeoutError reason and isRetryableError recognizes client timeout errors', async () => {
    const attemptSignal = createAttemptSignal(undefined, 15);
    await new Promise<void>((resolve) => {
      attemptSignal.addEventListener('abort', () => resolve(), { once: true });
    });
    expect((attemptSignal.reason as Error)?.name).toBe('TimeoutError');
    attemptSignal.cleanup();

    expect(isRetryableError(new AdvancedClientFetchAbortError('timed out', 'timeout'))).toBe(true);
    expect(isRetryableError(new AdvancedClientFetchAbortError('cancelled', 'aborted'))).toBe(false);
  });
});

describe('1.7.0 audit regressions', () => {
  it('blocks RFC 2765 IPv4-translated IPv6 (::ffff:0:0:0/96) and fails closed on non-IP resolveHost entries', async () => {
    expect(isPrivateIP('::ffff:0:127.0.0.1')).toBe(true);
    expect(isPrivateIP('0:0:0:0:ffff:0:169.254.169.254')).toBe(true);
    expect(isLocalhost('::ffff:0:127.0.0.1')).toBe(true);
    expect(validateUrlForSSRF('http://[::ffff:0:10.0.0.1]/secret')).toBe(false);

    const transport = vi.fn(async () => new Response('ok'));
    const client = createSafeClient({
      resolveHost: async () => ['not-an-ip'],
      transport
    });
    await expect(client.get('https://api.example.com/')).rejects.toBeInstanceOf(SecurityError);
    expect(transport).not.toHaveBeenCalled();
  });

  it('cancels response bodies on rejected redirects and oversized Content-Length, and handles maxRequestSize: 0', async () => {
    let cancelledRedirect = false;
    const redirClient = createSafeClient({
      transport: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelledRedirect = true;
            }
          }),
          { status: 302, headers: { location: 'http://127.0.0.1/private' } }
        )
    });
    await expect(redirClient.get('https://api.example.com/go')).rejects.toBeInstanceOf(SecurityError);
    expect(cancelledRedirect).toBe(true);

    let cancelledBig = false;
    const bigClient = createSafeClient({
      maxResponseSize: 10,
      transport: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelledBig = true;
            }
          }),
          { status: 200, headers: { 'content-length': '9999' } }
        )
    });
    await expect(bigClient.get('https://api.example.com/big')).rejects.toBeInstanceOf(SecurityError);
    expect(cancelledBig).toBe(true);

    const zeroClient = createClient({
      plugins: [createComprehensiveSecurity({ maxRequestSize: 0 })],
      transport: async () => new Response('ok')
    });
    await expect(zeroClient.post('https://api.example.com/', 'x')).rejects.toBeInstanceOf(
      SecurityError
    );
  });

  it('re-registers request body on 307 redirects and allows timeout: 0 override', async () => {
    let hopSize = 0;
    const client = createSafeClient({
      timeout: 5000,
      plugins: [
        async (ctx, next) => {
          if (ctx.req.url.endsWith('/hop')) {
            hopSize = getRequestSize(ctx.req);
          }
          await next();
        }
      ],
      transport: async (req) => {
        if (req.url.endsWith('/start')) {
          return new Response(null, { status: 307, headers: { location: '/hop' } });
        }
        return new Response(await req.text(), { status: 200 });
      }
    });

    const res = await client.post('https://api.example.com/start', 'hello', { timeout: 0 });
    expect(res.data).toBe('hello');
    expect(hopSize).toBe(5);
  });

  it('prevents deepMerge prototype pollution and hardens parseRetryAfter, getRequestSize, getResponseSize, and buildURL', () => {
    const merged = deepMerge({ a: 1 } as Record<string, any>, JSON.parse('{"__proto__":{"polluted":true},"b":2}'));
    expect(merged.b).toBe(2);
    expect(({} as any).polluted).toBeUndefined();

    expect(parseRetryAfter('2020-01-01T00:00:00Z')).toBe(0);
    expect(parseRetryAfter('5')).toBe(5000);
    expect(parseRetryAfter('-5')).toBe(1000);

    const spoofed = new Request('https://api.example.com/', {
      method: 'POST',
      headers: { 'content-length': '2' },
      body: '0123456789'
    });
    registerRequestBody(spoofed, '0123456789');
    expect(getRequestSize(spoofed)).toBe(10);
    expect(getResponseSize(new Response('ok', { headers: { 'content-length': '-5' } }))).toBe(1000);

    expect(buildURL('https://api.example.com', 'file:///etc/passwd')).toBe('file:///etc/passwd');
    expect(buildURL('https://api.example.com', 'javascript:alert(1)')).toBe('javascript:alert(1)');
    expect(buildURL('https://api.example.com', '/users')).toBe('https://api.example.com/users');
  });

  it('hardens cookies against domain spoofing and path prefix confusion', async () => {
    const jar = createCookieJar();
    // Reject unrelated Domain attribute
    await jar.set('https://evil.com/', 'stolen=1; Domain=victim.com');
    expect(await jar.get('https://evil.com/')).toBe('');

    // Enforce RFC 6265 path segment boundary
    await jar.set('https://example.com/api', 'tok=1; Path=/api');
    expect(await jar.get('https://example.com/api')).toBe('tok=1');
    expect(await jar.get('https://example.com/api/v1')).toBe('tok=1');
    expect(await jar.get('https://example.com/api-admin')).toBe('');

    // Domain middleware uses label boundary, not substring includes()
    const seen: Array<string | null> = [];
    const client = createClient({
      plugins: [createDomainCookieMiddleware(jar, ['example.com'])],
      transport: async (req) => {
        seen.push(req.headers.get('cookie'));
        return new Response('ok', { headers: { 'set-cookie': 's=1; Path=/' } });
      }
    });
    await client.get('https://evil-example.com/');
    expect(await jar.get('https://evil-example.com/')).toBe('');
    await client.get('https://example.com/');
    await client.get('https://example.com/');
    expect(seen[2]).toContain('s=1');
  });

  it('bounds readErrorBody when Content-Length is missing and parses uppercase Content-Type', async () => {
    let cancelledErrorBody = false;
    const client = createClient({
      transport: async (req) => {
        if (req.url.endsWith('/err-huge')) {
          let sent = 0;
          return new Response(
            new ReadableStream<Uint8Array>(
              {
                pull(c) {
                  if (sent++ < 2) {
                    c.enqueue(new Uint8Array(64));
                  } else {
                    c.close();
                  }
                },
                cancel() {
                  cancelledErrorBody = true;
                }
              },
              new CountQueuingStrategy({ highWaterMark: 0 })
            ),
            { status: 500 }
          );
        }
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'APPLICATION/JSON' }
        });
      }
    });

    const err = await client.get('https://api.example.com/err-huge', { maxContentLength: 32 }).catch((e) => e);
    expect(err).toBeInstanceOf(ServerError);
    expect(err.data).toBeUndefined();
    // Cancelling error.response.body completes tee cancellation and invokes underlying cancel()
    await err.response.body?.cancel();
    expect(cancelledErrorBody).toBe(true);

    const upper = await client.get('https://api.example.com/upper');
    expect(upper.data).toEqual({ ok: true });
  });

  it('raceCancelTokens cleans up losing listeners', () => {
    const a = CancelToken.source();
    const b = CancelToken.source();
    const raced = raceCancelTokens(a.token, b.token);
    a.cancel('first');
    expect((raced as any).reason?.message).toBe('first');
    expect(((b.token as any)._listeners as Set<unknown>).size).toBe(0);
  });
});
