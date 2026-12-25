import { afterEach, describe, expect, it, vi } from "vitest";
import type { Middleware } from "../../core/index";
import { createClient } from "../../core/index";
import { cache, cacheWithCustomTTL, cacheWithSWR, MemoryCacheStorage } from "../index";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const count = async (
  mw: Middleware,
  headers: Record<string, string>,
  reqs: Record<string, string>[] = [{}, {}]
) => {
  let calls = 0;
  const next = async () => new Response(String(++calls), { headers });
  const texts: string[] = [];
  for (const h of reqs) {
    texts.push(await (await run(mw, h, next)).text());
    await tick();
  }
  return texts;
};

const URL_ = "https://api.test/file";

/** Run dedupe() alone, to look at exact responses */
async function run(
  mw: Middleware,
  headers: Record<string, string>,
  next: (req: Request) => Promise<Response>,
  method = "GET"
) {
  const ctx: any = { req: new Request(URL_, { headers, method }), meta: {}, options: {} };
  await mw(ctx, async (inner?: any) => {
    const target = inner ?? ctx;
    target.res = target.response = await next(target.req);
  });
  return ctx.res as Response;
}

describe("what is stored", () => {
  it("does not cache authenticated requests, Vary: * responses, or bypassed requests", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ storage: new MemoryCacheStorage() })],
      transport: async (req) => {
        calls++;
        return new Response(`r${calls}`, {
          headers: req.url.endsWith("/vary") ? { vary: "*" } : {}
        });
      }
    });
    const auth = { headers: { authorization: "Bearer a" } };
    await client.get("https://api.example.com/me", auth);
    await client.get("https://api.example.com/me", auth);
    expect(calls).toBe(2);

    await client.get("https://api.example.com/vary");
    await client.get("https://api.example.com/vary");
    expect(calls).toBe(4);

    await client.get("https://api.example.com/public");
    await client.get("https://api.example.com/public");
    expect(calls).toBe(5);
    await client.get("https://api.example.com/public", { cache: false });
    expect(calls).toBe(6);
  });

  it("stores Vary variants separately", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache()],
      transport: async (req) =>
        new Response(`${req.headers.get("accept-language")}-${++calls}`, {
          headers: { vary: "Accept-Language" }
        })
    });
    const en = { headers: { "accept-language": "en" } };
    const de = { headers: { "accept-language": "de" } };
    await client.get("https://api.example.com/v", en);
    expect((await client.get("https://api.example.com/v", de)).data).toBe("de-2");
    expect((await client.get("https://api.example.com/v", en)).data).toBe("en-1");
    expect((await client.get("https://api.example.com/v", de)).data).toBe("de-2");
  });

  it("cacheWithSWR revalidates through the client transport, not global fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR({ ttl: 1, staleTtl: 60000 })],
      transport: async () => new Response(`v${++calls}`)
    });
    await client.get("https://api.example.com/s");
    await new Promise((r) => setTimeout(r, 5));
    const stale = await client.get("https://api.example.com/s");
    expect(stale.data).toBe("v1");
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("header parsing", () => {
  it("cache respects comma-separated Vary: * and does not confuse s-maxage with max-age", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        calls++;
        if (req.url.endsWith("/vary-list")) {
          return new Response(`v${calls}`, { headers: { vary: "Accept-Encoding, *" } });
        }
        return new Response(`m${calls}`, {
          headers: { "cache-control": "s-maxage=0, max-age=60" }
        });
      }
    });

    await client.get("https://api.example.com/vary-list");
    await client.get("https://api.example.com/vary-list");
    expect(calls).toBe(2);

    await client.get("https://api.example.com/smaxage");
    await client.get("https://api.example.com/smaxage");
    expect(calls).toBe(3);
  });
});

