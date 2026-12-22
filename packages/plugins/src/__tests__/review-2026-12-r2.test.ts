import { describe, it, expect } from 'vitest';
import { createClient, isAbortError } from '@advanced-client-fetch/core';
import { dedupe, retry, cache } from '../index';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) }
  });

/** Transport that resolves after `ms` unless the request signal aborts first */
const slow = (ms: number, onAbort?: () => void) => (req: Request) =>
  new Promise<Response>((resolve, reject) => {
    const t = setTimeout(() => resolve(json({ ok: true })), ms);
    req.signal.addEventListener('abort', () => {
      clearTimeout(t);
      onAbort?.();
      reject(req.signal.reason ?? new DOMException('aborted', 'AbortError'));
    });
  });

const withTimeout = <T>(p: Promise<T>, ms = 1000) =>
  Promise.race([p, new Promise<'HANG'>((r) => setTimeout(() => r('HANG'), ms))]);

describe('dedupe (second review pass)', () => {
  it('retry() outside dedupe() does not hang on a retryable status (preset order)', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 2, minDelay: 1, maxDelay: 2 }), dedupe()],
      transport: async () => (++calls < 2 ? new Response('busy', { status: 503 }) : json({ v: 1 }))
    });
    const res = await withTimeout(client.get('https://api.test/r'));
    expect(res).not.toBe('HANG');
    expect((res as any).data).toEqual({ v: 1 });
    expect(calls).toBe(2);
  });

  it("one caller's abort rejects only that caller; others still get the response", async () => {
    let transportAborted = false;
    const client = createClient({ plugins: [dedupe()], transport: slow(40, () => (transportAborted = true)) });
    const leader = new AbortController();
    const a = client.get('https://api.test/x', { signal: leader.signal });
    const b = client.get('https://api.test/x');
    setTimeout(() => leader.abort(), 5);
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe('rejected');
    expect(isAbortError((ra as PromiseRejectedResult).reason)).toBe(true);
    expect(rb.status).toBe('fulfilled');
    expect((rb as PromiseFulfilledResult<any>).value.data).toEqual({ ok: true });
    expect(transportAborted).toBe(false);
  });

  it("a short timeout on the leader does not fail a follower without timeout", async () => {
    const client = createClient({ plugins: [dedupe()], transport: slow(40) });
    const a = client.get('https://api.test/t', { timeout: 10 });
    const b = client.get('https://api.test/t');
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe('rejected');
    expect(rb.status).toBe('fulfilled');
  });

  it('an aborted follower rejects promptly and the leader is unaffected', async () => {
    const client = createClient({ plugins: [dedupe()], transport: slow(80) });
    const a = client.get('https://api.test/f');
    const follower = new AbortController();
    const b = client.get('https://api.test/f', { signal: follower.signal });
    const started = Date.now();
    setTimeout(() => follower.abort(), 5);
    await expect(b).rejects.toSatisfy(isAbortError);
    expect(Date.now() - started).toBeLessThan(60);
    await expect(a).resolves.toMatchObject({ data: { ok: true } });
  });

  it('the shared request is aborted once every caller aborted', async () => {
    let transportAborted = false;
    const client = createClient({ plugins: [dedupe()], transport: slow(100, () => (transportAborted = true)) });
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p = Promise.allSettled([
      client.get('https://api.test/all', { signal: c1.signal }),
      client.get('https://api.test/all', { signal: c2.signal })
    ]);
    setTimeout(() => {
      c1.abort();
      c2.abort();
    }, 5);
    const results = await p;
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    expect(transportAborted).toBe(true);
  });

  it('a single caller gets the original response (no unread tee branch) and SSE is never shared', async () => {
    let seen: Response | undefined;
    const client = createClient({
      plugins: [dedupe()],
      transport: async () => {
        seen = json({ a: 1 });
        // A single caller must read the original body: cloning would leave an unread tee branch
        seen.clone = () => {
          throw new Error('cloned');
        };
        return seen;
      }
    });
    const res = await client.get<Response>('https://api.test/one', { responseType: 'document' });
    expect(await res.data.json()).toEqual({ a: 1 });
    expect(seen!.bodyUsed).toBe(true);

    let calls = 0;
    const sse = createClient({
      plugins: [dedupe()],
      transport: async () => {
        calls++;
        return new Response('data: x\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
    });
    const read = async () => {
      const out: string[] = [];
      for await (const ev of sse.sse('https://api.test/sse')) out.push(ev.data);
      return out;
    };
    const [x, y] = await Promise.all([read(), read()]);
    expect(x).toEqual(['x']);
    expect(y).toEqual(['x']);
    expect(calls).toBe(2);
  });

  it('cache + retry + dedupe preset-like stack still works', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 1, minDelay: 1, maxDelay: 1 }), cache(), dedupe()],
      transport: async () => (++calls === 1 ? new Response('x', { status: 503 }) : json({ v: calls }))
    });
    const res = await withTimeout(client.get('https://api.test/c'));
    expect((res as any).data).toEqual({ v: 2 });
  });
});

