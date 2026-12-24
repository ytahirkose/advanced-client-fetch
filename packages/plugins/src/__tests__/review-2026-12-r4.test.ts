import { describe, it, expect } from 'vitest';
import { createClient, type Middleware } from '@advanced-client-fetch/core';
import { cache, cacheWithSWR, dedupe, dedupeWithBody, idempotencyKey, MemoryCacheStorage, MemoryDedupeStorage } from '../index';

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

describe('round 4 review: one reuse predicate for cache() and dedupe({ maxAge })', () => {
  const variants: Array<[string, Record<string, string>, boolean]> = [
    ['plain', {}, true],
    ['Vary: Origin', { vary: 'Origin' }, true],
    ['Set-Cookie', { 'set-cookie': 'a=1' }, false],
    ['no-store', { 'cache-control': 'max-age=60, no-store' }, false],
    ['private', { 'cache-control': 'private, max-age=60' }, false],
    ['private="set-cookie"', { 'cache-control': 'max-age=60, private="set-cookie"' }, false],
    ['no-cache', { 'cache-control': 'no-cache, max-age=60' }, false],
    ['Vary: *', { vary: '*' }, false],
    ['quoted extension (fail closed)', { 'cache-control': 'max-age=60, foo="a,no-store"' }, false],
    ['private; max-age=60', { 'cache-control': 'private; max-age=60' }, false],
    ['no-store; max-age=60', { 'cache-control': 'no-store; max-age=60' }, false],
    ['max-age=60; no-store', { 'cache-control': 'max-age=60; no-store' }, false],
    ['no-cache; no-store', { 'cache-control': 'no-cache; no-store' }, false],
    ['private;', { 'cache-control': 'private;' }, false],
    ['max-age=60 private', { 'cache-control': 'max-age=60 private' }, false],
    ['"no-store"', { 'cache-control': '"no-store"' }, false],
    ['NO-CACHE upper case', { 'cache-control': 'NO-CACHE' }, false]
  ];
  for (const [label, headers, reusable] of variants) {
    it(`${label}: ${reusable ? 'reused' : 'not reused'} by cache(), cacheWithSWR() and dedupe({ maxAge }) alike`, async () => {
      for (const make of [() => cache(), () => cacheWithSWR({ ttl: 60_000 }), () => dedupe({ maxAge: 60_000 })]) {
        let calls = 0;
        const c = createClient({
          transport: async () =>
            new Response(`r${++calls}`, { headers: { 'cache-control': 'max-age=60', ...headers } }),
          plugins: [make()]
        });
        await c.get('https://api.test/v', { responseType: 'text' });
        await tick();
        await c.get('https://api.test/v', { responseType: 'text' });
        expect(calls).toBe(reusable ? 1 : 2);
      }
    });
  }
});

