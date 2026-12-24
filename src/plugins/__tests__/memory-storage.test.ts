import { afterEach, describe, expect, it, vi } from "vitest";
import type { Middleware } from "../../core/index";
import { createClient } from "../../core/index";
import { cache, cacheWithSWR, dedupe, MemoryCacheStorage, MemoryDedupeStorage } from "../index";
import { __setCredentialDigestForTests } from "../shared/credentials";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

afterEach(() => __setCredentialDigestForTests(undefined));

const plugins: Array<[string, () => Middleware]> = [
  ["cache()", () => cache()],
  ["cacheWithSWR()", () => cacheWithSWR({ ttl: 60_000 })],
  ["dedupe({ maxAge })", () => dedupe({ maxAge: 60_000 })]
];

/** A fetched-looking response: `url` / `redirected` as `fetch()` would set them after a redirect */
function fetched(body: string, init: ResponseInit, url: string, redirected: boolean): Response {
  const res = new Response(body, init);
  Object.defineProperty(res, "url", { value: url });
  Object.defineProperty(res, "redirected", { value: redirected });
  return res;
}

describe("bounded entries", () => {
  it("dedupe storage is bounded", async () => {
    const storage = new MemoryDedupeStorage(60_000, 3);
    for (let i = 0; i < 10; i++)
      await storage.set(`k${i}`, { response: new Response("x"), timestamp: Date.now() });
    expect(storage.stats().totalEntries).toBe(3);
    storage.destroy();
  });
});

describe("byte budget", () => {
  it("MemoryCacheStorage evicts least recently used entries past maxTotalBytes", async () => {
    const storage = new MemoryCacheStorage(1000, 2500);
    let calls = 0;
    const c = createClient({
      transport: async () => {
        calls++;
        return new Response("x".repeat(1000), { headers: { "cache-control": "max-age=60" } });
      },
      plugins: [cache({ storage })]
    });
    for (const p of ["a", "b", "c"]) {
      await c.get(`https://x.test/${p}`, { responseType: "text" });
      await tick();
    }
    expect(storage.byteSize).toBeLessThanOrEqual(2500);
    expect(calls).toBe(3);
    await c.get("https://x.test/a", { responseType: "text" }); // evicted (oldest)
    await c.get("https://x.test/c", { responseType: "text" }); // still cached
    expect(calls).toBe(4);
  });

  it("cache({ maxTotalBytes }) and dedupe({ maxTotalBytes }) bound their default storage", async () => {
    let calls = 0;
    const transport = async () => {
      calls++;
      return new Response("y".repeat(2048), { headers: { "cache-control": "max-age=60" } });
    };
    const c = createClient({ transport, plugins: [cache({ maxTotalBytes: 1024 })] });
    await c.get("https://x.test/big", { responseType: "text" });
    await tick();
    await c.get("https://x.test/big", { responseType: "text" });
    expect(calls).toBe(2);

    calls = 0;
    const storage = new MemoryDedupeStorage(60_000, 1000, 3000);
    const d = createClient({ transport, plugins: [dedupe({ maxAge: 60_000, storage })] });
    for (const p of ["a", "b"]) {
      await d.get(`https://x.test/${p}`, { responseType: "text" });
      await tick();
    }
    expect(storage.byteSize).toBeLessThanOrEqual(3000);
    await d.get("https://x.test/b", { responseType: "text" });
    await d.get("https://x.test/a", { responseType: "text" });
    expect(calls).toBe(3);

    calls = 0;
    const d2 = createClient({
      transport,
      plugins: [dedupe({ maxAge: 60_000, maxTotalBytes: 1024 })]
    });
    await d2.get("https://x.test/z", { responseType: "text" });
    await tick();
    await d2.get("https://x.test/z", { responseType: "text" });
    expect(calls).toBe(2);
  });
});

