import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  createClient,
  RateLimitError,
  CircuitBreakerError,
  type Metrics
} from '@advanced-client-fetch/core';
import {
  dedupe,
  dedupeWithBody,
  getDedupeStats,
  MemoryDedupeStorage,
  retry,
  retryAll,
  cache,
  cacheWithSWR,
  MemoryCacheStorage,
  rateLimit,
  circuitBreaker,
  metrics,
  progress,
  xsrf
} from '../index';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

const delayed = (body: string, ms = 5) =>
  new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(body)), ms));

describe('dedupe', () => {
  it('never shares or caches POST requests by default', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe()],
      transport: async () => {
        calls++;
        return delayed(`r${calls}`);
      }
    });
    await Promise.all([
      client.post('https://api.example.com/orders', { a: 1 }),
      client.post('https://api.example.com/orders', { a: 1 })
    ]);
    await client.post('https://api.example.com/orders', { a: 1 });
    expect(calls).toBe(3);
  });

  it('shares in-flight GETs but does not cache completed responses unless maxAge is set', async () => {
    let calls = 0;
    const storage = new MemoryDedupeStorage();
    const client = createClient({
      plugins: [dedupe({ storage })],
      transport: async () => {
        calls++;
        return delayed(`r${calls}`);
      }
    });
    const [a, b] = await Promise.all([
      client.get('https://api.example.com/x'),
      client.get('https://api.example.com/x')
    ]);
    expect(calls).toBe(1);
    expect([a.data, b.data]).toEqual(['r1', 'r1']);
    const c = await client.get('https://api.example.com/x');
    expect(c.data).toBe('r2');
    expect(await getDedupeStats(storage)).toEqual({
      totalEntries: 0,
      pendingRequests: 0,
      cacheHits: 1
    });
  });

  it('opt-in maxAge caches only safe methods', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe({ maxAge: 10000, methods: ['GET', 'POST'] })],
      transport: async () => new Response(`r${++calls}`)
    });
    await client.get('https://api.example.com/x');
    expect((await client.get('https://api.example.com/x')).data).toBe('r1');
    await client.post('https://api.example.com/x', 'same');
    await client.post('https://api.example.com/x', 'same');
    expect(calls).toBe(3);
  });

  it('dedupeWithBody keys on the actual body', async () => {
    const bodies: string[] = [];
    const client = createClient({
      plugins: [dedupeWithBody()],
      transport: async (req) => {
        bodies.push(await req.text());
        return delayed('ok');
      }
    });
    await Promise.all([
      client.post('https://api.example.com/q', { q: 1 }),
      client.post('https://api.example.com/q', { q: 1 }),
      client.post('https://api.example.com/q', { q: 2 })
    ]);
    expect(bodies.sort()).toEqual(['{"q":1}', '{"q":2}']);
  });
});

describe('retry', () => {
  it('retryAll replays the POST body on every attempt', async () => {
    const bodies: string[] = [];
    const client = createClient({
      plugins: [retryAll({ retries: 2, minDelay: 1, maxDelay: 1 })],
      transport: async (req) => {
        bodies.push(await req.text());
        return new Response('x', { status: bodies.length < 3 ? 503 : 200 });
      }
    });
    const res = await client.post('https://api.example.com/p', { n: 1 });
    expect(res.status).toBe(200);
    expect(bodies).toEqual(['{"n":1}', '{"n":1}', '{"n":1}']);
  });

  it('honours timeoutPerAttempt (retrying timed-out attempts) and per-request retry: false', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 2, minDelay: 1, maxDelay: 1, timeoutPerAttempt: 20 })],
      transport: (req) => {
        calls++;
        if (calls < 2) {
          return new Promise((_r, reject) =>
            req.signal.addEventListener('abort', () => reject(req.signal.reason))
          );
        }
        return Promise.resolve(new Response('ok'));
      }
    });
    expect((await client.get('https://api.example.com/t')).data).toBe('ok');
    expect(calls).toBe(2);

    calls = 0;
    const failing = createClient({
      plugins: [retry({ retries: 3, minDelay: 1, maxDelay: 1 })],
      transport: async () => {
        calls++;
        return new Response('x', { status: 503 });
      }
    });
    await expect(failing.get('https://api.example.com/n', { retry: false })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('stops retrying when totalTimeout would be exceeded and caps Retry-After with retryAfterCap', async () => {
    let calls = 0;
    const onRetry = vi.fn();
    const client = createClient({
      plugins: [
        retry({ retries: 5, minDelay: 50, maxDelay: 50, jitter: false, totalTimeout: 80, onRetry })
      ],
      transport: async () => {
        calls++;
        return new Response('x', { status: 503 });
      }
    });
    await expect(client.get('https://api.example.com/x')).rejects.toThrow();
    expect(calls).toBe(2);

    const delays: number[] = [];
    const capped = createClient({
      plugins: [
        retry({
          retries: 1,
          retryAfterCap: 5,
          onRetry: (info) => delays.push(info.delay)
        })
      ],
      transport: async () => new Response('x', { status: 503, headers: { 'retry-after': '120' } })
    });
    await expect(capped.get('https://api.example.com/y')).rejects.toThrow();
    expect(delays).toEqual([5]);
  });
});

