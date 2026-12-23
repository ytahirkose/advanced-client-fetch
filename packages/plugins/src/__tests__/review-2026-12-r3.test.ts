import { describe, it, expect } from 'vitest';
import { createClient } from '@advanced-client-fetch/core';
import { cache, cacheWithSWR, dedupe, retry, MemoryCacheStorage, MemoryDedupeStorage } from '../index';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers } });
/**
 * Requests are kept alive like a real fetch keeps its request while the body streams (undici links
 * `Request.signal` to its source through a WeakRef, so a collected Request stops following it).
 */
const held: Request[] = [];
/** 200 OK whose JSON body never ends (errors when the request is aborted) */
const stalled = (req: Request) =>
  held.push(req) &&
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"v":'));
        // like fetch: an already-aborted request fails at once
        if (req.signal.aborted) {
          c.error(req.signal.reason);
          return;
        }
        req.signal.addEventListener('abort', () => {
          try {
            c.error(req.signal.reason);
          } catch {
            // already closed
          }
        });
      }
    }),
    { headers: { 'content-type': 'application/json' } }
  );

describe('round 3: cache freshness from Expires', () => {
  it('never stores an already-expired or invalid Expires and uses a future one as TTL', async () => {
    for (const expires of ['Thu, 01 Jan 1970 00:00:00 GMT', '0', 'garbage']) {
      let n = 0;
      const c = createClient({
        transport: async () => json({ n: ++n }, { expires }),
        plugins: [cache({ requireCacheHeaders: true })]
      });
      await c.get('https://x.test/a');
      await tick();
      const b = await c.get('https://x.test/a');
      expect(b.data.n, expires).toBe(2);
    }
    let n = 0;
    const date = new Date();
    const c = createClient({
      transport: async () =>
        json({ n: ++n }, { date: date.toUTCString(), expires: new Date(date.getTime() + 60_000).toUTCString() }),
      plugins: [cache({ requireCacheHeaders: true })]
    });
    await c.get('https://x.test/b');
    await tick();
    expect((await c.get('https://x.test/b')).data.n).toBe(1);
  });
});

describe('round 3: caches treat API-key headers as credentials', () => {
  for (const [name, make] of [
    ['cache', () => cache()],
    ['cacheWithSWR', () => cacheWithSWR()]
  ] as const) {
    it(`${name} never shares a response between different X-API-Key callers`, async () => {
      const c = createClient({
        transport: async (req) => json({ tenant: req.headers.get('x-api-key') }),
        plugins: [make()]
      });
      await c.get('https://api.test/me', { headers: { 'x-api-key': 'A' } });
      await tick();
      const b = await c.get('https://api.test/me', { headers: { 'x-api-key': 'B' } });
      expect(b.data.tenant).toBe('B');
    });
  }
});

describe('round 3: dedupe({ maxAge }) stores only complete bodies', () => {
  it('a body read that timed out is not replayed to later callers', async () => {
    let calls = 0;
    const c = createClient({
      transport: async (req) => (++calls === 1 ? stalled(req) : json({ v: 2 })),
      plugins: [dedupe({ maxAge: 60_000 })]
    });
    await expect(c.get('https://x.test/a', { timeout: 50 })).rejects.toMatchObject({ name: 'TimeoutError' });
    const second = await c.get('https://x.test/a');
    expect(second.data).toEqual({ v: 2 });
    await tick();
    const third = await c.get('https://x.test/a');
    expect(third.data).toEqual({ v: 2 });
    expect(calls).toBe(2);
  });

  it('bodies above maxEntryBytes are not kept', async () => {
    let calls = 0;
    const c = createClient({
      transport: async () => {
        calls++;
        return new Response('x'.repeat(2048));
      },
      plugins: [dedupe({ maxAge: 60_000, maxEntryBytes: 1024 })]
    });
    await c.get('https://x.test/big', { responseType: 'text' });
    await tick();
    await c.get('https://x.test/big', { responseType: 'text' });
    expect(calls).toBe(2);
  });
});

/** 200 OK JSON body that ends after `ms` (or errors on abort) */
const slowBody = (ms: number) => (req: Request) =>
  held.push(req) &&
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"a":'));
        const t = setTimeout(() => {
          c.enqueue(new TextEncoder().encode('1}'));
          c.close();
        }, ms);
        req.signal.addEventListener('abort', () => {
          clearTimeout(t);
          try {
            c.error(req.signal.reason);
          } catch {
            // closed
          }
        });
      }
    }),
    { headers: { 'content-type': 'application/json' } }
  );

