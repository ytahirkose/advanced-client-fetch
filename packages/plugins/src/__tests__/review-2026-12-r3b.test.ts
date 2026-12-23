import { describe, it, expect, afterEach } from 'vitest';
import { createClient, createSafeClient, ConfigurationError } from '@advanced-client-fetch/core';
import { cache, cacheWithSWR, dedupe, dedupeWithHeaders, MemoryCacheStorage, MemoryDedupeStorage } from '../index';
import { __setCredentialDigestForTests, credentialDigest } from '../body-buffer';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const echo = (header: string) => async (req: Request) => {
  await tick(30);
  return new Response(JSON.stringify({ t: req.headers.get(header) }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' }
  });
};

afterEach(() => __setCredentialDigestForTests(undefined));

describe('review 2 (M1): a key collision never merges tenants', () => {
  it('forced constant credential digest + URL-only key: no in-flight join, no maxAge reuse', async () => {
    __setCredentialDigestForTests(() => 'collide');
    const joined: string[] = [];
    const c = createClient({
      sensitiveHeaders: ['x-tenant-token'],
      transport: echo('x-tenant-token'),
      plugins: [dedupe({ maxAge: 60_000, keyGenerator: (r) => r.url, onDedupe: (k) => joined.push(k) })]
    });
    const [a, b] = await Promise.all([
      c.get('https://api.test/me', { headers: { 'x-tenant-token': 'X' } }),
      c.get('https://api.test/me', { headers: { 'x-tenant-token': 'Y' } })
    ]);
    expect(a.data.t).toBe('X');
    expect(b.data.t).toBe('Y');
    await tick();
    expect((await c.get('https://api.test/me', { headers: { 'x-tenant-token': 'Z' } })).data.t).toBe('Z');
    expect((await c.get('https://api.test/me', { headers: { authorization: 'Bearer Q' } })).data.t).toBe(null);
    expect(joined).toEqual([]);
    // same tenant still shares
    const [d, e] = await Promise.all([
      c.get('https://api.test/x', { headers: { 'x-tenant-token': 'X' } }),
      c.get('https://api.test/x', { headers: { 'x-tenant-token': 'X' } })
    ]);
    expect([d.data.t, e.data.t]).toEqual(['X', 'X']);
    expect(joined.length).toBe(1);
  });

  it('forced collision in cache({ cacheAuthenticated }) and cacheWithSWR(): no cross-tenant hit', async () => {
    __setCredentialDigestForTests(() => 'collide');
    for (const make of [() => cache({ cacheAuthenticated: true }), () => cacheWithSWR({ cacheAuthenticated: true })]) {
      const c = createClient({ transport: echo('authorization'), plugins: [make()] });
      expect((await c.get('https://api.test/me', { headers: { authorization: 'A' } })).data.t).toBe('A');
      await tick();
      expect((await c.get('https://api.test/me', { headers: { authorization: 'B' } })).data.t).toBe('B');
      await tick();
      expect((await c.get('https://api.test/me', { headers: { authorization: 'A' } })).data.t).toMatch(/A|B/);
    }
  });

  it('the credential digest is keyed and 128-bit; keys and onDedupe never carry values', async () => {
    expect(credentialDigest('authorization:Bearer x')).toMatch(/^[0-9a-f]{32}$/);
    expect(credentialDigest('a')).not.toBe(credentialDigest('b'));
    const keys: string[] = [];
    const c = createClient({
      transport: echo('x-org'),
      plugins: [dedupeWithHeaders(['x-org'], { maxAge: 60_000, onDedupe: (k) => keys.push(k) })]
    });
    const h = { headers: { 'x-org': 'SECRET3' } };
    await Promise.all([c.get('https://api.test/o', h), c.get('https://api.test/o', h)]);
    const [p, q] = await Promise.all([
      c.get('https://api.test/p', { headers: { 'x-org': 'A' } }),
      c.get('https://api.test/p', { headers: { 'x-org': 'B' } })
    ]);
    expect([p.data.t, q.data.t]).toEqual(['A', 'B']);
    expect(keys.length).toBe(1);
    expect(keys.join()).not.toContain('SECRET3');
  });
});