import { timeout as timeoutPlugin } from '../index';

describe('stream abort with timeout plugins (second review pass)', () => {
  const endless = (state: { aborted: boolean }) => async (req: Request) => {
    req.signal.addEventListener('abort', () => (state.aborted = true));
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(c) {
          await new Promise((r) => setTimeout(r, 5));
          if (req.signal.aborted) {
            c.error(req.signal.reason);
            return;
          }
          c.enqueue(new Uint8Array([1]));
        }
      })
    );
  };

  for (const [label, plugin] of [
    ['timeout()', () => timeoutPlugin({ timeout: 5000 })],
    ['retry({ timeoutPerAttempt })', () => retry({ timeoutPerAttempt: 5000 })],
    ['retry({ totalTimeout })', () => retry({ totalTimeout: 5000 })]
  ] as const) {
    it(`B6: aborting after the headers still cancels the download with ${label}`, async () => {
      const state = { aborted: false };
      const client = createClient({ plugins: [plugin()], transport: endless(state) });
      const ac = new AbortController();
      const res = await client.get('https://api.test/s', { responseType: 'stream', signal: ac.signal });
      const reader = (res.data as ReadableStream<Uint8Array>).getReader();
      await reader.read();
      ac.abort();
      await expect(
        (async () => {
          for (;;) {
            const { done } = await reader.read();
            if (done) return 'done';
          }
        })()
      ).rejects.toBeDefined();
      expect(state.aborted).toBe(true);
    });
  }
});

import { circuitBreaker, cacheWithSWR } from '../index';
import { CircuitBreakerError } from '@advanced-client-fetch/core';

describe('circuitBreaker (second review pass)', () => {
  it('B7: opens under a burst of concurrent failures', async () => {
    let calls = 0;
    const states: string[] = [];
    const client = createClient({
      plugins: [
        circuitBreaker({
          failureThreshold: 3,
          window: 10_000,
          resetTimeout: 10_000,
          onStateChange: (_k, s) => states.push(s)
        })
      ],
      transport: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 5));
        return new Response('down', { status: 503 });
      }
    });
    await Promise.allSettled(Array.from({ length: 20 }, () => client.get('https://api.test/x')));
    expect(states).toContain('open');
    await expect(client.get('https://api.test/x')).rejects.toBeInstanceOf(CircuitBreakerError);
    expect(calls).toBe(20);
  });
});

import { cacheWithCustomTTL, rateLimit, MemoryDedupeStorage } from '../index';
import { RateLimitError } from '@advanced-client-fetch/core';

