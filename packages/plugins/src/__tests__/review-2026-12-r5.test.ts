import { describe, it, expect } from 'vitest';
import { createClient, type Middleware } from '@advanced-client-fetch/core';
import { cache, cacheWithSWR, dedupe, dedupeWithBody, dedupeWithCustomKey, type DedupeEntry, type DedupeStorage } from '../index';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const URL_ = 'https://api.test/file';

/** Client whose transport answers like a server that supports Range and If-None-Match */
function fileClient(plugins: Middleware[]) {
  const state = { calls: 0 };
  const client = createClient({
    transport: async (req: Request) => {
      state.calls++;
      await tick(5);
      const range = /bytes=(\d+)-(\d+)/.exec(req.headers.get('range') ?? '');
      const data = '0123456789abcdefghij';
      if (range) return new Response(data.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 });
      if (req.headers.get('if-none-match') === '"v1"') return new Response(null, { status: 304 });
      return new Response(data);
    },
    plugins
  });
  const get = async (headers: Record<string, string> = {}) => {
    const res = await client.get(URL_, { headers, responseType: 'raw', throwHttpErrors: false } as any).catch((e: any) => e);
    const raw: Response = res.response ?? res.data ?? res;
    return raw;
  };
  return { state, client, get };
}

/** Run dedupe() alone, to look at exact responses */
async function run(mw: Middleware, headers: Record<string, string>, next: (req: Request) => Promise<Response>, method = 'GET') {
  const ctx: any = { req: new Request(URL_, { headers, method }), meta: {}, options: {} };
  await mw(ctx, async (inner?: any) => {
    const target = inner ?? ctx;
    target.res = target.response = await next(target.req);
  });
  return ctx.res as Response;
}

const fileServer = () => {
  const seen: string[] = [];
  const next = async (req: Request) => {
    seen.push(req.headers.get('range') ?? req.headers.get('if-none-match') ?? '-');
    await tick(5);
    const range = /bytes=(\d+)-(\d+)/.exec(req.headers.get('range') ?? '');
    const data = '0123456789abcdefghij';
    if (range) return new Response(data.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 });
    if (req.headers.has('if-none-match')) return new Response(null, { status: 304 });
    return new Response(data);
  };
  return { seen, next };
};

describe('dedupe: Range and conditional requests', () => {
  const variants: Array<[string, () => Middleware]> = [
    ['dedupe()', () => dedupe()],
    ['dedupe({ maxAge })', () => dedupe({ maxAge: 60_000 })],
    ['dedupeWithCustomKey(url)', () => dedupeWithCustomKey((r) => r.url)]
  ];
  for (const [name, make] of variants) {
    it(`${name}: parallel ranges and a plain GET each get their own bytes`, async () => {
      const mw = make();
      const { seen, next } = fileServer();
      const all = await Promise.all([
        run(mw, { range: 'bytes=0-9' }, next),
        run(mw, { range: 'bytes=10-19' }, next),
        run(mw, {}, next),
        run(mw, { 'if-none-match': '"v1"' }, next),
        run(mw, { range: 'bytes=0-9' }, next)
      ]);
      expect(await Promise.all(all.map(async (r) => `${r.status} ${await r.text()}`))).toEqual([
        '206 0123456789',
        '206 abcdefghij',
        '200 0123456789abcdefghij',
        '304 ',
        '206 0123456789'
      ]);
      expect(seen.length).toBe(4); // identical ranges still share one call
      await tick();
      expect((await run(mw, {}, next)).status).toBe(200);
      expect((await run(mw, { 'if-none-match': '"v1"' }, next)).status).toBe(304);
    });
  }

  it('an unsolicited 206 is never stored', async () => {
    const mw = dedupe({ maxAge: 60_000 });
    let calls = 0;
    const next = async () => new Response('part', { status: ++calls === 1 ? 206 : 200 });
    await run(mw, {}, next);
    await tick();
    expect((await run(mw, {}, next)).status).toBe(200);
  });

  it('works through the client', async () => {
    const { state, get } = fileClient([dedupe()]);
    await Promise.all([get({ range: 'bytes=0-4' }), get({ range: 'bytes=5-9' }), get()]);
    expect(state.calls).toBe(3);
  });
});