describe("partial and stale responses", () => {
  it("cache() never serves a 206 partial response to a full GET", async () => {
    const client = createClient({
      plugins: [cache()],
      transport: async (req) =>
        req.headers.has("range")
          ? new Response("par", { status: 206, headers: { "content-range": "bytes 0-2/10" } })
          : new Response("full-body!", { status: 200 })
    });
    await client.get("https://e.com/file", { headers: { Range: "bytes=0-2" } });
    const full = await client.get("https://e.com/file", { responseType: "text" });
    expect(full.status).toBe(200);
    expect(full.data).toBe("full-body!");
  });

  it("cacheWithSWR() does not store no-cache / max-age=0 responses", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR()],
      transport: async () => {
        calls++;
        return new Response(`v${calls}`, { headers: { "cache-control": "no-cache, max-age=0" } });
      }
    });
    await client.get("https://e.com/a", { responseType: "text" });
    const r2 = await client.get("https://e.com/a", { responseType: "text" });
    expect(calls).toBe(2);
    expect(r2.data).toBe("v2");
  });

  it("cacheWithSWR() keeps Vary variants apart", async () => {
    const client = createClient({
      plugins: [cacheWithSWR()],
      transport: async (req) =>
        new Response(req.headers.get("accept-language") ?? "", {
          headers: { vary: "Accept-Language" }
        })
    });
    await client.get("https://e.com/v", {
      headers: { "Accept-Language": "tr" },
      responseType: "text"
    });
    const en = await client.get("https://e.com/v", {
      headers: { "Accept-Language": "en" },
      responseType: "text"
    });
    const tr = await client.get("https://e.com/v", {
      headers: { "Accept-Language": "tr" },
      responseType: "text"
    });
    expect(en.data).toBe("en");
    expect(tr.data).toBe("tr");
  });

  it("cacheWithSWR() shortens freshness to max-age", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR({ ttl: 60000, staleWhileRevalidate: false })],
      transport: async () => {
        calls++;
        return new Response(`v${calls}`, {
          headers: { "cache-control": "max-age=0, must-revalidate" }
        });
      }
    });
    await client.get("https://e.com/m", { responseType: "text" });
    await client.get("https://e.com/m", { responseType: "text" });
    expect(calls).toBe(2);
  });
});

