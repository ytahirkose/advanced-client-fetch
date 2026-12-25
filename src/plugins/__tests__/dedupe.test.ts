import { afterEach, describe, expect, it, vi } from "vitest";
import type { Middleware } from "../../core/index";
import { createClient, isAbortError } from "../../core/index";
import type { DedupeEntry } from "../dedupe/options";
import type { DedupeStorage } from "../index";
import {
  cache,
  cacheWithSWR,
  dedupe,
  dedupeWithBody,
  dedupeWithCustomKey,
  defaultDedupeKeyGenerator,
  getDedupeStats,
  idempotencyKey,
  MemoryDedupeStorage,
  retry
} from "../index";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

const delayed = (body: string, ms = 5) =>
  new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(body)), ms));

const withTimeout = <T>(p: Promise<T>, ms = 1000) =>
  Promise.race([p, new Promise<"HANG">((r) => setTimeout(() => r("HANG"), ms))]);

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/**
 * Requests are kept alive like a real fetch keeps its request while the body streams (undici links
 * `Request.signal` to its source through a WeakRef, so a collected Request stops following it).
 */
const held: Request[] = [];

const cases: Array<[string, () => Middleware[], "post" | "delete"]> = [
  ["POST, dedupeWithBody()", () => [dedupeWithBody()], "post"],
  ["DELETE, dedupeWithBody()", () => [dedupeWithBody()], "delete"],
  ["POST, idempotencyKey() + dedupeWithBody()", () => [idempotencyKey(), dedupeWithBody()], "post"]
];

const fileServer = () => {
  const seen: string[] = [];
  const next = async (req: Request) => {
    seen.push(req.headers.get("range") ?? req.headers.get("if-none-match") ?? "-");
    await tick(5);
    const range = /bytes=(\d+)-(\d+)/.exec(req.headers.get("range") ?? "");
    const data = "0123456789abcdefghij";
    if (range)
      return new Response(data.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 });
    if (req.headers.has("if-none-match")) return new Response(null, { status: 304 });
    return new Response(data);
  };
  return { seen, next };
};

const tenant = (extra: Record<string, string> = {}) => {
  const state = { calls: 0 };
  const next = async (req: Request) => {
    state.calls++;
    const t = req.headers.get("x-tenant");
    await tick(5);
    return new Response(`tenant ${t}`, {
      headers: { vary: "Accept-Encoding, X-Tenant", ...extra }
    });
  };
  return { state, next };
};

describe("safe defaults", () => {
  it("never shares or caches POST requests by default", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe()],
      transport: async () => {
        calls++;
        return delayed(`r${calls}`);
      }
    });
    await Promise.all([
      client.post("https://api.example.com/orders", { a: 1 }),
      client.post("https://api.example.com/orders", { a: 1 })
    ]);
    await client.post("https://api.example.com/orders", { a: 1 });
    expect(calls).toBe(3);
  });

  it("shares in-flight GETs but does not cache completed responses unless maxAge is set", async () => {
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
      client.get("https://api.example.com/x"),
      client.get("https://api.example.com/x")
    ]);
    expect(calls).toBe(1);
    expect([a.data, b.data]).toEqual(["r1", "r1"]);
    const c = await client.get("https://api.example.com/x");
    expect(c.data).toBe("r2");
    expect(await getDedupeStats(storage)).toEqual({
      totalEntries: 0,
      pendingRequests: 0,
      cacheHits: 1
    });
  });

  it("opt-in maxAge caches only safe methods", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe({ maxAge: 10000, methods: ["GET", "POST"] })],
      transport: async () => new Response(`r${++calls}`)
    });
    await client.get("https://api.example.com/x");
    expect((await client.get("https://api.example.com/x")).data).toBe("r1");
    await client.post("https://api.example.com/x", "same");
    await client.post("https://api.example.com/x", "same");
    expect(calls).toBe(3);
  });

  it("dedupeWithBody keys on the actual body", async () => {
    const bodies: string[] = [];
    const client = createClient({
      plugins: [dedupeWithBody()],
      transport: async (req) => {
        bodies.push(await req.text());
        return delayed("ok");
      }
    });
    await Promise.all([
      client.post("https://api.example.com/q", { q: 1 }),
      client.post("https://api.example.com/q", { q: 1 }),
      client.post("https://api.example.com/q", { q: 2 })
    ]);
    expect(bodies.sort()).toEqual(['{"q":1}', '{"q":2}']);
  });
});

