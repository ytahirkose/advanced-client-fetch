import { describe, it, expect } from 'vitest';
import { createClient } from '@advanced-client-fetch/core';
import { cache, cacheWithSWR, dedupe, retry } from '../index';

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

describe('round 3: retry timeouts bound buffered body reads', () => {
  for (const opts of [{ totalTimeout: 80 }, { timeoutPerAttempt: 80, retries: 0 }]) {
    it(`retry(${JSON.stringify(opts)}) rejects a stalled JSON body`, async () => {
      const c = createClient({ transport: async (req) => stalled(req), plugins: [retry(opts)] });
      const result = await Promise.race([
        c.get('https://x.test/a').then(
          () => 'resolved',
          (e: Error) => e.name
        ),
        new Promise((r) => setTimeout(() => r('hang'), 1500))
      ]);
      expect(result).toBe('TimeoutError');
    });
  }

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