describe("stored bytes", () => {
  it("cancelling the body of a cache / dedupe hit settles", async () => {
    for (const mw of [cache(), cacheWithSWR(), dedupe({ maxAge: 60_000 })]) {
      const run = async () => {
        const req = new Request("https://x.test/a");
        const ctx: any = { req, request: req, meta: {}, state: {} };
        await mw(ctx, async (c: any = ctx) => {
          c.res = c.response = new Response("x".repeat(1000), {
            headers: { "cache-control": "max-age=60" }
          });
        });
        return ctx.res as Response;
      };
      await (await run()).text();
      await tick();
      const res = await run();
      const settled = await Promise.race([
        res.body!.cancel().then(() => true),
        tick(500).then(() => false)
      ]);
      expect(settled).toBe(true);
      expect(await (await run()).text()).toBe("x".repeat(1000));
    }
  });

  it("hits are independent responses built from the stored bytes", async () => {
    const storage = new MemoryCacheStorage();
    const set = vi.spyOn(storage, "set");
    const c = createClient({
      transport: async () => new Response("hello", { headers: { "cache-control": "max-age=60" } }),
      plugins: [cache({ storage })]
    });
    await c.get("https://x.test/a", { responseType: "text" });
    await tick();
    const results = await Promise.all(
      [1, 2, 3].map(() => c.get("https://x.test/a", { responseType: "text" }))
    );
    expect(results.map((r) => r.data)).toEqual(["hello", "hello", "hello"]);
    expect(storage.byteSize).toBe(5);
    const key = set.mock.calls[0]![0];
    const direct = (await storage.get(key))!;
    expect(await direct.text()).toBe("hello");
    expect(await (await storage.get(key))!.text()).toBe("hello");
  });

  it("set() with any Response counts its real size (no Content-Length, lying Content-Length)", async () => {
    const storage = new MemoryCacheStorage(1000, 10 * 1024);
    for (let i = 0; i < 20; i++) await storage.set(`k${i}`, new Response(new Uint8Array(1024)));
    expect(storage.size()).toBe(10);
    expect(storage.byteSize).toBe(10 * 1024);
    await storage.set(
      "lie",
      new Response(new Uint8Array(2048), { headers: { "content-length": "1" } })
    );
    expect(storage.byteSize).toBe(10 * 1024);
    expect(await (await storage.get("lie"))!.arrayBuffer()).toHaveProperty("byteLength", 2048);
    await storage.set("huge", new Response(new Uint8Array(20 * 1024)));
    expect(await storage.get("huge")).toBeUndefined();

    const d = new MemoryDedupeStorage(60_000, 1000, 4096);
    for (let i = 0; i < 8; i++)
      await d.set(`k${i}`, { response: new Response(new Uint8Array(1024)), timestamp: Date.now() });
    expect(d.byteSize).toBe(4096);
    expect((await d.stats()).totalEntries).toBe(4);
  });

  it("memory held after hits stays at the stored size (no tee copies)", async () => {
    const storage = new MemoryCacheStorage();
    const c = createClient({
      transport: async () =>
        new Response(new Uint8Array(256 * 1024), { headers: { "cache-control": "max-age=60" } }),
      plugins: [cache({ storage })]
    });
    await c.get("https://x.test/m", { responseType: "arrayBuffer" });
    await tick();
    for (let i = 0; i < 5; i++) await c.get("https://x.test/m", { responseType: "arrayBuffer" });
    expect(storage.byteSize).toBe(256 * 1024);
  });
});

describe("url and redirected", () => {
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
          return fetched(
            '{"v":1}',
            { headers: { "cache-control": "max-age=60", "content-type": "application/json" } },
            "https://api.test/final",
            true
          );
        },
        plugins: [inspect, make()]
      });
      await c.get("https://api.test/start");
      await tick();
      await c.get("https://api.test/start");
      expect(calls).toBe(1);
      expect(seen[1]!.text).toBe('{"v":1}');
      expect(seen[1]!.url).toBe("https://api.test/final");
      expect(seen[1]!.redirected).toBe(true);
    });
  }

  it("MemoryCacheStorage / MemoryDedupeStorage get() keep url / redirected", async () => {
    const cs = new MemoryCacheStorage();
    await cs.set("k", fetched("x", {}, "https://api.test/a", true));
    const hit = await cs.get("k");
    expect([hit!.url, hit!.redirected, await hit!.text()]).toEqual([
      "https://api.test/a",
      true,
      "x"
    ]);
    const ds = new MemoryDedupeStorage();
    await ds.set("k", {
      response: fetched("y", {}, "https://api.test/b", false),
      timestamp: Date.now()
    });
    const entry = await ds.get("k");
    expect([entry!.response.url, entry!.response.redirected, await entry!.response.text()]).toEqual(
      ["https://api.test/b", false, "y"]
    );
  });
});

describe("clones", () => {
  it("clone() of a cache hit, and followers that join a cache hit in flight, keep url / redirected", async () => {
    let calls = 0;
    const seen: Array<{ url: string; cloneUrl: string; redirected: boolean }> = [];
    const inspect: Middleware = async (ctx, next) => {
      await next();
      seen.push({
        url: ctx.res!.url,
        cloneUrl: ctx.res!.clone().url,
        redirected: ctx.res!.redirected
      });
    };
    const c = createClient({
      transport: async () => {
        calls++;
        await tick(20);
        return fetched(
          "x",
          { headers: { "cache-control": "max-age=60" } },
          "https://api.test/final",
          true
        );
      },
      plugins: [inspect, dedupe(), cache()]
    });
    await c.get("https://api.test/h", { responseType: "text" });
    await tick();
    seen.length = 0;
    await Promise.all([1, 2, 3].map(() => c.get("https://api.test/h", { responseType: "text" })));
    expect(calls).toBe(1);
    expect(seen).toEqual(
      Array(3).fill({
        url: "https://api.test/final",
        cloneUrl: "https://api.test/final",
        redirected: true
      })
    );
  });
});