describe("default key", () => {
  it("never merges concurrent GETs that carry different credentials", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe()],
      transport: async (req) => {
        calls++;
        return delayed(`for:${req.headers.get("authorization")}`);
      }
    });
    const [alice, bob, alice2] = await Promise.all([
      client.text("https://api.example.com/me", { headers: { Authorization: "Bearer alice" } }),
      client.text("https://api.example.com/me", { headers: { Authorization: "Bearer bob" } }),
      client.text("https://api.example.com/me", { headers: { Authorization: "Bearer alice" } })
    ]);
    expect(alice.data).toBe("for:Bearer alice");
    expect(bob.data).toBe("for:Bearer bob");
    expect(alice2.data).toBe("for:Bearer alice");
    expect(calls).toBe(2);
  });

  it("separates cookies, API keys and Accept, and never exposes raw header values in the key", () => {
    const key = (headers: Record<string, string>) =>
      defaultDedupeKeyGenerator(new Request("https://api.example.com/x", { headers }));
    expect(key({ cookie: "sid=1" })).not.toBe(key({ cookie: "sid=2" }));
    expect(key({ "x-api-key": "a" })).not.toBe(key({ "x-api-key": "b" }));
    expect(key({ accept: "application/json" })).not.toBe(key({ accept: "text/html" }));
    expect(key({ "x-trace": "1" })).toBe(key({ "x-trace": "2" }));
    expect(key({ authorization: "Bearer super-secret" })).not.toContain("super-secret");
  });

  it("dedupeWithBody also keys on credentials", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupeWithBody()],
      transport: async () => {
        calls++;
        return delayed(`r${calls}`);
      }
    });
    await Promise.all([
      client.post(
        "https://api.example.com/q",
        { a: 1 },
        { headers: { Authorization: "Bearer a" } }
      ),
      client.post("https://api.example.com/q", { a: 1 }, { headers: { Authorization: "Bearer b" } })
    ]);
    expect(calls).toBe(2);
  });
});