describe('round 4 review: in-flight followers never receive another caller\'s Set-Cookie', () => {
  it('each follower sends its own request (not deduplicated again); ordinary responses: one call', async () => {
    let calls = 0;
    let cookies = true;
    const c = createClient({
      transport: async () => {
        const n = ++calls;
        await tick(30);
        return new Response(`r${n}`, cookies ? { headers: { 'set-cookie': `sid=${n}` } } : {});
      },
      plugins: [dedupe()]
    });
    const got = await Promise.all([1, 2, 3].map(() => c.get('https://api.test/s', { responseType: 'text' })));
    expect(calls).toBe(3);
    expect(new Set(got.map((r) => r.headers['set-cookie'])).size).toBe(3);
    for (const r of got) expect(r.headers['set-cookie']).toBe(`sid=${r.data.slice(1)}`);

    cookies = false;
    calls = 0;
    const plain = await Promise.all([1, 2, 3].map(() => c.get('https://api.test/p', { responseType: 'text' })));
    expect(calls).toBe(1);
    expect(plain.map((r) => r.data)).toEqual(['r1', 'r1', 'r1']);
  });

  it("a follower's own request keeps its own timeout and abort; the leader is unaffected", async () => {
    let calls = 0;
    const c = createClient({
      transport: async (req: Request) => {
        const n = ++calls;
        if (n === 1) {
          await tick(30);
          return new Response('leader', { headers: { 'set-cookie': 'sid=1' } });
        }
        // the followers' own requests stall until their own signal fires
        return new Promise<Response>((_, reject) => {
          req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true });
        });
      },
      plugins: [dedupe()]
    });
    const user = new AbortController();
    const leader = c.get('https://api.test/t', { responseType: 'text' });
    await tick(5);
    const timed = c.get('https://api.test/t', { responseType: 'text', timeout: 120 });
    const aborted = c.get('https://api.test/t', { responseType: 'text', signal: user.signal });
    setTimeout(() => user.abort(), 80);
    const [l, t, a] = await Promise.allSettled([leader, timed, aborted]);
    expect(l.status === 'fulfilled' && l.value.data).toBe('leader');
    expect(t.status).toBe('rejected');
    expect((t as PromiseRejectedResult).reason.name).toMatch(/Timeout/);
    expect(a.status).toBe('rejected');
    expect((a as PromiseRejectedResult).reason.name).not.toMatch(/Timeout/);
    expect(calls).toBe(3);
  });
});

describe('round 4 review: clones of stored hits keep url', () => {
  it('clone() of a cache hit, and followers that join a cache hit in flight, keep url / redirected', async () => {
    let calls = 0;
    const seen: Array<{ url: string; cloneUrl: string; redirected: boolean }> = [];
    const inspect: Middleware = async (ctx, next) => {
      await next();
      seen.push({ url: ctx.res!.url, cloneUrl: ctx.res!.clone().url, redirected: ctx.res!.redirected });
    };
    const c = createClient({
      transport: async () => {
        calls++;
        await tick(20);
        return fetched('x', { headers: { 'cache-control': 'max-age=60' } }, 'https://api.test/final', true);
      },
      plugins: [inspect, dedupe(), cache()]
    });
    await c.get('https://api.test/h', { responseType: 'text' });
    await tick();
    seen.length = 0;
    await Promise.all([1, 2, 3].map(() => c.get('https://api.test/h', { responseType: 'text' })));
    expect(calls).toBe(1);
    expect(seen).toEqual(Array(3).fill({ url: 'https://api.test/final', cloneUrl: 'https://api.test/final', redirected: true }));
  });
});

describe('final check F2: unsafe methods are never sent more than once', () => {
  const cases: Array<[string, () => Middleware[], 'post' | 'delete']> = [
    ['POST, dedupeWithBody()', () => [dedupeWithBody()], 'post'],
    ['DELETE, dedupeWithBody()', () => [dedupeWithBody()], 'delete'],
    ['POST, idempotencyKey() + dedupeWithBody()', () => [idempotencyKey(), dedupeWithBody()], 'post']
  ];
  for (const [label, plugins, verb] of cases) {
    it(`${label}: 3 concurrent identical requests with a Set-Cookie response = 1 server hit`, async () => {
      let calls = 0;
      const keys = new Set<string | null>();
      const c = createClient({
        transport: async (req: Request) => {
          calls++;
          keys.add(req.headers.get('idempotency-key'));
          await tick(30);
          return new Response('{"ok":true}', { headers: { 'set-cookie': `sid=${calls}`, 'content-type': 'application/json' } });
        },
        plugins: plugins()
      });
      const send = () => (verb === 'post' ? c.post('https://api.test/orders', { n: 1 }) : c.delete('https://api.test/orders/1'));
      const got = await Promise.all([send(), send(), send()]);
      expect(calls).toBe(1);
      expect(keys.size).toBe(1);
      expect(got.map((r) => r.data.ok)).toEqual([true, true, true]);
    });
  }
});