describe('dedupe: Vary', () => {
  const tenant = (extra: Record<string, string> = {}) => {
    const state = { calls: 0 };
    const next = async (req: Request) => {
      state.calls++;
      const t = req.headers.get('x-tenant');
      await tick(5);
      return new Response(`tenant ${t}`, { headers: { vary: 'Accept-Encoding, X-Tenant', ...extra } });
    };
    return { state, next };
  };

  it('in flight: callers with another value send their own request, equal ones share', async () => {
    const mw = dedupe();
    const { state, next } = tenant();
    const got = await Promise.all(['a', 'b', 'a', 'b'].map((t) => run(mw, { 'x-tenant': t }, next)));
    expect(await Promise.all(got.map((r) => r.text()))).toEqual(['tenant a', 'tenant b', 'tenant a', 'tenant b']);
    expect(state.calls).toBe(3);
  });

  it('in flight with Set-Cookie: one receiver, no caller gets a foreign variant', async () => {
    const mw = dedupe();
    const { state, next } = tenant({ 'set-cookie': 'sid=1' });
    const got = await Promise.all(['a', 'b', 'a'].map((t) => run(mw, { 'x-tenant': t }, next)));
    expect(await Promise.all(got.map((r) => r.text()))).toEqual(['tenant a', 'tenant b', 'tenant a']);
    expect(state.calls).toBe(3);
  });

  it('an aborted leader never hands its variant to a remaining caller', async () => {
    const mw = dedupe();
    const { next } = tenant();
    const abort = new AbortController();
    const ctx: any = { req: new Request(URL_, { headers: { 'x-tenant': 'a' } }), meta: {}, options: {}, signal: abort.signal };
    const leader = mw(ctx, async (inner?: any) => {
      inner.res = await next(inner.req);
    });
    const leaderFailed = expect(leader).rejects.toThrow();
    const follower = run(mw, { 'x-tenant': 'b' }, next);
    await tick(1);
    abort.abort();
    await leaderFailed;
    expect(await (await follower).text()).toBe('tenant b');
  });

  it('maxAge: a stored response is reused only for equal values', async () => {
    const mw = dedupe({ maxAge: 60_000 });
    const { state, next } = tenant();
    const texts: string[] = [];
    for (const t of ['a', 'a', 'b', 'b']) {
      texts.push(await (await run(mw, { 'x-tenant': t }, next)).text());
      await tick();
    }
    expect(texts).toEqual(['tenant a', 'tenant a', 'tenant b', 'tenant b']);
    expect(state.calls).toBe(2);
  });

  it('maxAge: a header added further in does not make the leader its own stranger', async () => {
    const mw = dedupe({ maxAge: 60_000 });
    let calls = 0;
    const next = async (req: Request) => {
      calls++;
      req.headers.set('x-trace', String(calls));
      await tick(5);
      return new Response('ok', { headers: { vary: 'x-trace' } });
    };
    await Promise.all([run(mw, {}, next), run(mw, {}, next)]);
    await tick();
    await run(mw, {}, next);
    expect(calls).toBe(1);
  });

  it('maxAge: a storage that drops `variant` is never trusted with a Vary response', async () => {
    const map = new Map<string, DedupeEntry>();
    const storage: DedupeStorage = {
      get: async (k) => map.get(k),
      set: async (k, e) => void map.set(k, { response: e.response, timestamp: e.timestamp }),
      delete: async (k) => void map.delete(k),
      clear: async () => map.clear()
    };
    const mw = dedupe({ maxAge: 60_000, storage });
    const { next } = tenant();
    await run(mw, { 'x-tenant': 'a' }, next);
    await tick();
    expect(await (await run(mw, { 'x-tenant': 'b' }, next)).text()).toBe('tenant b');
  });

  it('unsafe methods are still sent once', async () => {
    const mw = dedupeWithBody();
    const { state, next } = tenant();
    await Promise.all([1, 2, 3].map(() => run(mw, { 'x-tenant': 'a' }, next, 'DELETE')));
    expect(state.calls).toBe(1);
  });
});