describe('cache (second review pass)', () => {
  it('B8: SWR revalidation never touches the foreground context', async () => {
    let version = 0;
    const client = createClient({
      plugins: [
        async (_ctx, next) => {
          await next();
          await new Promise((r) => setTimeout(r, 5));
        },
        cacheWithSWR({ ttl: 1, staleTtl: 10_000 })
      ],
      transport: async () => {
        version++;
        if (version > 1) await new Promise((r) => setTimeout(r, 30));
        return new Response(`v${version}`, { headers: { 'content-type': 'text/plain' } });
      }
    });
    expect((await client.get('https://api.test/swr')).data).toBe('v1');
    await new Promise((r) => setTimeout(r, 5));
    const stale = await client.get('https://api.test/swr');
    expect(stale.data).toBe('v1');
    await new Promise((r) => setTimeout(r, 60));
    expect(version).toBe(2);
  });

  it('B33: a successful write invalidates cached GETs of the same URL', async () => {
    const items = ['a'];
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        if (req.method === 'POST') {
          items.push('b');
          return new Response(null, { status: 201 });
        }
        return json(items);
      }
    });
    expect((await client.get('https://api.test/todos')).data).toEqual(['a']);
    await client.post('https://api.test/todos', { t: 'b' });
    expect((await client.get('https://api.test/todos')).data).toEqual(['a', 'b']);
  });

  it('B33: requireCacheHeaders only stores responses with explicit freshness', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ requireCacheHeaders: true })],
      transport: async (req) => {
        calls++;
        return req.url.endsWith('/fresh')
          ? json({ n: calls }, { headers: { 'cache-control': 'max-age=60' } })
          : json({ n: calls });
      }
    });
    await client.get('https://api.test/plain');
    await client.get('https://api.test/plain');
    expect(calls).toBe(2);
    await client.get('https://api.test/fresh');
    await client.get('https://api.test/fresh');
    expect(calls).toBe(3);
  });

  it('B36: Set-Cookie responses are not stored; request no-store/no-cache skip the cache; POST keys include the body', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        calls++;
        return req.url.endsWith('/login') ? json({ calls }, { headers: { 'set-cookie': 'sid=1' } }) : json({ calls });
      }
    });
    await client.get('https://api.test/login');
    await client.get('https://api.test/login');
    expect(calls).toBe(2);
    await client.get('https://api.test/data');
    await client.get('https://api.test/data', { headers: { 'cache-control': 'no-cache' } });
    expect(calls).toBe(4);
    await client.get('https://api.test/data', { headers: { 'cache-control': 'no-store' } });
    expect(calls).toBe(5);

    const echo = createClient({
      plugins: [cache({ ttl: 60_000, cacheOnlyGET: false })],
      transport: async (req) => json({ got: await req.text() })
    });
    expect((await echo.post('https://api.test/q', 'one', { headers: { 'content-type': 'text/plain' } })).data).toEqual({ got: 'one' });
    expect((await echo.post('https://api.test/q', 'two', { headers: { 'content-type': 'text/plain' } })).data).toEqual({ got: 'two' });
  });

  it('B5: streaming and oversized responses are never stored', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000, maxEntryBytes: 10 })],
      transport: async (req) => {
        calls++;
        if (req.url.endsWith('/big')) return new Response('x'.repeat(100), { headers: { 'content-type': 'text/plain' } });
        return new Response('data: a\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
    });
    await client.get('https://api.test/big');
    await client.get('https://api.test/big');
    expect(calls).toBe(2);
    for await (const _ of client.sse('https://api.test/sse')) void _;
    for await (const _ of client.sse('https://api.test/sse')) void _;
    expect(calls).toBe(4);
  });

  it('B35: cacheWithCustomTTL honours no-store, private and Vary', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithCustomTTL(() => 60_000)],
      transport: async (req) => {
        calls++;
        if (req.url.endsWith('/nostore')) return json({ calls }, { headers: { 'cache-control': 'no-store' } });
        if (req.url.endsWith('/private')) return json({ calls }, { headers: { 'cache-control': 'private' } });
        return json({ lang: req.headers.get('accept-language') }, { headers: { vary: 'Accept-Language' } });
      }
    });
    await client.get('https://api.test/nostore');
    await client.get('https://api.test/nostore');
    await client.get('https://api.test/private');
    await client.get('https://api.test/private');
    expect(calls).toBe(4);
    await client.get('https://api.test/v', { headers: { 'accept-language': 'en' } });
    const tr = await client.get('https://api.test/v', { headers: { 'accept-language': 'tr' } });
    expect(tr.data).toEqual({ lang: 'tr' });
  });

  it('B37: dedupe storage is bounded', async () => {
    const storage = new MemoryDedupeStorage(60_000, 3);
    for (let i = 0; i < 10; i++) await storage.set(`k${i}`, { response: new Response('x'), timestamp: Date.now() });
    expect(storage.stats().totalEntries).toBe(3);
    storage.destroy();
  });
});

