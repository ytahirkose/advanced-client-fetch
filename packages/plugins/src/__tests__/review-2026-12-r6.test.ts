import { describe, it, expect } from 'vitest';
import { createClient, createSSRFProtection, createSafeClient, parseSSEStream } from '@advanced-client-fetch/core';
import { cache, circuitBreaker, dedupe, progress, rateLimit, retry, timeout } from '../index';

const URL_ = 'https://api.test/x';
const hang = (req: Request) =>
  new Promise<Response>((_, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true }));

describe('review r6', () => {
  it('SSE: abort during a pending read rejects at once, later reads too', async () => {
    const ac = new AbortController();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(new TextEncoder().encode('data: 1\n\n')),
      cancel: () => void (cancelled = true)
    });
    const it_ = parseSSEStream(body, { signal: ac.signal })[Symbol.asyncIterator]();
    expect((await it_.next()).value.data).toBe('1');
    const pending = it_.next();
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toBe(true);
  });

  it('circuitBreaker: caller aborts do not count, timeouts and errors do', async () => {
    let mode: 'hang' | 'ok' | 'fail' = 'hang';
    const mk = () =>
      createClient({
        transport: async (req) => {
          if (mode === 'hang') return hang(req);
          if (mode === 'fail') throw new TypeError('down');
          return new Response('ok');
        },
        plugins: [circuitBreaker({ failureThreshold: 2, window: 60_000, resetTimeout: 20 })]
      });
    const abortOne = async (c: ReturnType<typeof mk>, reason?: unknown) => {
      const ac = new AbortController();
      const p = c.get(URL_, { signal: ac.signal }).catch((e) => e);
      setTimeout(() => ac.abort(reason), 2);
      return p;
    };
    let c = mk();
    for (let i = 0; i < 4; i++) await abortOne(c, i % 2 ? new Error('left page') : undefined);
    mode = 'ok';
    expect((await c.get(URL_)).status).toBe(200);

    c = mk();
    mode = 'hang';
    for (let i = 0; i < 2; i++) await c.get(URL_, { timeout: 5 }).catch(() => {});
    mode = 'ok';
    await expect(c.get(URL_)).rejects.toMatchObject({ name: 'CircuitBreakerError' });

    // an aborted half-open probe leaves room for the next one
    await new Promise((r) => setTimeout(r, 30));
    mode = 'hang';
    await abortOne(c);
    mode = 'ok';
    expect((await c.get(URL_)).status).toBe(200);
  });

  it('query: dates as ISO 8601, objects as JSON', async () => {
    let url = '';
    const c = createClient({ transport: async (r) => ((url = r.url), new Response('')) });
    await c.get(URL_, { query: { d: new Date(0), o: { a: 1 }, l: [1, 2] } });
    expect(new URL(url).searchParams.get('d')).toBe('1970-01-01T00:00:00.000Z');
    expect(new URL(url).searchParams.get('o')).toBe('{"a":1}');
    expect(new URL(url).searchParams.getAll('l')).toEqual(['1', '2']);
  });

  it('HEAD with size limits ignores the declared length; bodies are still limited', async () => {
    const transport = async (r: Request) =>
      new Response(r.method === 'HEAD' ? null : 'x'.repeat(50), { headers: { 'content-length': '50' } });
    const head = { method: 'HEAD', url: 'https://example.com/x' } as const;
    const plain = createClient({ transport });
    const safe = createSafeClient({ transport, maxResponseSize: 10 });
    expect((await plain.request({ ...head, maxContentLength: 10 })).status).toBe(200);
    expect((await safe.request(head)).status).toBe(200);
    await expect(plain.get(head.url, { maxContentLength: 10 })).rejects.toThrow(/maxContentLength/);
    await expect(safe.get(head.url)).rejects.toThrow(/maximum allowed size/);
  });

  it('createSafeClient: per-request maxRedirects: 0 returns the 3xx, client-wide 0 still refuses', async () => {
    let calls = 0;
    const transport = async () => (calls++, new Response(null, { status: 302, headers: { location: 'https://example.com/next' } }));
    const res = await createSafeClient({ transport, validateStatus: () => true }).get('https://example.com/a', { maxRedirects: 0 });
    expect([res.status, calls]).toEqual([302, 1]);
    await expect(createSafeClient({ transport, maxRedirects: 0 }).get('https://example.com/a')).rejects.toThrow(/Maximum redirects/);
    await expect(createSafeClient({ transport }).get('http://127.0.0.1/', { maxRedirects: 0 })).rejects.toThrow();
  });

  it('a nested createSSRFProtection keeps its own redirect policy', async () => {
    const seen: Request[] = [];
    const transport = async (req: Request) => {
      seen.push(req);
      return req.url.includes('/redir')
        ? new Response(null, { status: 302, headers: { location: 'http://other.test/end' } })
        : new Response('{}');
    };
    const headers = { 'x-tenant-secret': 'S' };
    const strip = createSSRFProtection({ sensitiveHeaders: ['x-tenant-secret'] });
    await createSafeClient({ transport, headers, plugins: [strip] }).get('https://a.test/redir');
    expect(seen.map((r) => r.headers.get('x-tenant-secret'))).toEqual(['S', null]);
    const noDowngrade = createSSRFProtection({ blockHttpsDowngrade: true });
    await expect(createSafeClient({ transport, plugins: [noDowngrade] }).get('https://a.test/redir')).rejects.toThrow();
  });

  it('query: objects with a text form of their own are sent as that text', async () => {
    let url = '';
    const transport = async (req: Request) => ((url = req.url), new Response('{}'));
    class Decimal { toString() { return '1.5'; } toJSON() { return '1.5'; } }
    const query = { u: new URL('https://x.y/z'), s: new URLSearchParams('a=1'), d: new Decimal(), o: { a: 1 }, n: Object.create(null) } as any;
    await createClient({ transport }).get('https://example.com/', { query });
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ u: 'https://x.y/z', s: 'a=1', d: '1.5', o: '{"a":1}', n: '{}' });
  });

  it('size limits use Content-Length when fetch has no body streams', async () => {
    const transport = async () => {
      const res = new Response('x'.repeat(50), { headers: { 'content-length': '50' } });
      Object.defineProperty(res, 'body', { value: undefined });
      return res;
    };
    await expect(createClient({ transport }).get('https://example.com/', { maxContentLength: 10 })).rejects.toThrow(/maxContentLength/);
    await expect(createSafeClient({ transport, maxResponseSize: 10 }).get('https://example.com/')).rejects.toThrow(/maximum allowed size/);
  });

  it('timeouts beyond the setTimeout range do not fire at once', async () => {
    const transport = async () => {
      await new Promise((r) => setTimeout(r, 25));
      return new Response('ok');
    };
    for (const ms of [Infinity, 2 ** 31, Number.MAX_SAFE_INTEGER]) {
      expect((await createClient({ transport }).get(URL_, { timeout: ms })).status).toBe(200);
      expect((await createClient({ transport, plugins: [timeout({ timeout: ms })] }).get(URL_)).status).toBe(200);
    }
  });

  it('retry: undefined options keep the defaults', async () => {
    let calls = 0;
    const c = createClient({
      transport: async () => new Response('', { status: ++calls < 2 ? 503 : 200 }),
      plugins: [retry({ retries: undefined, minDelay: 1, maxDelay: 2 } as any)]
    });
    expect((await c.get(URL_, { retry: { retries: undefined } } as any)).status).toBe(200);
    expect(calls).toBe(2);
  });

  it('dedupe outside cache: a cache: false request does not join a cached one', async () => {
    let n = 0;
    const c = createClient({ transport: async () => new Response(String(++n)), plugins: [dedupe(), cache({ ttl: 60_000 })] });
    await c.get(URL_, { responseType: 'text' });
    const [a, b] = await Promise.all([
      c.get(URL_, { responseType: 'text' }),
      c.get(URL_, { responseType: 'text', cache: false } as any)
    ]);
    expect([a.data, b.data]).toEqual(['1', '2']);
  });

  it('rateLimit: still limits, and drops expired keys', async () => {
    for (const algorithm of ['fixed-window', 'sliding-window'] as const) {
      const c = createClient({
        transport: async () => new Response(''),
        plugins: [rateLimit({ requests: 1, window: 60_000, algorithm, maxEntries: 2, keyGenerator: (r) => r.url })]
      });
      for (let i = 0; i < 20; i++) await c.get(`${URL_}${i}`);
      for (let i = 0; i < 20; i++) await expect(c.get(`${URL_}${i}`)).rejects.toMatchObject({ name: 'RateLimitError' });
    }
  });

  it('url / redirected survive progress() and size limits', async () => {
    const transport = async () =>
      Object.defineProperties(new Response('abc'), { url: { value: 'https://example.com/final' }, redirected: { value: true } });
    const url = 'https://example.com/a';
    const raw = async (c: any, o = {}) => (await c.get(url, { responseType: 'document', ...o })).data;
    for (const res of [
      await raw(createClient({ transport, plugins: [progress({ onProgress: () => {} } as any)] })),
      await raw(createSafeClient({ transport, maxResponseSize: 99 })),
      await raw(createClient({ transport }), { maxContentLength: 99 })
    ]) {
      expect([res?.url, res?.redirected]).toEqual(['https://example.com/final', true]);
    }
  });
});
