import { describe, it, expect } from 'vitest';
import { createClient, type Middleware } from '@advanced-client-fetch/core';
import { cache, cacheWithSWR, dedupe, MemoryCacheStorage, MemoryDedupeStorage } from '../index';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** A fetched-looking response: `url` / `redirected` as `fetch()` would set them after a redirect */
function fetched(body: string, init: ResponseInit, url: string, redirected: boolean): Response {
  const res = new Response(body, init);
  Object.defineProperty(res, 'url', { value: url });
  Object.defineProperty(res, 'redirected', { value: redirected });
  return res;
}

describe('round 4: stored responses keep url / redirected', () => {
  const plugins: Array<[string, () => Middleware]> = [
    ['cache()', () => cache()],
    ['cacheWithSWR()', () => cacheWithSWR({ ttl: 60_000 })],
    ['dedupe({ maxAge })', () => dedupe({ maxAge: 60_000 })]
  ];
  for (const [name, make] of plugins) {
    it(`${name}: a hit has the final URL and redirected flag of the stored response`, async () => {
      let calls = 0;
      const seen: Array<{ url: string; redirected: boolean; text: string }> = [];
      const inspect: Middleware = async (ctx, next) => {
        await next();
        const res = ctx.res!;
        seen.push({ url: res.url, redirected: res.redirected, text: await res.clone().text() });
      };
      const c = createClient({
        transport: async () => {
          calls++;
          return fetched('{"v":1}', { headers: { 'cache-control': 'max-age=60', 'content-type': 'application/json' } }, 'https://api.test/final', true);
        },
        plugins: [inspect, make()]
      });
      await c.get('https://api.test/start');
      await tick();
      await c.get('https://api.test/start');
      expect(calls).toBe(1);
      expect(seen[1].text).toBe('{"v":1}');
      expect(seen[1].url).toBe('https://api.test/final');
      expect(seen[1].redirected).toBe(true);
    });
  }

  it('MemoryCacheStorage / MemoryDedupeStorage get() keep url / redirected', async () => {
    const cs = new MemoryCacheStorage();
    await cs.set('k', fetched('x', {}, 'https://api.test/a', true));
    const hit = await cs.get('k');
    expect([hit!.url, hit!.redirected, await hit!.text()]).toEqual(['https://api.test/a', true, 'x']);
    const ds = new MemoryDedupeStorage();
    await ds.set('k', { response: fetched('y', {}, 'https://api.test/b', false), timestamp: Date.now() });
    const entry = await ds.get('k');
    expect([entry!.response.url, entry!.response.redirected, await entry!.response.text()]).toEqual(['https://api.test/b', false, 'y']);
  });
});

describe('round 4: dedupe({ maxAge }) does not replay Set-Cookie or no-store responses', () => {
  for (const [label, headers] of [
    ['Set-Cookie', { 'set-cookie': 'sid=abc; HttpOnly' }],
    ['Cache-Control: no-store', { 'cache-control': 'no-store' }]
  ] as Array<[string, Record<string, string>]>) {
    it(`${label}: later callers get their own response`, async () => {
      let calls = 0;
      const c = createClient({
        transport: async () => new Response(`r${++calls}`, { headers }),
        plugins: [dedupe({ maxAge: 60_000 })]
      });
      expect((await c.get('https://api.test/x', { responseType: 'text' })).data).toBe('r1');
      await tick();
      expect((await c.get('https://api.test/x', { responseType: 'text' })).data).toBe('r2');
    });
  }

  it('ordinary 2xx responses are still reused within maxAge', async () => {
    let calls = 0;
    const c = createClient({
      transport: async () => new Response(`r${++calls}`, { headers: { 'cache-control': 'max-age=0' } }),
      plugins: [dedupe({ maxAge: 60_000 })]
    });
    await c.get('https://api.test/y', { responseType: 'text' });
    await tick();
    expect((await c.get('https://api.test/y', { responseType: 'text' })).data).toBe('r1');
  });
});