describe("shared calls", () => {
  const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) }
    });

  /** Transport that resolves after `ms` unless the request signal aborts first */
  const slow = (ms: number, onAbort?: () => void) => (req: Request) =>
    new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(json({ ok: true })), ms);
      req.signal.addEventListener("abort", () => {
        clearTimeout(t);
        onAbort?.();
        reject(req.signal.reason ?? new DOMException("aborted", "AbortError"));
      });
    });

  it("retry() outside dedupe() does not hang on a retryable status (preset order)", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 2, minDelay: 1, maxDelay: 2 }), dedupe()],
      transport: async () => (++calls < 2 ? new Response("busy", { status: 503 }) : json({ v: 1 }))
    });
    const res = await withTimeout(client.get("https://api.test/r"));
    expect(res).not.toBe("HANG");
    expect((res as any).data).toEqual({ v: 1 });
    expect(calls).toBe(2);
  });

  it("one caller's abort rejects only that caller; others still get the response", async () => {
    let transportAborted = false;
    const client = createClient({
      plugins: [dedupe()],
      transport: slow(40, () => (transportAborted = true))
    });
    const leader = new AbortController();
    const a = client.get("https://api.test/x", { signal: leader.signal });
    const b = client.get("https://api.test/x");
    setTimeout(() => leader.abort(), 5);
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe("rejected");
    expect(isAbortError((ra as PromiseRejectedResult).reason)).toBe(true);
    expect(rb.status).toBe("fulfilled");
    expect((rb as PromiseFulfilledResult<any>).value.data).toEqual({ ok: true });
    expect(transportAborted).toBe(false);
  });

  it("a short timeout on the leader does not fail a follower without timeout", async () => {
    const client = createClient({ plugins: [dedupe()], transport: slow(40) });
    const a = client.get("https://api.test/t", { timeout: 10 });
    const b = client.get("https://api.test/t");
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe("rejected");
    expect(rb.status).toBe("fulfilled");
  });

  it("an aborted follower rejects promptly and the leader is unaffected", async () => {
    const client = createClient({ plugins: [dedupe()], transport: slow(80) });
    const a = client.get("https://api.test/f");
    const follower = new AbortController();
    const b = client.get("https://api.test/f", { signal: follower.signal });
    const started = Date.now();
    setTimeout(() => follower.abort(), 5);
    await expect(b).rejects.toSatisfy(isAbortError);
    expect(Date.now() - started).toBeLessThan(60);
    await expect(a).resolves.toMatchObject({ data: { ok: true } });
  });

  it("the shared request is aborted once every caller aborted", async () => {
    let transportAborted = false;
    const client = createClient({
      plugins: [dedupe()],
      transport: slow(100, () => (transportAborted = true))
    });
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p = Promise.allSettled([
      client.get("https://api.test/all", { signal: c1.signal }),
      client.get("https://api.test/all", { signal: c2.signal })
    ]);
    setTimeout(() => {
      c1.abort();
      c2.abort();
    }, 5);
    const results = await p;
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    expect(transportAborted).toBe(true);
  });

  it("a single caller gets the original response (no unread tee branch) and SSE is never shared", async () => {
    let seen: Response | undefined;
    const client = createClient({
      plugins: [dedupe()],
      transport: async () => {
        seen = json({ a: 1 });
        // A single caller must read the original body: cloning would leave an unread tee branch
        seen.clone = () => {
          throw new Error("cloned");
        };
        return seen;
      }
    });
    const res = await client.get<Response>("https://api.test/one", { responseType: "document" });
    expect(await res.data.json()).toEqual({ a: 1 });
    expect(seen!.bodyUsed).toBe(true);

    let calls = 0;
    const sse = createClient({
      plugins: [dedupe()],
      transport: async () => {
        calls++;
        return new Response("data: x\n\n", { headers: { "content-type": "text/event-stream" } });
      }
    });
    const read = async () => {
      const out: string[] = [];
      for await (const ev of sse.sse("https://api.test/sse")) out.push(ev.data);
      return out;
    };
    const [x, y] = await Promise.all([read(), read()]);
    expect(x).toEqual(["x"]);
    expect(y).toEqual(["x"]);
    expect(calls).toBe(2);
  });

  it("cache + retry + dedupe preset-like stack still works", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 1, minDelay: 1, maxDelay: 1 }), cache(), dedupe()],
      transport: async () =>
        ++calls === 1 ? new Response("x", { status: 503 }) : json({ v: calls })
    });
    const res = await withTimeout(client.get("https://api.test/c"));
    expect((res as any).data).toEqual({ v: 2 });
  });
});

describe("aborted calls", () => {
  it("dedupe: a fresh request does not join a call aborted by all its callers; aborted callers send nothing", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe()],
      transport: (req) =>
        new Promise<Response>((resolve, reject) => {
          calls++;
          const t = setTimeout(() => resolve(new Response("ok")), 20);
          req.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              reject(req.signal.reason);
            },
            { once: true }
          );
        })
    });
    const c = new AbortController();
    const p1 = client.get("https://api.test/d", { signal: c.signal });
    await new Promise((r) => setTimeout(r, 1));
    c.abort();
    await expect(p1).rejects.toBeDefined();
    await expect(client.get("https://api.test/d")).resolves.toMatchObject({ status: 200 });

    const before = calls;
    const pre = new AbortController();
    pre.abort();
    await expect(client.get("https://api.test/e", { signal: pre.signal })).rejects.toBeDefined();
    expect(calls).toBe(before);
  });
});