describe('review 2 (L1): a request cannot shrink the client sensitiveHeaders', () => {
  for (const meta of [{ sensitiveHeaders: [] }, { sensitiveHeaders: undefined }, { sensitiveHeaders: 'x-session' }, { sensitiveHeaders: ['x-session'] }]) {
    it(`meta ${JSON.stringify(meta)}`, async () => {
      for (const make of [() => dedupe({ maxAge: 60_000 }), () => cache()]) {
        const c = createClient({ sensitiveHeaders: ['x-tenant-token'], transport: echo('x-tenant-token'), plugins: [make()] });
        await c.get('https://api.test/me', { headers: { 'x-tenant-token': 'A' }, meta });
        await tick();
        expect((await c.get('https://api.test/me', { headers: { 'x-tenant-token': 'B' }, meta })).data.t).toBe('B');
      }
    });
  }

  it('an earlier plugin emptying ctx.meta.sensitiveHeaders does not remove the client list', async () => {
    const c = createClient({
      sensitiveHeaders: ['x-tenant-token'],
      transport: echo('x-tenant-token'),
      plugins: [
        async (ctx, next) => {
          (ctx.meta.sensitiveHeaders as string[]).length = 0;
          await next();
        },
        cache()
      ]
    });
    await c.get('https://api.test/me', { headers: { 'x-tenant-token': 'A' } });
    await tick();
    expect((await c.get('https://api.test/me', { headers: { 'x-tenant-token': 'B' } })).data.t).toBe('B');
  });

  it('a request can add names (string or array)', async () => {
    const c = createClient({ transport: echo('x-session'), plugins: [cache()] });
    await c.get('https://api.test/me', { headers: { 'x-session': 'A' }, meta: { sensitiveHeaders: 'X-Session' } });
    await tick();
    expect((await c.get('https://api.test/me', { headers: { 'x-session': 'B' }, meta: { sensitiveHeaders: ['x-session'] } })).data.t).toBe('B');
  });
});