describe("invalidation and exclusions", () => {
  const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) }
    });

  it("SWR revalidation never touches the foreground context", async () => {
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
        return new Response(`v${version}`, { headers: { "content-type": "text/plain" } });
      }
    });
    expect((await client.get("https://api.test/swr")).data).toBe("v1");
    await new Promise((r) => setTimeout(r, 5));
    const stale = await client.get("https://api.test/swr");
    expect(stale.data).toBe("v1");
    await new Promise((r) => setTimeout(r, 60));
    expect(version).toBe(2);
  });

  it("a successful write invalidates cached GETs of the same URL", async () => {
    const items = ["a"];
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        if (req.method === "POST") {
          items.push("b");
          return new Response(null, { status: 201 });
        }
        return json(items);
      }
    });
    expect((await client.get("https://api.test/todos")).data).toEqual(["a"]);
    await client.post("https://api.test/todos", { t: "b" });
    expect((await client.get("https://api.test/todos")).data).toEqual(["a", "b"]);
  });

  it("requireCacheHeaders only stores responses with explicit freshness", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ requireCacheHeaders: true })],
      transport: async (req) => {
        calls++;
        return req.url.endsWith("/fresh")
          ? json({ n: calls }, { headers: { "cache-control": "max-age=60" } })
          : json({ n: calls });
      }
    });
    await client.get("https://api.test/plain");
    await client.get("https://api.test/plain");
    expect(calls).toBe(2);
    await client.get("https://api.test/fresh");
    await client.get("https://api.test/fresh");
    expect(calls).toBe(3);
  });

  it("Set-Cookie responses are not stored; request no-store/no-cache skip the cache; POST keys include the body", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        calls++;
        return req.url.endsWith("/login")
          ? json({ calls }, { headers: { "set-cookie": "sid=1" } })
          : json({ calls });
      }
    });
    await client.get("https://api.test/login");
    await client.get("https://api.test/login");
    expect(calls).toBe(2);
    await client.get("https://api.test/data");
    await client.get("https://api.test/data", { headers: { "cache-control": "no-cache" } });
    expect(calls).toBe(4);
    await client.get("https://api.test/data", { headers: { "cache-control": "no-store" } });
    expect(calls).toBe(5);

    const echo = createClient({
      plugins: [cache({ ttl: 60_000, cacheOnlyGET: false })],
      transport: async (req) => json({ got: await req.text() })
    });
    expect(
      (await echo.post("https://api.test/q", "one", { headers: { "content-type": "text/plain" } }))
        .data
    ).toEqual({ got: "one" });
    expect(
      (await echo.post("https://api.test/q", "two", { headers: { "content-type": "text/plain" } }))
        .data
    ).toEqual({ got: "two" });
  });

  it("streaming and oversized responses are never stored", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000, maxEntryBytes: 10 })],
      transport: async (req) => {
        calls++;
        if (req.url.endsWith("/big"))
          return new Response("x".repeat(100), { headers: { "content-type": "text/plain" } });
        return new Response("data: a\n\n", { headers: { "content-type": "text/event-stream" } });
      }
    });
    await client.get("https://api.test/big");
    await client.get("https://api.test/big");
    expect(calls).toBe(2);
    for await (const _ of client.sse("https://api.test/sse")) void _;
    for await (const _ of client.sse("https://api.test/sse")) void _;
    expect(calls).toBe(4);
  });

  it("cacheWithCustomTTL honours no-store, private and Vary", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithCustomTTL(() => 60_000)],
      transport: async (req) => {
        calls++;
        if (req.url.endsWith("/nostore"))
          return json({ calls }, { headers: { "cache-control": "no-store" } });
        if (req.url.endsWith("/private"))
          return json({ calls }, { headers: { "cache-control": "private" } });
        return json(
          { lang: req.headers.get("accept-language") },
          { headers: { vary: "Accept-Language" } }
        );
      }
    });
    await client.get("https://api.test/nostore");
    await client.get("https://api.test/nostore");
    await client.get("https://api.test/private");
    await client.get("https://api.test/private");
    expect(calls).toBe(4);
    await client.get("https://api.test/v", { headers: { "accept-language": "en" } });
    const tr = await client.get("https://api.test/v", { headers: { "accept-language": "tr" } });
    expect(tr.data).toEqual({ lang: "tr" });
  });
});

describe("raw bodies and pending stores", () => {
  const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) }
    });

  it("cache() neither delays nor pins raw (document) responses with endless bodies", async () => {
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async () =>
        new Response(
          new ReadableStream({
            async pull(c) {
              await new Promise((r) => setTimeout(r, 50));
              c.enqueue(new TextEncoder().encode("x"));
            }
          }),
          { headers: { "content-type": "text/plain" } }
        )
    });
    const started = Date.now();
    const res = await client.get<Response>("https://api.test/endless", {
      responseType: "document"
    });
    expect(Date.now() - started).toBeLessThan(40);
    await res.data.body?.cancel();
  });

  it("cache(): GET then POST invalidates even while the first store is still pending", async () => {
    let v = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) =>
        req.method === "POST" ? new Response(null, { status: 204 }) : json({ v: ++v })
    });
    const first = client.get("https://api.test/i");
    await first;
    await client.post("https://api.test/i", {});
    expect((await client.get("https://api.test/i")).data).toEqual({ v: 2 });
  });
});