describe("body reads", () => {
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
    req.signal.addEventListener(
      "abort",
      () => {
        state.aborted++;
        try {
          ctrl.error(req.signal.reason);
        } catch {
          /* closed */
        }
      },
      { once: true }
    );
    return new Response(body, { headers: { "content-type": "application/json" } });
  };

  it("client timeout aborts a stalled body read (one caller)", async () => {
    const state = { aborted: 0, calls: 0 };
    const client = createClient({
      plugins: [dedupe()],
      timeout: 100,
      transport: stallingTransport(state)
    });
    const started = Date.now();
    await expect(client.get("https://api.test/stall")).rejects.toMatchObject({
      name: expect.stringMatching(/Timeout|Abort/)
    });
    expect(Date.now() - started).toBeLessThan(1000);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.aborted).toBe(1);
  });

  it("caller signal aborts a stalled body read (one caller)", async () => {
    const state = { aborted: 0, calls: 0 };
    const client = createClient({ plugins: [dedupe()], transport: stallingTransport(state) });
    const c = new AbortController();
    setTimeout(() => c.abort(), 50);
    await expect(client.get("https://api.test/stall", { signal: c.signal })).rejects.toBeDefined();
    await new Promise((r) => setTimeout(r, 10));
    expect(state.aborted).toBe(1);
  });

  it("several callers: each timeout/abort rejects only its caller; the shared call is aborted after the last", async () => {
    const state = { aborted: 0, calls: 0 };
    const client = createClient({ plugins: [dedupe()], transport: stallingTransport(state) });
    const a = new AbortController();
    const b = new AbortController();
    const pa = client.get("https://api.test/stall", { signal: a.signal }).catch((e) => e);
    const pb = client.get("https://api.test/stall", { signal: b.signal }).catch((e) => e);
    const pc = client.get("https://api.test/stall", { timeout: 120 }).catch((e) => e);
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

  it("a caller without a signal keeps its body when another caller aborts", async () => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const client = createClient({
      plugins: [dedupe()],
      transport: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              ctrl = c;
              c.enqueue(new TextEncoder().encode('{"a":'));
            }
          }),
          {
            headers: { "content-type": "application/json" }
          }
        )
    });
    const a = new AbortController();
    const pa = client.get("https://api.test/s2", { signal: a.signal }).catch((e) => e);
    const pb = client.get("https://api.test/s2");
    await new Promise((r) => setTimeout(r, 20));
    a.abort();
    await pa;
    ctrl.enqueue(new TextEncoder().encode("1}"));
    ctrl.close();
    expect((await pb).data).toEqual({ a: 1 });
  });
});

describe("complete bodies only", () => {
  const json = (body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json", ...headers }
    });

  /** 200 OK whose JSON body never ends (errors when the request is aborted) */
  const stalled = (req: Request): Response => {
    held.push(req);
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"v":'));
          // like fetch: an already-aborted request fails at once
          if (req.signal.aborted) {
            c.error(req.signal.reason);
            return;
          }
          req.signal.addEventListener("abort", () => {
            try {
              c.error(req.signal.reason);
            } catch {
              // already closed
            }
          });
        }
      }),
      { headers: { "content-type": "application/json" } }
    );
  };

  it("a body read that timed out is not replayed to later callers", async () => {
    let calls = 0;
    const c = createClient({
      transport: async (req) => (++calls === 1 ? stalled(req) : json({ v: 2 })),
      plugins: [dedupe({ maxAge: 60_000 })]
    });
    await expect(c.get("https://x.test/a", { timeout: 50 })).rejects.toMatchObject({
      name: "TimeoutError"
    });
    const second = await c.get("https://x.test/a");
    expect(second.data).toEqual({ v: 2 });
    await tick();
    const third = await c.get("https://x.test/a");
    expect(third.data).toEqual({ v: 2 });
    expect(calls).toBe(2);
  });

  it("bodies above maxEntryBytes are not kept", async () => {
    let calls = 0;
    const c = createClient({
      transport: async () => {
        calls++;
        return new Response("x".repeat(2048));
      },
      plugins: [dedupe({ maxAge: 60_000, maxEntryBytes: 1024 })]
    });
    await c.get("https://x.test/big", { responseType: "text" });
    await tick();
    await c.get("https://x.test/big", { responseType: "text" });
    expect(calls).toBe(2);
  });
});

describe("Set-Cookie and no-store with maxAge", () => {
  for (const [label, headers] of [
    ["Set-Cookie", { "set-cookie": "sid=abc; HttpOnly" }],
    ["Cache-Control: no-store", { "cache-control": "no-store" }]
  ] as Array<[string, Record<string, string>]>) {
    it(`${label}: later callers get their own response`, async () => {
      let calls = 0;
      const c = createClient({
        transport: async () => new Response(`r${++calls}`, { headers }),
        plugins: [dedupe({ maxAge: 60_000 })]
      });
      expect((await c.get("https://api.test/x", { responseType: "text" })).data).toBe("r1");
      await tick();
      expect((await c.get("https://api.test/x", { responseType: "text" })).data).toBe("r2");
    });
  }

  it("ordinary 2xx responses are still reused within maxAge", async () => {
    let calls = 0;
    const c = createClient({
      transport: async () =>
        new Response(`r${++calls}`, { headers: { "cache-control": "max-age=0" } }),
      plugins: [dedupe({ maxAge: 60_000 })]
    });
    await c.get("https://api.test/y", { responseType: "text" });
    await tick();
    expect((await c.get("https://api.test/y", { responseType: "text" })).data).toBe("r1");
  });
});

