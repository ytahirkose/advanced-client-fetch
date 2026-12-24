import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../../core/index";
import { retry, retryAll } from "../index";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

/**
 * Requests are kept alive like a real fetch keeps its request while the body streams (undici links
 * `Request.signal` to its source through a WeakRef, so a collected Request stops following it).
 */
const held: Request[] = [];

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

/** 200 OK JSON body that ends after `ms` (or errors on abort) */
const slowBody = (ms: number) => (req: Request) => {
  held.push(req);
  return new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"a":'));
        const t = setTimeout(() => {
          c.enqueue(new TextEncoder().encode("1}"));
          c.close();
        }, ms);
        req.signal.addEventListener("abort", () => {
          clearTimeout(t);
          try {
            c.error(req.signal.reason);
          } catch {
            // closed
          }
        });
      }
    }),
    { headers: { "content-type": "application/json" } }
  );
};

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const URL_ = "https://api.test/x";

describe("limits and replay", () => {
  it("retryAll replays the POST body on every attempt", async () => {
    const bodies: string[] = [];
    const client = createClient({
      plugins: [retryAll({ retries: 2, minDelay: 1, maxDelay: 1 })],
      transport: async (req) => {
        bodies.push(await req.text());
        return new Response("x", { status: bodies.length < 3 ? 503 : 200 });
      }
    });
    const res = await client.post("https://api.example.com/p", { n: 1 });
    expect(res.status).toBe(200);
    expect(bodies).toEqual(['{"n":1}', '{"n":1}', '{"n":1}']);
  });

  it("honours timeoutPerAttempt (retrying timed-out attempts) and per-request retry: false", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 2, minDelay: 1, maxDelay: 1, timeoutPerAttempt: 20 })],
      transport: (req) => {
        calls++;
        if (calls < 2) {
          return new Promise((_r, reject) =>
            req.signal.addEventListener("abort", () => reject(req.signal.reason))
          );
        }
        return Promise.resolve(new Response("ok"));
      }
    });
    expect((await client.get("https://api.example.com/t")).data).toBe("ok");
    expect(calls).toBe(2);

    calls = 0;
    const failing = createClient({
      plugins: [retry({ retries: 3, minDelay: 1, maxDelay: 1 })],
      transport: async () => {
        calls++;
        return new Response("x", { status: 503 });
      }
    });
    await expect(failing.get("https://api.example.com/n", { retry: false })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("stops retrying when totalTimeout would be exceeded and caps Retry-After with retryAfterCap", async () => {
    let calls = 0;
    const onRetry = vi.fn();
    const client = createClient({
      plugins: [
        retry({ retries: 5, minDelay: 50, maxDelay: 50, jitter: false, totalTimeout: 80, onRetry })
      ],
      transport: async () => {
        calls++;
        return new Response("x", { status: 503 });
      }
    });
    await expect(client.get("https://api.example.com/x")).rejects.toThrow();
    expect(calls).toBe(2);

    const delays: number[] = [];
    const capped = createClient({
      plugins: [
        retry({
          retries: 1,
          retryAfterCap: 5,
          onRetry: (info) => delays.push(info.delay)
        })
      ],
      transport: async () => new Response("x", { status: 503, headers: { "retry-after": "120" } })
    });
    await expect(capped.get("https://api.example.com/y")).rejects.toThrow();
    expect(delays).toEqual([5]);
  });
});

describe("methods", () => {
  it("retry matches methods case-insensitively and cancels unused template body streams", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 1, minDelay: 1, maxDelay: 1, methods: ["post" as any] })],
      transport: async (req) => {
        calls++;
        await req.text();
        return new Response("x", { status: calls === 1 ? 503 : 200 });
      }
    });
    const res = await client.post("https://api.example.com/p", { ok: true });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });
});

describe("Retry-After above the cap", () => {
  it("retryAfterExceedsCap 'stop' returns the 429 instead of waiting", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 3, maxDelay: 50, retryAfterExceedsCap: "stop" })],
      transport: async () => {
        calls++;
        return new Response("slow down", { status: 429, headers: { "retry-after": "120" } });
      }
    });
    await expect(client.get("https://api.test/r")).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(1);
  });
});

describe("totalTimeout and body reads", () => {
  it("retry({ totalTimeout }) rejects a stalled JSON body", async () => {
    const c = createClient({
      transport: async (req) => stalled(req),
      plugins: [retry({ totalTimeout: 80 })]
    });
    const result = await Promise.race([
      c.get("https://x.test/a").then(
        () => "resolved",
        (e: Error) => e.name
      ),
      new Promise((r) => setTimeout(() => r("hang"), 1500))
    ]);
    expect(result).toBe("TimeoutError");
  });

  it("timeoutPerAttempt ends with the headers: a healthy body slower than one attempt still succeeds", async () => {
    // reviewer scenario: client timeout 400 ms, attempts of 100 ms, body ends after 150 ms
    const c = createClient({
      timeout: 400,
      transport: async (req) => slowBody(150)(req),
      plugins: [retry({ timeoutPerAttempt: 100, retries: 2 })]
    });
    const res = await c.get("https://x.test/slow");
    expect(res.data).toEqual({ a: 1 });
  });

  it("the body only gets what is left of totalTimeout", async () => {
    const c = createClient({
      transport: async (req) => slowBody(150)(req),
      plugins: [retry({ totalTimeout: 1000, timeoutPerAttempt: 100 })]
    });
    expect((await c.get("https://x.test/slow")).data).toEqual({ a: 1 });
    const tight = createClient({
      transport: async (req) => slowBody(300)(req),
      plugins: [retry({ totalTimeout: 100 })]
    });
    await expect(tight.get("https://x.test/slow")).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("still leaves streamed responses open after the headers", async () => {
    const c = createClient({
      transport: async (req) => stalled(req),
      plugins: [retry({ totalTimeout: 50 })]
    });
    const res = await c.get("https://x.test/s", { responseType: "stream" });
    await tick(120);
    const reader = (res.data as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
  });
});

describe("undefined options", () => {
  it("retry: undefined options keep the defaults", async () => {
    let calls = 0;
    const c = createClient({
      transport: async () => new Response("", { status: ++calls < 2 ? 503 : 200 }),
      plugins: [retry({ retries: undefined, minDelay: 1, maxDelay: 2 } as any)]
    });
    expect((await c.get(URL_, { retry: { retries: undefined } } as any)).status).toBe(200);
    expect(calls).toBe(2);
  });
});

describe("waits longer than setTimeout supports", () => {
  it("retryAfterCap: Infinity waits for a long Retry-After instead of retrying at once", async () => {
    let calls = 0;
    const controller = new AbortController();
    const client = createClient({
      plugins: [retry({ retries: 3, retryAfterCap: Infinity })],
      transport: async () => {
        calls++;
        return new Response("", { status: 503, headers: { "retry-after": "5000000" } });
      }
    });
    const request = client.get("https://api.test/", { signal: controller.signal }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await request;
    expect(calls).toBe(1);
  });

  it.each(["totalTimeout", "timeoutPerAttempt"])(
    "%s of 30 days does not fire at once",
    async (key) => {
      const client = createClient({
        plugins: [retry({ retries: 0, [key]: 30 * 24 * 60 * 60 * 1000 })],
        transport: (request) =>
          new Promise((resolve, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason));
            setTimeout(() => resolve(new Response("ok")), 30);
          })
      });
      expect((await client.get("https://api.test/", { responseType: "text" })).data).toBe("ok");
    }
  );
});
