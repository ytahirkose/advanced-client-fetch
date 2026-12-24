import { afterEach, describe, expect, it, vi } from "vitest";
import type { Metrics } from "../../core/index";
import { createClient, createSafeClient } from "../../core/index";
import { idempotencyKey, metrics, progress, retry, xsrf } from "../index";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

describe("metrics, progress, xsrf", () => {
  it("metrics reports the retry count", async () => {
    const collected: Metrics[] = [];
    let calls = 0;
    const client = createClient({
      plugins: [
        metrics({ onMetrics: (m) => collected.push(m) }),
        retry({ retries: 2, minDelay: 1, maxDelay: 1 })
      ],
      transport: async () => new Response("x", { status: ++calls < 3 ? 503 : 200 })
    });
    await client.get("https://api.example.com/m");
    expect(collected[0]!.retries).toBe(2);
  });

  it("progress plugin receives RequestOptions.onDownloadProgress with per-request state", async () => {
    const events: number[] = [];
    const client = createClient({
      plugins: [progress({ debounceInterval: 10000 })],
      transport: async () => new Response("0123456789", { headers: { "content-length": "10" } })
    });
    const res = await client.get("https://api.example.com/p", {
      onDownloadProgress: (e) => events.push(e.loaded)
    });
    expect(res.data).toBe("0123456789");
    // first chunk + final event, even with a huge debounce interval
    expect(events[events.length - 1]).toBe(10);

    const second: number[] = [];
    await client.get("https://api.example.com/p", {
      onDownloadProgress: (e) => second.push(e.loaded)
    });
    expect(second.length).toBeGreaterThan(0);
  });

  it("xsrf reads the token from document.cookie, sets the header, and never touches responses", async () => {
    (globalThis as any).document = { cookie: "other=1; XSRF-TOKEN=tok%3D1" };
    (globalThis as any).location = { origin: "https://app.example.com" };
    const seen: Request[] = [];
    const client = createClient({
      plugins: [xsrf()],
      transport: async (req) => {
        seen.push(req);
        return new Response("ok");
      }
    });
    const res = await client.post("https://app.example.com/api", { a: 1 });
    expect(seen[0]!.headers.get("x-xsrf-token")).toBe("tok=1");
    expect(res.headers["set-cookie"]).toBeUndefined();

    await client.post("https://evil.example.org/api", { a: 1 });
    expect(seen[1]!.headers.has("x-xsrf-token")).toBe(false);

    await client.post("https://app.example.com/api", {}, { xsrfHeaderName: "X-CSRF" });
    expect(seen[2]!.headers.get("x-csrf")).toBe("tok=1");
  });
});

describe("failing sinks", () => {
  it("a throwing metrics sink does not fail the request", async () => {
    const client = createClient({
      plugins: [
        metrics({
          onMetrics: () => {
            throw new Error("sink down");
          }
        })
      ],
      transport: async () => new Response("ok")
    });
    await expect(client.get("https://api.test/m")).resolves.toMatchObject({ status: 200 });
  });
});

describe("idempotencyKey", () => {
  it("adds one key per logical POST, reused across retries; keeps caller keys; skips GET", async () => {
    const keys: (string | null)[] = [];
    let n = 0;
    const client = createClient({
      plugins: [
        idempotencyKey(),
        retry({ retries: 2, minDelay: 1, maxDelay: 2, methods: ["POST"] })
      ],
      transport: async (req) => {
        keys.push(req.headers.get("idempotency-key"));
        return ++n === 1 ? new Response("busy", { status: 503 }) : new Response("ok");
      }
    });
    await client.post("https://api.test/pay", { a: 1 });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    await client.post("https://api.test/pay", {}, { headers: { "Idempotency-Key": "mine" } });
    expect(keys.at(-1)).toBe("mine");
    await client.get("https://api.test/pay");
    expect(keys.at(-1)).toBeNull();
  });
});

describe("wrapped responses", () => {
  it("url / redirected survive progress() and size limits", async () => {
    const transport = async () =>
      Object.defineProperties(new Response("abc"), {
        url: { value: "https://example.com/final" },
        redirected: { value: true }
      });
    const url = "https://example.com/a";
    const raw = async (c: any, o = {}) =>
      (await c.get(url, { responseType: "document", ...o })).data;
    for (const res of [
      await raw(createClient({ transport, plugins: [progress({ onProgress: () => {} } as any)] })),
      await raw(createSafeClient({ transport, maxResponseSize: 99 })),
      await raw(createClient({ transport }), { maxContentLength: 99 })
    ]) {
      expect([res?.url, res?.redirected]).toEqual(["https://example.com/final", true]);
    }
  });
});