describe('round 3: retry totalTimeout bounds buffered body reads', () => {
  it('retry({ totalTimeout }) rejects a stalled JSON body', async () => {
    const c = createClient({ transport: async (req) => stalled(req), plugins: [retry({ totalTimeout: 80 })] });
    const result = await Promise.race([
      c.get('https://x.test/a').then(
        () => 'resolved',
        (e: Error) => e.name
      ),
      new Promise((r) => setTimeout(() => r('hang'), 1500))
    ]);
    expect(result).toBe('TimeoutError');
  });

  it('timeoutPerAttempt ends with the headers: a healthy body slower than one attempt still succeeds', async () => {
    // reviewer scenario: client timeout 400 ms, attempts of 100 ms, body ends after 150 ms
    const c = createClient({
      timeout: 400,
      transport: async (req) => slowBody(150)(req),
      plugins: [retry({ timeoutPerAttempt: 100, retries: 2 })]
    });
    const res = await c.get('https://x.test/slow');
    expect(res.data).toEqual({ a: 1 });
  });

  it('the body only gets what is left of totalTimeout', async () => {
    const c = createClient({
      transport: async (req) => slowBody(150)(req),
      plugins: [retry({ totalTimeout: 1000, timeoutPerAttempt: 100 })]
    });
    expect((await c.get('https://x.test/slow')).data).toEqual({ a: 1 });
    const tight = createClient({ transport: async (req) => slowBody(300)(req), plugins: [retry({ totalTimeout: 100 })] });
    await expect(tight.get('https://x.test/slow')).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('still leaves streamed responses open after the headers', async () => {
    const c = createClient({ transport: async (req) => stalled(req), plugins: [retry({ totalTimeout: 50 })] });
    const res = await c.get('https://x.test/s', { responseType: 'stream' });
    await tick(120);
    const reader = (res.data as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
  });
});

describe('round 3 (review): credential headers in dedupe() and cache()', () => {
  const tenantTransport = (header: string) => async (req: Request) => {
    await tick(30);
    return json({ t: req.headers.get(header) });
  };
  for (const header of [
    'authorization',
    'x-api-key',
    'api-key',
    'x-auth-token',
    'x-access-token',
    'x-goog-api-key',
    'private-token',
    'x-amz-security-token',
    'proxy-authorization',
    'cookie'
  ]) {
    it(`dedupe() never merges callers with different ${header}`, async () => {
      const c = createClient({ transport: tenantTransport(header), plugins: [dedupe({ maxAge: 60_000 })] });
      const [, b] = await Promise.all([
        c.get('https://api.test/me', { headers: { [header]: 'A' } }),
        c.get('https://api.test/me', { headers: { [header]: 'B' } })
      ]);
      expect(b.data.t).toBe('B');
      await tick();
      const later = await c.get('https://api.test/me', { headers: { [header]: 'C' } });
      expect(later.data.t).toBe('C');
    });
  }

  it("dedupe() and cache() honour the client's sensitiveHeaders and the plugin option", async () => {
    for (const make of [() => dedupe({ maxAge: 60_000 }), () => cache(), () => cacheWithSWR()]) {
      const c = createClient({
        sensitiveHeaders: ['X-Tenant-Token'],
        transport: tenantTransport('x-tenant-token'),
        plugins: [make()]
      });
      await c.get('https://api.test/me', { headers: { 'x-tenant-token': 'A' } });
      await tick();
      expect((await c.get('https://api.test/me', { headers: { 'x-tenant-token': 'B' } })).data.t).toBe('B');
    }
    for (const make of [() => dedupe({ maxAge: 60_000, sensitiveHeaders: ['x-org'] }), () => cache({ sensitiveHeaders: ['x-org'] })]) {
      const c = createClient({ transport: tenantTransport('x-org'), plugins: [make()] });
      await c.get('https://api.test/me', { headers: { 'x-org': 'A' } });
      await tick();
      expect((await c.get('https://api.test/me', { headers: { 'x-org': 'B' } })).data.t).toBe('B');
    }
  });

  it('dedupe keys never contain credential values in clear', async () => {
    const keys: string[] = [];
    const c = createClient({
      sensitiveHeaders: ['x-tenant-token'],
      transport: tenantTransport('x-tenant-token'),
      plugins: [dedupe({ maxAge: 60_000, onDedupe: (k) => keys.push(k) })]
    });
    const headers = { 'x-tenant-token': 'super-secret-value', authorization: 'Bearer top-secret' };
    await Promise.all([c.get('https://api.test/me', { headers }), c.get('https://api.test/me', { headers })]);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k).not.toContain('super-secret');
      expect(k).not.toContain('top-secret');
    }
  });
});

describe('round 3 (review): strict Expires', () => {
  it('treats non-HTTP-date Expires values as already expired', async () => {
    for (const expires of ['2030', 'x 2030', '1', '-1', 'Wed, 21 Oct 2099']) {
      for (const requireCacheHeaders of [false, true]) {
        let n = 0;
        const c = createClient({
          transport: async () => json({ n: ++n }, { expires }),
          plugins: [cache({ requireCacheHeaders })]
        });
        await c.get('https://x.test/a');
        await tick();
        expect((await c.get('https://x.test/a')).data.n, `${expires} ${requireCacheHeaders}`).toBe(2);
      }
    }
    // valid HTTP-dates (IMF-fixdate, lower case / UTC tolerated) in the future are cached
    for (const expires of [
      new Date(Date.now() + 60_000).toUTCString(),
      new Date(Date.now() + 60_000).toUTCString().toLowerCase(),
      new Date(Date.now() + 60_000).toUTCString().replace('GMT', 'UTC')
    ]) {
      let n = 0;
      const c = createClient({ transport: async () => json({ n: ++n }, { expires }), plugins: [cache({ requireCacheHeaders: true })] });
      await c.get('https://x.test/a');
      await tick();
      expect((await c.get('https://x.test/a')).data.n, expires).toBe(1);
    }
  });
});

describe('round 3 (review): total byte budget of the memory stores', () => {
  it('MemoryCacheStorage evicts least recently used entries past maxTotalBytes', async () => {
    const storage = new MemoryCacheStorage(1000, 2500);
    let calls = 0;
    const c = createClient({
      transport: async () => {
        calls++;
        return new Response('x'.repeat(1000), { headers: { 'cache-control': 'max-age=60' } });
      },
      plugins: [cache({ storage })]
    });
    for (const p of ['a', 'b', 'c']) {
      await c.get(`https://x.test/${p}`, { responseType: 'text' });
      await tick();
    }
    expect(storage.byteSize).toBeLessThanOrEqual(2500);
    expect(calls).toBe(3);
    await c.get('https://x.test/a', { responseType: 'text' }); // evicted (oldest)
    await c.get('https://x.test/c', { responseType: 'text' }); // still cached
    expect(calls).toBe(4);
  });

  it('cache({ maxTotalBytes }) and dedupe({ maxTotalBytes }) bound their default storage', async () => {
    let calls = 0;
    const transport = async () => {
      calls++;
      return new Response('y'.repeat(2048), { headers: { 'cache-control': 'max-age=60' } });
    };
    const c = createClient({ transport, plugins: [cache({ maxTotalBytes: 1024 })] });
    await c.get('https://x.test/big', { responseType: 'text' });
    await tick();
    await c.get('https://x.test/big', { responseType: 'text' });
    expect(calls).toBe(2);

    calls = 0;
    const storage = new MemoryDedupeStorage(60_000, 1000, 3000);
    const d = createClient({ transport, plugins: [dedupe({ maxAge: 60_000, storage })] });
    for (const p of ['a', 'b']) {
      await d.get(`https://x.test/${p}`, { responseType: 'text' });
      await tick();
    }
    expect(storage.byteSize).toBeLessThanOrEqual(3000);
    await d.get('https://x.test/b', { responseType: 'text' });
    await d.get('https://x.test/a', { responseType: 'text' });
    expect(calls).toBe(3);

    calls = 0;
    const d2 = createClient({ transport, plugins: [dedupe({ maxAge: 60_000, maxTotalBytes: 1024 })] });
    await d2.get('https://x.test/z', { responseType: 'text' });
    await tick();
    await d2.get('https://x.test/z', { responseType: 'text' });
    expect(calls).toBe(2);
  });
});