describe('rateLimit (second review pass)', () => {
  it('B40: the default key is the origin (query strings do not create new budgets)', async () => {
    const client = createClient({
      plugins: [rateLimit({ requests: 2, window: 60_000 })],
      transport: async () => new Response('ok')
    });
    await client.get('https://api.test/s?q=1');
    await client.get('https://api.test/s?q=2');
    await expect(client.get('https://api.test/s?q=3')).rejects.toBeInstanceOf(RateLimitError);
    await expect(client.get('https://other.test/s')).resolves.toBeDefined();
  });
});

import { metrics, retry } from '../index';

describe('low items (second review pass)', () => {
  it('B39: a throwing metrics sink does not fail the request', async () => {
    const client = createClient({
      plugins: [metrics({ onMetrics: () => { throw new Error('sink down'); } })],
      transport: async () => new Response('ok')
    });
    await expect(client.get('https://api.test/m')).resolves.toMatchObject({ status: 200 });
  });

  it("M2: retryAfterExceedsCap 'stop' returns the 429 instead of waiting", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 3, maxDelay: 50, retryAfterExceedsCap: 'stop' })],
      transport: async () => {
        calls++;
        return new Response('slow down', { status: 429, headers: { 'retry-after': '120' } });
      }
    });
    await expect(client.get('https://api.test/r')).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(1);
  });
});

import { idempotencyKey } from '../index';

describe('idempotencyKey (1.9.0)', () => {
  it('adds one key per logical POST, reused across retries; keeps caller keys; skips GET', async () => {
    const keys: (string | null)[] = [];
    let n = 0;
    const client = createClient({
      plugins: [idempotencyKey(), retry({ retries: 2, minDelay: 1, maxDelay: 2, methods: ['POST'] })],
      transport: async (req) => {
        keys.push(req.headers.get('idempotency-key'));
        return ++n === 1 ? new Response('busy', { status: 503 }) : new Response('ok');
      }
    });
    await client.post('https://api.test/pay', { a: 1 });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    await client.post('https://api.test/pay', {}, { headers: { 'Idempotency-Key': 'mine' } });
    expect(keys.at(-1)).toBe('mine');
    await client.get('https://api.test/pay');
    expect(keys.at(-1)).toBeNull();
  });
});

describe('second pass review fixes (plugins)', () => {
  it('cache() neither delays nor pins raw (document) responses with endless bodies', async () => {
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async () =>
        new Response(
          new ReadableStream({
            async pull(c) {
              await new Promise((r) => setTimeout(r, 50));
              c.enqueue(new TextEncoder().encode('x'));
            }
          }),
          { headers: { 'content-type': 'text/plain' } }
        )
    });
    const started = Date.now();
    const res = await client.get<Response>('https://api.test/endless', { responseType: 'document' });
    expect(Date.now() - started).toBeLessThan(40);
    await res.data.body?.cancel();
  });

  it('cache(): GET then POST invalidates even while the first store is still pending', async () => {
    let v = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => (req.method === 'POST' ? new Response(null, { status: 204 }) : json({ v: ++v }))
    });
    const first = client.get('https://api.test/i');
    await first;
    await client.post('https://api.test/i', {});
    expect((await client.get('https://api.test/i')).data).toEqual({ v: 2 });
  });

  it('dedupe: a fresh request does not join a call aborted by all its callers; aborted callers send nothing', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe()],
      transport: (req) =>
        new Promise<Response>((resolve, reject) => {
          calls++;
          const t = setTimeout(() => resolve(new Response('ok')), 20);
          req.signal.addEventListener('abort', () => { clearTimeout(t); reject(req.signal.reason); }, { once: true });
        })
    });
    const c = new AbortController();
    const p1 = client.get('https://api.test/d', { signal: c.signal });
    await new Promise((r) => setTimeout(r, 1));
    c.abort();
    await expect(p1).rejects.toBeDefined();
    await expect(client.get('https://api.test/d')).resolves.toMatchObject({ status: 200 });

    const before = calls;
    const pre = new AbortController();
    pre.abort();
    await expect(client.get('https://api.test/e', { signal: pre.signal })).rejects.toBeDefined();
    expect(calls).toBe(before);
  });
});