describe("reuse rules shared with cache()", () => {
  const variants: Array<[string, Record<string, string>, boolean]> = [
    ["plain", {}, true],
    ["Vary: Origin", { vary: "Origin" }, true],
    ["Set-Cookie", { "set-cookie": "a=1" }, false],
    ["no-store", { "cache-control": "max-age=60, no-store" }, false],
    ["private", { "cache-control": "private, max-age=60" }, false],
    ['private="set-cookie"', { "cache-control": 'max-age=60, private="set-cookie"' }, false],
    ["no-cache", { "cache-control": "no-cache, max-age=60" }, false],
    ["Vary: *", { vary: "*" }, false],
    ["quoted extension (fail closed)", { "cache-control": 'max-age=60, foo="a,no-store"' }, false],
    ["private; max-age=60", { "cache-control": "private; max-age=60" }, false],
    ["no-store; max-age=60", { "cache-control": "no-store; max-age=60" }, false],
    ["max-age=60; no-store", { "cache-control": "max-age=60; no-store" }, false],
    ["no-cache; no-store", { "cache-control": "no-cache; no-store" }, false],
    ["private;", { "cache-control": "private;" }, false],
    ["max-age=60 private", { "cache-control": "max-age=60 private" }, false],
    ['"no-store"', { "cache-control": '"no-store"' }, false],
    ["NO-CACHE upper case", { "cache-control": "NO-CACHE" }, false]
  ];

  for (const [label, headers, reusable] of variants) {
    it(`${label}: ${reusable ? "reused" : "not reused"} by cache(), cacheWithSWR() and dedupe({ maxAge }) alike`, async () => {
      for (const make of [
        () => cache(),
        () => cacheWithSWR({ ttl: 60_000 }),
        () => dedupe({ maxAge: 60_000 })
      ]) {
        let calls = 0;
        const c = createClient({
          transport: async () =>
            new Response(`r${++calls}`, { headers: { "cache-control": "max-age=60", ...headers } }),
          plugins: [make()]
        });
        await c.get("https://api.test/v", { responseType: "text" });
        await tick();
        await c.get("https://api.test/v", { responseType: "text" });
        expect(calls).toBe(reusable ? 1 : 2);
      }
    });
  }
});

describe("Set-Cookie for callers in flight", () => {
  it("each follower sends its own request (not deduplicated again); ordinary responses: one call", async () => {
    let calls = 0;
    let cookies = true;
    const c = createClient({
      transport: async () => {
        const n = ++calls;
        await tick(30);
        return new Response(`r${n}`, cookies ? { headers: { "set-cookie": `sid=${n}` } } : {});
      },
      plugins: [dedupe()]
    });
    const got = await Promise.all(
      [1, 2, 3].map(() => c.get("https://api.test/s", { responseType: "text" }))
    );
    expect(calls).toBe(3);
    expect(new Set(got.map((r) => r.headers["set-cookie"])).size).toBe(3);
    for (const r of got) expect(r.headers["set-cookie"]).toBe(`sid=${r.data.slice(1)}`);

    cookies = false;
    calls = 0;
    const plain = await Promise.all(
      [1, 2, 3].map(() => c.get("https://api.test/p", { responseType: "text" }))
    );
    expect(calls).toBe(1);
    expect(plain.map((r) => r.data)).toEqual(["r1", "r1", "r1"]);
  });

  it("a follower's own request keeps its own timeout and abort; the leader is unaffected", async () => {
    let calls = 0;
    const c = createClient({
      transport: async (req: Request) => {
        const n = ++calls;
        if (n === 1) {
          await tick(30);
          return new Response("leader", { headers: { "set-cookie": "sid=1" } });
        }
        // the followers' own requests stall until their own signal fires
        return new Promise<Response>((_, reject) => {
          req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true });
        });
      },
      plugins: [dedupe()]
    });
    const user = new AbortController();
    const leader = c.get("https://api.test/t", { responseType: "text" });
    await tick(5);
    const timed = c.get("https://api.test/t", { responseType: "text", timeout: 120 });
    const aborted = c.get("https://api.test/t", { responseType: "text", signal: user.signal });
    setTimeout(() => user.abort(), 80);
    const [l, t, a] = await Promise.allSettled([leader, timed, aborted]);
    expect(l.status === "fulfilled" && l.value.data).toBe("leader");
    expect(t.status).toBe("rejected");
    expect((t as PromiseRejectedResult).reason.name).toMatch(/Timeout/);
    expect(a.status).toBe("rejected");
    expect((a as PromiseRejectedResult).reason.name).not.toMatch(/Timeout/);
    expect(calls).toBe(3);
  });
});