describe('cache', () => {
  it('does not cache authenticated requests, Vary: * responses, or bypassed requests', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ storage: new MemoryCacheStorage() })],
      transport: async (req) => {
        calls++;
        return new Response(`r${calls}`, {
          headers: req.url.endsWith('/vary') ? { vary: '*' } : {}
        });
      }
    });
    const auth = { headers: { authorization: 'Bearer a' } };
    await client.get('https://api.example.com/me', auth);
    await client.get('https://api.example.com/me', auth);
    expect(calls).toBe(2);

    await client.get('https://api.example.com/vary');
    await client.get('https://api.example.com/vary');
    expect(calls).toBe(4);

    await client.get('https://api.example.com/public');
    await client.get('https://api.example.com/public');
    expect(calls).toBe(5);
    await client.get('https://api.example.com/public', { cache: false });
    expect(calls).toBe(6);
  });

  it('stores Vary variants separately', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache()],
      transport: async (req) =>
        new Response(`${req.headers.get('accept-language')}-${++calls}`, {
          headers: { vary: 'Accept-Language' }
        })
    });
    const en = { headers: { 'accept-language': 'en' } };
    const de = { headers: { 'accept-language': 'de' } };
    await client.get('https://api.example.com/v', en);
    expect((await client.get('https://api.example.com/v', de)).data).toBe('de-2');
    expect((await client.get('https://api.example.com/v', en)).data).toBe('en-1');
    expect((await client.get('https://api.example.com/v', de)).data).toBe('de-2');
  });

  it('cacheWithSWR revalidates through the client transport, not global fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR({ ttl: 1, staleTtl: 60000 })],
      transport: async () => new Response(`v${++calls}`)
    });
    await client.get('https://api.example.com/s');
    await new Promise((r) => setTimeout(r, 5));
    const stale = await client.get('https://api.example.com/s');
    expect(stale.data).toBe('v1');
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('rate limit & circuit breaker typed errors', () => {
  it('rateLimit throws RateLimitError (fixed and sliding window)', async () => {
    for (const algorithm of ['fixed-window', 'sliding-window'] as const) {
      const client = createClient({
        plugins: [rateLimit({ requests: 1, window: 1000, algorithm })],
        transport: async () => new Response('ok')
      });
      await client.get('https://api.example.com/r');
      const err = await client.get('https://api.example.com/r').catch((e) => e);
      expect(err).toBeInstanceOf(RateLimitError);
      expect(err.retryAfter).toBeGreaterThan(0);
      expect(err.limit).toBe(1);
    }
  });

  it('sliding window does not allow a burst at the window boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const client = createClient({
      plugins: [rateLimit({ requests: 2, window: 1000, algorithm: 'sliding-window' })],
      transport: async () => new Response('ok')
    });
    vi.setSystemTime(900);
    await client.get('https://api.example.com/s');
    await client.get('https://api.example.com/s');
    vi.setSystemTime(1100);
    await expect(client.get('https://api.example.com/s')).rejects.toBeInstanceOf(RateLimitError);
    vi.setSystemTime(1950);
    await client.get('https://api.example.com/s');
  });

  it('circuitBreaker throws CircuitBreakerError when open', async () => {
    const client = createClient({
      plugins: [circuitBreaker({ failureThreshold: 1, window: 1000, resetTimeout: 1000 })],
      transport: async () => {
        throw new Error('down');
      }
    });
    await expect(client.get('https://api.example.com/c')).rejects.toThrow('down');
    const err = await client.get('https://api.example.com/c').catch((e) => e);
    expect(err).toBeInstanceOf(CircuitBreakerError);
    expect(err.state).toBe('open');
  });
});