describe('dedupe: request Cache-Control and failures while sharing', () => {
  it('no-cache skips the stored response, and the fresh one replaces it', async () => {
    const mw = dedupe({ maxAge: 60_000 });
    let calls = 0;
    const next = async () => new Response(String(++calls));
    const text = async (h = {}) => {
      const t = await (await run(mw, h, next)).text();
      await tick();
      return t;
    };
    expect([await text(), await text(), await text({ 'cache-control': 'no-cache' }), await text()]).toEqual(['1', '1', '2', '2']);
  });

  it('no-cache does not join a concurrent request that an inner cache answers', async () => {
    let calls = 0;
    const c = createClient({
      transport: async () => {
        await tick(5);
        return new Response(`r${++calls}`, { headers: { 'cache-control': 'max-age=60' } });
      },
      plugins: [dedupe(), cache()]
    });
    const get = async (headers = {}) => (await c.get(URL_, { headers, responseType: 'text' })).data;
    await get();
    await tick();
    expect(await Promise.all([get(), get({ 'cache-control': 'no-cache' }), get({ 'cache-control': 'no-cache' })])).toEqual(['r1', 'r2', 'r2']);
  });

  it('a body consumed further in rejects every caller instead of hanging', async () => {
    const mw = dedupe();
    const next = async () => {
      const res = new Response('x');
      await tick(5);
      await res.text();
      return res;
    };
    const settled = await Promise.race([
      Promise.allSettled([run(mw, {}, next), run(mw, {}, next)]),
      tick(1000).then(() => 'hang')
    ]);
    expect(settled).not.toBe('hang');
    expect((settled as PromiseSettledResult<Response>[]).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  });

  it('a minimal response object of a custom transport (headers without has()) is handed out', async () => {
    const mw = dedupe();
    const fake = { ok: true, status: 200, headers: { get: () => null }, body: null } as unknown as Response;
    expect(await Promise.race([run(mw, {}, async () => fake), tick(500)])).toBe(fake);
  });
});

describe('cache: freshness parsing and Vary keys', () => {
  const count = async (mw: Middleware, headers: Record<string, string>, reqs: Record<string, string>[] = [{}, {}]) => {
    let calls = 0;
    const next = async () => new Response(String(++calls), { headers });
    const texts: string[] = [];
    for (const h of reqs) {
      texts.push(await (await run(mw, h, next)).text());
      await tick();
    }
    return texts;
  };
  for (const make of [() => cache(), () => cacheWithSWR()]) {
    for (const cc of ['max-age="0"', 'public max-age=0', 'max-age=-1', 'Max-Age = 0', 's-maxage=x']) {
      it(`${make === undefined ? '' : make().name} does not keep "${cc}" for the default ttl`, async () => {
        expect(await count(make(), { 'cache-control': cc })).toEqual(['1', '2']);
      });
    }
    it('still stores max-age=60, max-age="60" and responses without Cache-Control', async () => {
      for (const h of [{ 'cache-control': 'max-age=60' }, { 'cache-control': 'max-age="60"' }, {}] as Record<string, string>[]) {
        expect(await count(make(), h)).toEqual(['1', '1']);
      }
    });
    it('an unreadable Vary name is not cached and never throws', async () => {
      expect(await count(make(), { vary: 'x tenant' })).toEqual(['1', '2']);
    });
  }
  it('requireCacheHeaders accepts s-maxage', async () => {
    expect(await count(cache({ requireCacheHeaders: true }), { 'cache-control': 's-maxage=60' })).toEqual(['1', '1']);
    expect(await count(cache({ requireCacheHeaders: true }), {})).toEqual(['1', '2']);
  });
  it('header values cannot imitate another variant', async () => {
    expect(
      await count(cache(), { vary: 'x, y', 'cache-control': 'max-age=60' }, [{ x: '1&y=2' }, { x: '1', y: '2&y=' }, { x: '1&y=2' }])
    ).toEqual(['1', '2', '1']);
  });
});