describe("unsafe methods", () => {
  for (const [label, plugins, verb] of cases) {
    it(`${label}: 3 concurrent identical requests with a Set-Cookie response = 1 server hit`, async () => {
      let calls = 0;
      const keys = new Set<string | null>();
      const c = createClient({
        transport: async (req: Request) => {
          calls++;
          keys.add(req.headers.get("idempotency-key"));
          await tick(30);
          return new Response('{"ok":true}', {
            headers: { "set-cookie": `sid=${calls}`, "content-type": "application/json" }
          });
        },
        plugins: plugins()
      });
      const send = () =>
        verb === "post"
          ? c.post("https://api.test/orders", { n: 1 })
          : c.delete("https://api.test/orders/1");
      const got = await Promise.all([send(), send(), send()]);
      expect(calls).toBe(1);
      expect(keys.size).toBe(1);
      expect(got.map((r) => r.data.ok)).toEqual([true, true, true]);
    });
  }
});

describe("Range and conditional requests", () => {
  const variants: Array<[string, () => Middleware]> = [
    ["dedupe()", () => dedupe()],
    ["dedupe({ maxAge })", () => dedupe({ maxAge: 60_000 })],
    ["dedupeWithCustomKey(url)", () => dedupeWithCustomKey((r) => r.url)]
  ];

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

  /** Client whose transport answers like a server that supports Range and If-None-Match */
  function fileClient(plugins: Middleware[]) {
    const state = { calls: 0 };
    const client = createClient({
      transport: async (req: Request) => {
        state.calls++;
        await tick(5);
        const range = /bytes=(\d+)-(\d+)/.exec(req.headers.get("range") ?? "");
        const data = "0123456789abcdefghij";
        if (range)
          return new Response(data.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 });
        if (req.headers.get("if-none-match") === '"v1"') return new Response(null, { status: 304 });
        return new Response(data);
      },
      plugins
    });
    const get = async (headers: Record<string, string> = {}) => {
      const res = await client
        .get(URL_, { headers, responseType: "raw", throwHttpErrors: false } as any)
        .catch((e: any) => e);
      const raw: Response = res.response ?? res.data ?? res;
      return raw;
    };
    return { state, client, get };
  }

  for (const [name, make] of variants) {
    it(`${name}: parallel ranges and a plain GET each get their own bytes`, async () => {
      const mw = make();
      const { seen, next } = fileServer();
      const all = await Promise.all([
        run(mw, { range: "bytes=0-9" }, next),
        run(mw, { range: "bytes=10-19" }, next),
        run(mw, {}, next),
        run(mw, { "if-none-match": '"v1"' }, next),
        run(mw, { range: "bytes=0-9" }, next)
      ]);
      expect(await Promise.all(all.map(async (r) => `${r.status} ${await r.text()}`))).toEqual([
        "206 0123456789",
        "206 abcdefghij",
        "200 0123456789abcdefghij",
        "304 ",
        "206 0123456789"
      ]);
      expect(seen.length).toBe(4); // identical ranges still share one call
      await tick();
      expect((await run(mw, {}, next)).status).toBe(200);
      expect((await run(mw, { "if-none-match": '"v1"' }, next)).status).toBe(304);
    });
  }

  it("an unsolicited 206 is never stored", async () => {
    const mw = dedupe({ maxAge: 60_000 });
    let calls = 0;
    const next = async () => new Response("part", { status: ++calls === 1 ? 206 : 200 });
    await run(mw, {}, next);
    await tick();
    expect((await run(mw, {}, next)).status).toBe(200);
  });

  it("works through the client", async () => {
    const { state, get } = fileClient([dedupe()]);
    await Promise.all([get({ range: "bytes=0-4" }), get({ range: "bytes=5-9" }), get()]);
    expect(state.calls).toBe(3);
  });
});