describe("slow copies and revalidation", () => {
  const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) }
    });

  it("a lookup waits for another request's slow body copy at most briefly and never past its own timeout", async () => {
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
                if (i++ < 10) c.enqueue(new TextEncoder().encode("x"));
                else c.close();
              }
            }),
            { headers: { "content-type": "text/plain" } }
          );
        }
        return new Response("fresh", { headers: { "content-type": "text/plain" } });
      }
    });
    const first = client.get("https://api.test/slow");
    await new Promise((r) => setTimeout(r, 300));
    const started = Date.now();
    const second = await client.get("https://api.test/slow", { timeout: 200 }).catch((e) => e);
    expect(Date.now() - started).toBeLessThan(1200);
    void second;
    const third = Date.now();
    await client.get("https://api.test/slow").catch(() => {});
    expect(Date.now() - third).toBeLessThan(1500);
    await first;
  }, 10_000);

  it("unsafe methods invalidate cached GETs with cacheOnlyGET: false too", async () => {
    let v = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000, cacheOnlyGET: false })],
      transport: async (req) =>
        req.method === "POST" ? new Response(null, { status: 204 }) : json({ v: ++v })
    });
    await client.get("https://api.test/m2");
    await new Promise((r) => setTimeout(r, 5));
    expect((await client.get("https://api.test/m2")).data).toEqual({ v: 1 });
    await client.post("https://api.test/m2", { x: 1 });
    expect((await client.get("https://api.test/m2")).data).toEqual({ v: 2 });
  });

  it("a hanging SWR revalidation is abandoned at revalidateTimeout and retried later", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR({ ttl: 1, staleTtl: 60_000, revalidateTimeout: 50 })],
      transport: (req) => {
        calls++;
        if (calls === 2) {
          return new Promise<Response>((_, reject) =>
            req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true })
          );
        }
        return Promise.resolve(json({ calls }));
      }
    });
    await client.get("https://api.test/swr2");
    await new Promise((r) => setTimeout(r, 10));
    await client.get("https://api.test/swr2"); // stale -> revalidation #1 hangs
    await new Promise((r) => setTimeout(r, 120));
    await client.get("https://api.test/swr2"); // stale -> revalidation #2 starts
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(3);
  });
});

describe("generations", () => {
  const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) }
    });

  it("a GET whose request started before a POST never stores pre-POST data", async () => {
    let version = 1;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        if (req.method === "POST") {
          version = 2;
          return new Response(null, { status: 204 });
        }
        const v = version;
        await new Promise((r) => setTimeout(r, 50)); // headers arrive after the POST
        return json({ v });
      }
    });
    const slowGet = client.get("https://api.test/g");
    await new Promise((r) => setTimeout(r, 10));
    await client.post("https://api.test/g", {});
    expect((await slowGet).data).toEqual({ v: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect((await client.get("https://api.test/g")).data).toEqual({ v: 2 });
  });

  it("a POST during a slow background copy drops that copy", async () => {
    let v = 0;
    const client = createClient({
      plugins: [cache({ ttl: 60_000 })],
      transport: async (req) => {
        if (req.method === "POST") return new Response(null, { status: 204 });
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
            { headers: { "content-type": "text/plain" } }
          );
        }
        return new Response(`fresh${v}`, { headers: { "content-type": "text/plain" } });
      }
    });
    const first = client.get("https://api.test/c"); // body copy still running
    await new Promise((r) => setTimeout(r, 15));
    await client.post("https://api.test/c", {});
    await first;
    await new Promise((r) => setTimeout(r, 100)); // copy finishes after the POST
    expect((await client.get("https://api.test/c")).data).toBe("fresh2");
  });
});

describe("Expires", () => {
  const json = (body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json", ...headers }
    });

  it("never stores an already-expired or invalid Expires and uses a future one as TTL", async () => {
    for (const expires of ["Thu, 01 Jan 1970 00:00:00 GMT", "0", "garbage"]) {
      let n = 0;
      const c = createClient({
        transport: async () => json({ n: ++n }, { expires }),
        plugins: [cache({ requireCacheHeaders: true })]
      });
      await c.get("https://x.test/a");
      await tick();
      const b = await c.get("https://x.test/a");
      expect(b.data.n, expires).toBe(2);
    }
    let n = 0;
    const date = new Date();
    const c = createClient({
      transport: async () =>
        json(
          { n: ++n },
          { date: date.toUTCString(), expires: new Date(date.getTime() + 60_000).toUTCString() }
        ),
      plugins: [cache({ requireCacheHeaders: true })]
    });
    await c.get("https://x.test/b");
    await tick();
    expect((await c.get("https://x.test/b")).data.n).toBe(1);
  });
});