describe('independent review fixes: dedupe body reads (H1)', () => {
  /** Headers arrive, then the body stalls until the request signal aborts. */
  const stallingTransport = (state: { aborted: number; calls: number }) => async (req: Request) => {
    state.calls++;
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        ctrl = c;
        c.enqueue(new TextEncoder().encode('{"a":'));
      }
    });
    req.signal.addEventListener('abort', () => {
      state.aborted++;
      try { ctrl.error(req.signal.reason); } catch { /* closed */ }
    }, { once: true });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  };

  it('client timeout aborts a stalled body read (one caller)', async () => {
    const state = { aborted: 0, calls: 0 };
    const client = createClient({ plugins: [dedupe()], timeout: 100, transport: stallingTransport(state) });
    const started = Date.now();
    await expect(client.get('https://api.test/stall')).rejects.toMatchObject({ name: expect.stringMatching(/Timeout|Abort/) });
    expect(Date.now() - started).toBeLessThan(1000);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.aborted).toBe(1);
  });

  it('caller signal aborts a stalled body read (one caller)', async () => {
    const state = { aborted: 0, calls: 0 };
    const client = createClient({ plugins: [dedupe()], transport: stallingTransport(state) });
    const c = new AbortController();
    setTimeout(() => c.abort(), 50);
    await expect(client.get('https://api.test/stall', { signal: c.signal })).rejects.toBeDefined();
    await new Promise((r) => setTimeout(r, 10));
    expect(state.aborted).toBe(1);
  });

  it('several callers: each timeout/abort rejects only its caller; the shared call is aborted after the last', async () => {
    const state = { aborted: 0, calls: 0 };
    const client = createClient({ plugins: [dedupe()], transport: stallingTransport(state) });
    const a = new AbortController();
    const b = new AbortController();
    const pa = client.get('https://api.test/stall', { signal: a.signal }).catch((e) => e);
    const pb = client.get('https://api.test/stall', { signal: b.signal }).catch((e) => e);
    const pc = client.get('https://api.test/stall', { timeout: 120 }).catch((e) => e);
    setTimeout(() => a.abort(), 30);
    await expect(pa).resolves.toBeInstanceOf(Error);
    expect(state.aborted).toBe(0);
    await expect(pc).resolves.toBeInstanceOf(Error);
    expect(state.aborted).toBe(0);
    b.abort();
    await expect(pb).resolves.toBeInstanceOf(Error);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.calls).toBe(1);
    expect(state.aborted).toBe(1);
  });

  it('a caller without a signal keeps its body when another caller aborts', async () => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const client = createClient({
      plugins: [dedupe()],
      transport: async () =>
        new Response(new ReadableStream({ start(c) { ctrl = c; c.enqueue(new TextEncoder().encode('{"a":')); } }), {
          headers: { 'content-type': 'application/json' }
        })
    });
    const a = new AbortController();
    const pa = client.get('https://api.test/s2', { signal: a.signal }).catch((e) => e);
    const pb = client.get('https://api.test/s2');
    await new Promise((r) => setTimeout(r, 20));
    a.abort();
    await pa;
    ctrl.enqueue(new TextEncoder().encode('1}'));
    ctrl.close();
    expect((await pb).data).toEqual({ a: 1 });
  });
});