describe("Vary", () => {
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

  it("in flight: callers with another value send their own request, equal ones share", async () => {
    const mw = dedupe();
    const { state, next } = tenant();
    const got = await Promise.all(
      ["a", "b", "a", "b"].map((t) => run(mw, { "x-tenant": t }, next))
    );
    expect(await Promise.all(got.map((r) => r.text()))).toEqual([
      "tenant a",
      "tenant b",
      "tenant a",
      "tenant b"
    ]);
    expect(state.calls).toBe(3);
  });

  it("in flight with Set-Cookie: one receiver, no caller gets a foreign variant", async () => {
    const mw = dedupe();
    const { state, next } = tenant({ "set-cookie": "sid=1" });
    const got = await Promise.all(["a", "b", "a"].map((t) => run(mw, { "x-tenant": t }, next)));
    expect(await Promise.all(got.map((r) => r.text()))).toEqual([
      "tenant a",
      "tenant b",
      "tenant a"
    ]);
    expect(state.calls).toBe(3);
  });

  it("an aborted leader never hands its variant to a remaining caller", async () => {
    const mw = dedupe();
    const { next } = tenant();
    const abort = new AbortController();
    const ctx: any = {
      req: new Request(URL_, { headers: { "x-tenant": "a" } }),
      meta: {},
      options: {},
      signal: abort.signal
    };
    const leader = mw(ctx, async (inner?: any) => {
      inner.res = await next(inner.req);
    });
    const leaderFailed = expect(leader).rejects.toThrow();
    const follower = run(mw, { "x-tenant": "b" }, next);
    await tick(1);
    abort.abort();
    await leaderFailed;
    expect(await (await follower).text()).toBe("tenant b");
  });

  it("maxAge: a stored response is reused only for equal values", async () => {
    const mw = dedupe({ maxAge: 60_000 });
    const { state, next } = tenant();
    const texts: string[] = [];
    for (const t of ["a", "a", "b", "b"]) {
      texts.push(await (await run(mw, { "x-tenant": t }, next)).text());
      await tick();
    }
    expect(texts).toEqual(["tenant a", "tenant a", "tenant b", "tenant b"]);
    expect(state.calls).toBe(2);
  });

  it("maxAge: a header added further in does not make the leader its own stranger", async () => {
    const mw = dedupe({ maxAge: 60_000 });
    let calls = 0;
    const next = async (req: Request) => {
      calls++;
      req.headers.set("x-trace", String(calls));
      await tick(5);
      return new Response("ok", { headers: { vary: "x-trace" } });
    };
    await Promise.all([run(mw, {}, next), run(mw, {}, next)]);
    await tick();
    await run(mw, {}, next);
    expect(calls).toBe(1);
  });

  it("maxAge: a storage that drops `variant` is never trusted with a Vary response", async () => {
    const map = new Map<string, DedupeEntry>();
    const storage: DedupeStorage = {
      get: async (k) => map.get(k),
      set: async (k, e) => void map.set(k, { response: e.response, timestamp: e.timestamp }),
      delete: async (k) => void map.delete(k),
      clear: async () => map.clear()
    };
    const mw = dedupe({ maxAge: 60_000, storage });
    const { next } = tenant();
    await run(mw, { "x-tenant": "a" }, next);
    await tick();
    expect(await (await run(mw, { "x-tenant": "b" }, next)).text()).toBe("tenant b");
  });

  it("unsafe methods are still sent once", async () => {
    const mw = dedupeWithBody();
    const { state, next } = tenant();
    await Promise.all([1, 2, 3].map(() => run(mw, { "x-tenant": "a" }, next, "DELETE")));
    expect(state.calls).toBe(1);
  });
});