describe("strict Expires", () => {
  const json = (body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json", ...headers }
    });

  it("treats non-HTTP-date Expires values as already expired", async () => {
    for (const expires of ["2030", "x 2030", "1", "-1", "Wed, 21 Oct 2099"]) {
      for (const requireCacheHeaders of [false, true]) {
        let n = 0;
        const c = createClient({
          transport: async () => json({ n: ++n }, { expires }),
          plugins: [cache({ requireCacheHeaders })]
        });
        await c.get("https://x.test/a");
        await tick();
        expect((await c.get("https://x.test/a")).data.n, `${expires} ${requireCacheHeaders}`).toBe(
          2
        );
      }
    }
    // valid HTTP-dates (IMF-fixdate, lower case / UTC tolerated) in the future are cached
    for (const expires of [
      new Date(Date.now() + 60_000).toUTCString(),
      new Date(Date.now() + 60_000).toUTCString().toLowerCase(),
      new Date(Date.now() + 60_000).toUTCString().replace("GMT", "UTC")
    ]) {
      let n = 0;
      const c = createClient({
        transport: async () => json({ n: ++n }, { expires }),
        plugins: [cache({ requireCacheHeaders: true })]
      });
      await c.get("https://x.test/a");
      await tick();
      expect((await c.get("https://x.test/a")).data.n, expires).toBe(1);
    }
  });
});

describe("freshness and Vary keys", () => {
  for (const make of [() => cache(), () => cacheWithSWR()]) {
    for (const cc of [
      'max-age="0"',
      "public max-age=0",
      "max-age=-1",
      "Max-Age = 0",
      "s-maxage=x"
    ]) {
      it(`${make === undefined ? "" : make().name} does not keep "${cc}" for the default ttl`, async () => {
        expect(await count(make(), { "cache-control": cc })).toEqual(["1", "2"]);
      });
    }
    it('still stores max-age=60, max-age="60" and responses without Cache-Control', async () => {
      for (const h of [
        { "cache-control": "max-age=60" },
        { "cache-control": 'max-age="60"' },
        {}
      ] as Record<string, string>[]) {
        expect(await count(make(), h)).toEqual(["1", "1"]);
      }
    });
    it("an unreadable Vary name is not cached and never throws", async () => {
      expect(await count(make(), { vary: "x tenant" })).toEqual(["1", "2"]);
    });
  }

  it("requireCacheHeaders accepts s-maxage", async () => {
    expect(
      await count(cache({ requireCacheHeaders: true }), { "cache-control": "s-maxage=60" })
    ).toEqual(["1", "1"]);
    expect(await count(cache({ requireCacheHeaders: true }), {})).toEqual(["1", "2"]);
  });

  it("header values cannot imitate another variant", async () => {
    expect(
      await count(cache(), { vary: "x, y", "cache-control": "max-age=60" }, [
        { x: "1&y=2" },
        { x: "1", y: "2&y=" },
        { x: "1&y=2" }
      ])
    ).toEqual(["1", "2", "1"]);
  });
});