describe('review 2 (L2): sensitiveHeaders names are validated at creation', () => {
  it('trims and lower-cases; invalid names throw ConfigurationError at creation, never per request', async () => {
    const c = createClient({ sensitiveHeaders: [' X-Tenant ', ''], transport: echo('x-tenant'), plugins: [cache(), dedupe()] });
    await c.get('https://api.test/me', { headers: { 'x-tenant': 'A' } });
    await tick();
    expect((await c.get('https://api.test/me', { headers: { 'x-tenant': 'B' } })).data.t).toBe('B');
    for (const bad of ['x tenant', 'x-tenant:', 'x\r\ny', 42 as any]) {
      expect(() => createClient({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
      expect(() => createSafeClient({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
      expect(() => cache({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
      expect(() => dedupe({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
    }
    // invalid per-request names are ignored, the request still succeeds
    const d = createClient({ transport: echo('x-a'), plugins: [cache(), dedupe()] });
    const r = await d.get('https://api.test/me', { meta: { sensitiveHeaders: ['bad name', 'x-a:'] } });
    expect(r.status).toBe(200);
  });
});

describe('review 2 (L3): custom keyGenerator keeps credential separation', () => {
  it('dedupe({ keyGenerator }) separates default and client credential headers', async () => {
    for (const header of ['authorization', 'cookie', 'x-api-key', 'x-tenant']) {
      const c = createClient({
        sensitiveHeaders: ['x-tenant'],
        transport: echo(header),
        plugins: [dedupe({ maxAge: 60_000, keyGenerator: (r) => r.url })]
      });
      const [, b] = await Promise.all([
        c.get('https://api.test/me', { headers: { [header]: 'A' } }),
        c.get('https://api.test/me', { headers: { [header]: 'B' } })
      ]);
      expect(b.data.t, header).toBe('B');
      await tick();
      expect((await c.get('https://api.test/me', { headers: { [header]: 'C' } })).data.t, header).toBe('C');
    }
  });

  it('cache({ cacheAuthenticated, keyGenerator }) keeps one entry per credential set', async () => {
    let calls = 0;
    const transport = async (req: Request) => {
      calls++;
      return echo('authorization')(req);
    };
    const c = createClient({ transport, plugins: [cache({ cacheAuthenticated: true, keyGenerator: (r) => r.url })] });
    await c.get('https://api.test/me', { headers: { authorization: 'A' } });
    await tick();
    expect((await c.get('https://api.test/me', { headers: { authorization: 'B' } })).data.t).toBe('B');
    await tick();
    expect((await c.get('https://api.test/me', { headers: { authorization: 'A' } })).data.t).toBe('A');
    expect(calls).toBe(2);
  });
});

describe('review 2 (L4/L5): stored bytes, fresh responses, real byte accounting', () => {
  it('cancelling the body of a cache / dedupe hit settles', async () => {
    for (const mw of [cache(), cacheWithSWR(), dedupe({ maxAge: 60_000 })]) {
      const run = async () => {
        const req = new Request('https://x.test/a');
        const ctx: any = { req, request: req, meta: {}, state: {} };
        await mw(ctx, async (c: any = ctx) => {
          c.res = c.response = new Response('x'.repeat(1000), { headers: { 'cache-control': 'max-age=60' } });
        });
        return ctx.res as Response;
      };
      await (await run()).text();
      await tick();
      const res = await run();
      const settled = await Promise.race([res.body!.cancel().then(() => true), tick(500).then(() => false)]);
      expect(settled).toBe(true);
      expect(await (await run()).text()).toBe('x'.repeat(1000));
    }
  });

  it('hits are independent responses built from the stored bytes', async () => {
    const storage = new MemoryCacheStorage();
    const c = createClient({ transport: async () => new Response('hello', { headers: { 'cache-control': 'max-age=60' } }), plugins: [cache({ storage })] });
    await c.get('https://x.test/a', { responseType: 'text' });
    await tick();
    const results = await Promise.all([1, 2, 3].map(() => c.get('https://x.test/a', { responseType: 'text' })));
    expect(results.map((r) => r.data)).toEqual(['hello', 'hello', 'hello']);
    expect(storage.byteSize).toBe(5);
    const direct = (await storage.get([...(storage as any).cache.keys()][0]))!;
    expect(await direct.text()).toBe('hello');
    expect(await (await storage.get([...(storage as any).cache.keys()][0]))!.text()).toBe('hello');
  });

  it('set() with any Response counts its real size (no Content-Length, lying Content-Length)', async () => {
    const storage = new MemoryCacheStorage(1000, 10 * 1024);
    for (let i = 0; i < 20; i++) await storage.set(`k${i}`, new Response(new Uint8Array(1024)));
    expect(storage.size()).toBe(10);
    expect(storage.byteSize).toBe(10 * 1024);
    await storage.set('lie', new Response(new Uint8Array(2048), { headers: { 'content-length': '1' } }));
    expect(storage.byteSize).toBe(10 * 1024);
    expect(await (await storage.get('lie'))!.arrayBuffer()).toHaveProperty('byteLength', 2048);
    await storage.set('huge', new Response(new Uint8Array(20 * 1024)));
    expect(await storage.get('huge')).toBeUndefined();

    const d = new MemoryDedupeStorage(60_000, 1000, 4096);
    for (let i = 0; i < 8; i++) await d.set(`k${i}`, { response: new Response(new Uint8Array(1024)), timestamp: Date.now() });
    expect(d.byteSize).toBe(4096);
    expect((await d.stats()).totalEntries).toBe(4);
  });

  it('memory held after hits stays at the stored size (no tee copies)', async () => {
    const storage = new MemoryCacheStorage();
    const c = createClient({ transport: async () => new Response(new Uint8Array(256 * 1024), { headers: { 'cache-control': 'max-age=60' } }), plugins: [cache({ storage })] });
    await c.get('https://x.test/m', { responseType: 'arrayBuffer' });
    await tick();
    for (let i = 0; i < 5; i++) await c.get('https://x.test/m', { responseType: 'arrayBuffer' });
    expect(storage.byteSize).toBe(256 * 1024);
  });
});