describe('metrics, progress, xsrf', () => {
  it('metrics reports the retry count', async () => {
    const collected: Metrics[] = [];
    let calls = 0;
    const client = createClient({
      plugins: [
        metrics({ onMetrics: (m) => collected.push(m) }),
        retry({ retries: 2, minDelay: 1, maxDelay: 1 })
      ],
      transport: async () => new Response('x', { status: ++calls < 3 ? 503 : 200 })
    });
    await client.get('https://api.example.com/m');
    expect(collected[0].retries).toBe(2);
  });

  it('progress plugin receives RequestOptions.onDownloadProgress with per-request state', async () => {
    const events: number[] = [];
    const client = createClient({
      plugins: [progress({ debounceInterval: 10000 })],
      transport: async () =>
        new Response('0123456789', { headers: { 'content-length': '10' } })
    });
    const res = await client.get('https://api.example.com/p', {
      onDownloadProgress: (e) => events.push(e.loaded)
    });
    expect(res.data).toBe('0123456789');
    // first chunk + final event, even with a huge debounce interval
    expect(events[events.length - 1]).toBe(10);

    const second: number[] = [];
    await client.get('https://api.example.com/p', { onDownloadProgress: (e) => second.push(e.loaded) });
    expect(second.length).toBeGreaterThan(0);
  });

  it('xsrf reads the token from document.cookie, sets the header, and never touches responses', async () => {
    (globalThis as any).document = { cookie: 'other=1; XSRF-TOKEN=tok%3D1' };
    (globalThis as any).location = { origin: 'https://app.example.com' };
    const seen: Request[] = [];
    const client = createClient({
      plugins: [xsrf()],
      transport: async (req) => {
        seen.push(req);
        return new Response('ok');
      }
    });
    const res = await client.post('https://app.example.com/api', { a: 1 });
    expect(seen[0].headers.get('x-xsrf-token')).toBe('tok=1');
    expect(res.headers['set-cookie']).toBeUndefined();

    await client.post('https://evil.example.org/api', { a: 1 });
    expect(seen[1].headers.has('x-xsrf-token')).toBe(false);

    await client.post('https://app.example.com/api', {}, { xsrfHeaderName: 'X-CSRF' });
    expect(seen[2].headers.get('x-csrf')).toBe('tok=1');
  });
});

describe('1.7.0 plugin audit regressions', () => {
  it('cache respects comma-separated Vary: * and does not confuse s-maxage with max-age', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        calls++;
        if (req.url.endsWith('/vary-list')) {
          return new Response(`v${calls}`, { headers: { vary: 'Accept-Encoding, *' } });
        }
        return new Response(`m${calls}`, {
          headers: { 'cache-control': 's-maxage=0, max-age=60' }
        });
      }
    });

    await client.get('https://api.example.com/vary-list');
    await client.get('https://api.example.com/vary-list');
    expect(calls).toBe(2);

    await client.get('https://api.example.com/smaxage');
    await client.get('https://api.example.com/smaxage');
    expect(calls).toBe(3);
  });

  it('retry matches methods case-insensitively and cancels unused template body streams', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 1, minDelay: 1, maxDelay: 1, methods: ['post' as any] })],
      transport: async (req) => {
        calls++;
        await req.text();
        return new Response('x', { status: calls === 1 ? 503 : 200 });
      }
    });
    const res = await client.post('https://api.example.com/p', { ok: true });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  it('timeout does not trigger unhandledRejection when next() rejects after timeout wins', async () => {
    const { timeout } = await import('../timeout');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const client = createClient({
        plugins: [timeout({ timeout: 10 })],
        transport: () =>
          new Promise((_resolve, reject) => {
            setTimeout(() => reject(new Error('late failure')), 30);
          })
      });
      await expect(client.get('https://api.example.com/slow')).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 60));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('proxy bypass enforces dot boundary for *.example.com patterns', async () => {
    const { proxy } = await import('../proxy');
    const seen: unknown[] = [];
    const client = createClient({
      plugins: [
        proxy({ proxy: { host: 'proxy.local', port: 8080 }, bypass: ['*.example.com'] }),
        async (ctx, next) => {
          seen.push(ctx.state.proxy);
          await next();
        }
      ],
      transport: async () => new Response('ok')
    });
    await client.get('https://sub.example.com/a');
    await client.get('https://evil-example.com/b');
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toEqual({ host: 'proxy.local', port: 8080 });
  });
});