describe('independent review fixes: cache (M1/M2/L2)', () => {
  it('M1: a lookup waits for another request\'s slow body copy at most briefly and never past its own timeout', async () => {
    let n = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async () => {
        n++;
        if (n === 1) {
          // first response: body trickles for 2.5 s
          let i = 0;
          return new Response(
            new ReadableStream({
              async pull(c) {
                await new Promise((r) => setTimeout(r, 250));
                if (i++ < 10) c.enqueue(new TextEncoder().encode('x'));
                else c.close();
              }
            }),
            { headers: { 'content-type': 'text/plain' } }
          );
        }
        return new Response('fresh', { headers: { 'content-type': 'text/plain' } });
      }
    });
    const first = client.get('https://api.test/slow');
    await new Promise((r) => setTimeout(r, 300));
    const started = Date.now();
    const second = await client.get('https://api.test/slow', { timeout: 200 }).catch((e) => e);
    expect(Date.now() - started).toBeLessThan(1200);
    void second;
    const third = Date.now();
    await client.get('https://api.test/slow').catch(() => {});
    expect(Date.now() - third).toBeLessThan(1500);
    await first;
  }, 10_000);

  it('M2: unsafe methods invalidate cached GETs with cacheOnlyGET: false too', async () => {
    let v = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000, cacheOnlyGET: false })],
      transport: async (req) => (req.method === 'POST' ? new Response(null, { status: 204 }) : json({ v: ++v }))
    });
    await client.get('https://api.test/m2');
    await new Promise((r) => setTimeout(r, 5));
    expect((await client.get('https://api.test/m2')).data).toEqual({ v: 1 });
    await client.post('https://api.test/m2', { x: 1 });
    expect((await client.get('https://api.test/m2')).data).toEqual({ v: 2 });
  });

  it('L2: a hanging SWR revalidation is abandoned at revalidateTimeout and retried later', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR({ ttl: 1, staleTtl: 60_000, revalidateTimeout: 50 })],
      transport: (req) => {
        calls++;
        if (calls === 2) {
          return new Promise<Response>((_, reject) =>
            req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })
          );
        }
        return Promise.resolve(json({ calls }));
      }
    });
    await client.get('https://api.test/swr2');
    await new Promise((r) => setTimeout(r, 10));
    await client.get('https://api.test/swr2'); // stale -> revalidation #1 hangs
    await new Promise((r) => setTimeout(r, 120));
    await client.get('https://api.test/swr2'); // stale -> revalidation #2 starts
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(3);
  });
});

describe('second review fixes: cache generations', () => {
  it('a GET whose request started before a POST never stores pre-POST data', async () => {
    let version = 1;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        if (req.method === 'POST') {
          version = 2;
          return new Response(null, { status: 204 });
        }
        const v = version;
        await new Promise((r) => setTimeout(r, 50)); // headers arrive after the POST
        return json({ v });
      }
    });
    const slowGet = client.get('https://api.test/g');
    await new Promise((r) => setTimeout(r, 10));
    await client.post('https://api.test/g', {});
    expect((await slowGet).data).toEqual({ v: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect((await client.get('https://api.test/g')).data).toEqual({ v: 2 });
  });

  it('a POST during a slow background copy drops that copy', async () => {
    let v = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        if (req.method === 'POST') return new Response(null, { status: 204 });
        v++;
        if (v === 1) {
          let i = 0;
          return new Response(
            new ReadableStream({
              async pull(c) {
                await new Promise((r) => setTimeout(r, 20));
                if (i++ < 3) c.enqueue(new TextEncoder().encode(`"v${v}"`.slice(i - 1, i)));
                else c.close();
              }
            }),
            { headers: { 'content-type': 'text/plain' } }
          );
        }
        return new Response(`fresh${v}`, { headers: { 'content-type': 'text/plain' } });
      }
    });
    const first = client.get('https://api.test/c'); // body copy still running
    await new Promise((r) => setTimeout(r, 15));
    await client.post('https://api.test/c', {});
    await first;
    await new Promise((r) => setTimeout(r, 100)); // copy finishes after the POST
    expect((await client.get('https://api.test/c')).data).toBe('fresh2');
  });
});


describe('second review fixes: timeout() covers buffered bodies (p9)', () => {
  const stallingBody = (req: Request) => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { ctrl = c; c.enqueue(new TextEncoder().encode('{"a":')); } });
    req.signal.addEventListener('abort', () => ctrl.error(req.signal.reason), { once: true });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  };

  it('a stalled JSON body times out', async () => {
    const client = createClient({ plugins: [timeoutPlugin({ timeout: 50 })], transport: async (req) => stallingBody(req) });
    const started = Date.now();
    const err = await client.get('https://api.test/t').catch((e) => e);
    expect(err.name).toBe('TimeoutError');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('streamed responses are not cut after the headers', async () => {
    const client = createClient({
      plugins: [timeoutPlugin({ timeout: 30 })],
      transport: async () =>
        new Response(
          new ReadableStream({
            async start(c) {
              await new Promise((r) => setTimeout(r, 80));
              c.enqueue(new TextEncoder().encode('data: late\n\n'));
              c.close();
            }
          }),
          { headers: { 'content-type': 'text/event-stream' } }
        )
    });
    const events: string[] = [];
    for await (const ev of client.sse('https://api.test/s')) events.push(ev.data);
    expect(events).toEqual(['late']);
  });
});