describe("request Cache-Control and failures", () => {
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

  it("no-cache skips the stored response, and the fresh one replaces it", async () => {
    const mw = dedupe({ maxAge: 60_000 });
    let calls = 0;
    const next = async () => new Response(String(++calls));
    const text = async (h = {}) => {
      const t = await (await run(mw, h, next)).text();
      await tick();
      return t;
    };
    expect([
      await text(),
      await text(),
      await text({ "cache-control": "no-cache" }),
      await text()
    ]).toEqual(["1", "1", "2", "2"]);
  });

  it("no-cache does not join a concurrent request that an inner cache answers", async () => {
    let calls = 0;
    const c = createClient({
      transport: async () => {
        await tick(5);
        return new Response(`r${++calls}`, { headers: { "cache-control": "max-age=60" } });
      },
      plugins: [dedupe(), cache()]
    });
    const get = async (headers = {}) => (await c.get(URL_, { headers, responseType: "text" })).data;
    await get();
    await tick();
    expect(
      await Promise.all([
        get(),
        get({ "cache-control": "no-cache" }),
        get({ "cache-control": "no-cache" })
      ])
    ).toEqual(["r1", "r2", "r2"]);
  });

  it("a body consumed further in rejects every caller instead of hanging", async () => {
    const mw = dedupe();
    const next = async () => {
      const res = new Response("x");
      await tick(5);
      await res.text();
      return res;
    };
    const settled = await Promise.race([
      Promise.allSettled([run(mw, {}, next), run(mw, {}, next)]),
      tick(1000).then(() => "hang")
    ]);
    expect(settled).not.toBe("hang");
    expect((settled as PromiseSettledResult<Response>[]).map((r) => r.status)).toEqual([
      "rejected",
      "rejected"
    ]);
  });

  it("a minimal response object of a custom transport (headers without has()) is handed out", async () => {
    const mw = dedupe();
    const fake = {
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: null
    } as unknown as Response;
    expect(await Promise.race([run(mw, {}, async () => fake), tick(500)])).toBe(fake);
  });
});

describe("with cache()", () => {
  const URL_ = "https://api.test/x";

  it("dedupe outside cache: a cache: false request does not join a cached one", async () => {
    let n = 0;
    const c = createClient({
      transport: async () => new Response(String(++n)),
      plugins: [dedupe(), cache({ ttl: 60_000 })]
    });
    await c.get(URL_, { responseType: "text" });
    const [a, b] = await Promise.all([
      c.get(URL_, { responseType: "text" }),
      c.get(URL_, { responseType: "text", cache: false } as any)
    ]);
    expect([a.data, b.data]).toEqual(["1", "2"]);
  });
});

describe("key collisions", () => {
  // Two URLs with the same 64-bit FNV-1a hash of the former default key
  const [first, second] = [
    "9xn7qd4r2yhjdiwrnf6vqvocoux1ly5swfrcfw4j8bd9l1thns53pg8nkyufj8cawem30eyiauyrgvszpjvqdflculxz77jcofrjlh2oykggpjmscdo8r38k",
    "9xn7qdjf150ediwrnf6vqvocr3jpsvy9k77gh1v65kvnzptbbqxqpl115wrgj8cawelc946eauyrgvszpjvqdflculxz77jcy3m2hj2oykggpjmscdo8r38k"
  ].map((q) => `https://api.test/search?q=${q}`) as [string, string];

  it("two different URLs never share a response", async () => {
    expect(defaultDedupeKeyGenerator(new Request(first))).not.toBe(
      defaultDedupeKeyGenerator(new Request(second))
    );
    const client = createClient({
      plugins: [dedupe()],
      transport: async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return new Response(request.url);
      }
    });
    const [a, b] = await Promise.all(
      [first, second].map((url) => client.get(url, { responseType: "text" }))
    );
    expect([a!.data, b!.data]).toEqual([first, second]);
  });
});

describe("requests that must stay apart", () => {
  it("maxRedirects: 0 does not share its 3xx with a caller that follows redirects", async () => {
    const client = createClient({
      validateStatus: () => true,
      plugins: [dedupe()],
      transport: async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return new Response(null, { status: request.redirect === "manual" ? 302 : 204 });
      }
    });
    const url = "https://api.test/moved";
    const [manual, followed] = await Promise.all([
      client.get(url, { maxRedirects: 0 }),
      client.get(url)
    ]);
    expect([manual.status, followed.status]).toEqual([302, 204]);
  });

  it("a failing maxAge storage does not fail the request", async () => {
    const down = async (): Promise<never> => {
      throw new Error("storage down");
    };
    const client = createClient({
      plugins: [
        dedupe({ maxAge: 1000, storage: { get: down, set: down, delete: down, clear: down } })
      ],
      transport: async () => new Response("ok")
    });
    expect((await client.get("https://api.test/x")).data).toBe("ok");
  });
});