describe("variants", () => {
  it("a write invalidates every stored variant, however many there are", async () => {
    let version = 1;
    const client = createClient({
      plugins: [cache({ cacheAuthenticated: true })],
      transport: async (request) => new Response(request.method === "POST" ? "" : `v${version}`)
    });
    const get = async (user: number) =>
      (
        await client.get("https://api.test/x", {
          headers: { authorization: `user-${user}` },
          responseType: "text"
        })
      ).data;
    for (let user = 0; user < 150; user++) await get(user);
    await new Promise((resolve) => setTimeout(resolve, 20));
    version = 2;
    await client.post("https://api.test/x", "");
    for (let user = 0; user < 150; user++) expect(await get(user)).toBe("v2");
  });

  it("Vary never puts a header value in clear into a cache key", async () => {
    const storage = new MemoryCacheStorage();
    const set = vi.spyOn(storage, "set");
    const client = createClient({
      plugins: [cache({ storage, cacheAuthenticated: true })],
      transport: async () => new Response("x", { headers: { vary: "Authorization, X-Session" } })
    });
    await client.get("https://api.test/x", {
      headers: { authorization: "Bearer s3cret", "x-session": "t0ken" }
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(set).toHaveBeenCalled();
    expect(JSON.stringify(set.mock.calls.map(([key]) => key))).not.toMatch(/s3cret|t0ken/);
    storage.destroy();
  });
});

describe("key, storage and freshness", () => {
  const down = async (): Promise<never> => {
    throw new Error("storage down");
  };
  const storageDown = { get: down, set: down, delete: down, clear: down, has: down };
  const URL_A = "https://api.test/a";

  it.each([
    ["cache", cache],
    ["cacheWithSWR", cacheWithSWR]
  ])("%s uses the `key` option", async (_name, plugin) => {
    const client = createClient({
      plugins: [plugin({ key: (r) => `${r.url}|${r.headers.get("x-tenant")}` })],
      transport: async (r) => new Response(r.headers.get("x-tenant"))
    });
    const get = async (tenant: string) =>
      (await client.get(URL_A, { headers: { "x-tenant": tenant } })).data;
    expect(await get("a")).toBe("a");
    await tick();
    expect(await get("b")).toBe("b");
  });

  it.each([
    ["cache", cache],
    ["cacheWithSWR", cacheWithSWR]
  ])("%s: a failing storage fails neither a GET nor a POST", async (_name, plugin) => {
    const transport = vi.fn(async (r: Request) => new Response(r.method));
    const client = createClient({ plugins: [plugin({ storage: storageDown })], transport });
    expect((await client.get(URL_A)).data).toBe("GET");
    expect((await client.post(URL_A, "x")).data).toBe("POST");
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("counts the time a response spent in a CDN (Age)", async () => {
    const aged = { "cache-control": "max-age=60", age: "60" };
    expect(await count(cache(), aged)).toEqual(["1", "2"]);
    expect(await count(cacheWithSWR(), aged)).toEqual(["1", "2"]);
    expect(await count(cache(), { ...aged, age: "10" })).toEqual(["1", "1"]);
    // without a lifetime from the server the plugin ttl applies
    expect(await count(cache(), { age: "9999999" })).toEqual(["1", "1"]);
  });

  it("cacheWithSWR never serves a must-revalidate response stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR()],
      transport: async () =>
        new Response(String(++calls), {
          headers: { "cache-control": "max-age=10, must-revalidate" }
        })
    });
    expect((await client.get(URL_A, { responseType: "text" })).data).toBe("1");
    await tick();
    expect((await client.get(URL_A, { responseType: "text" })).data).toBe("1");
    vi.setSystemTime(Date.now() + 11_000);
    expect((await client.get(URL_A, { responseType: "text" })).data).toBe("2");
  });

  it("does not answer maxRedirects: 0 with the page behind a redirect", async () => {
    const client = createClient({
      validateStatus: () => true,
      plugins: [cache()],
      transport: async (r) => {
        if (r.redirect === "manual") return new Response(null, { status: 302 });
        return Object.defineProperty(new Response("page"), "redirected", { value: true });
      }
    });
    await client.get(URL_A);
    await tick();
    expect((await client.get(URL_A)).meta?.cacheHit).toBe(true);
    expect((await client.get(URL_A, { maxRedirects: 0 })).status).toBe(302);
  });
});
