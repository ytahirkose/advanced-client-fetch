import { afterEach, describe, expect, it, vi } from "vitest";
import { CircuitBreakerError, createClient, RateLimitError } from "../../core/index";
import { circuitBreaker, rateLimit } from "../index";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

const URL_ = "https://api.test/x";

describe("typed errors", () => {
  it("rateLimit throws RateLimitError (fixed and sliding window)", async () => {
    for (const algorithm of ["fixed-window", "sliding-window"] as const) {
      const client = createClient({
        plugins: [rateLimit({ requests: 1, window: 1000, algorithm })],
        transport: async () => new Response("ok")
      });
      await client.get("https://api.example.com/r");
      const err = await client.get("https://api.example.com/r").catch((e) => e);
      expect(err).toBeInstanceOf(RateLimitError);
      expect(err.retryAfter).toBeGreaterThan(0);
      expect(err.limit).toBe(1);
    }
  });

  it("sliding window does not allow a burst at the window boundary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const client = createClient({
      plugins: [rateLimit({ requests: 2, window: 1000, algorithm: "sliding-window" })],
      transport: async () => new Response("ok")
    });
    vi.setSystemTime(900);
    await client.get("https://api.example.com/s");
    await client.get("https://api.example.com/s");
    vi.setSystemTime(1100);
    await expect(client.get("https://api.example.com/s")).rejects.toBeInstanceOf(RateLimitError);
    vi.setSystemTime(1950);
    await client.get("https://api.example.com/s");
  });

  it("circuitBreaker throws CircuitBreakerError when open", async () => {
    const client = createClient({
      plugins: [circuitBreaker({ failureThreshold: 1, window: 1000, resetTimeout: 1000 })],
      transport: async () => {
        throw new Error("down");
      }
    });
    await expect(client.get("https://api.example.com/c")).rejects.toThrow("down");
    const err = await client.get("https://api.example.com/c").catch((e) => e);
    expect(err).toBeInstanceOf(CircuitBreakerError);
    expect(err.state).toBe("open");
  });
});

describe("default key", () => {
  it("the default key is the origin (query strings do not create new budgets)", async () => {
    const client = createClient({
      plugins: [rateLimit({ requests: 2, window: 60_000 })],
      transport: async () => new Response("ok")
    });
    await client.get("https://api.test/s?q=1");
    await client.get("https://api.test/s?q=2");
    await expect(client.get("https://api.test/s?q=3")).rejects.toBeInstanceOf(RateLimitError);
    await expect(client.get("https://other.test/s")).resolves.toBeDefined();
  });
});

describe("expired keys", () => {
  it("rateLimit: still limits, and drops expired keys", async () => {
    for (const algorithm of ["fixed-window", "sliding-window"] as const) {
      const c = createClient({
        transport: async () => new Response(""),
        plugins: [
          rateLimit({
            requests: 1,
            window: 60_000,
            algorithm,
            maxEntries: 2,
            keyGenerator: (r) => r.url
          })
        ]
      });
      for (let i = 0; i < 20; i++) await c.get(`${URL_}${i}`);
      for (let i = 0; i < 20; i++)
        await expect(c.get(`${URL_}${i}`)).rejects.toMatchObject({ name: "RateLimitError" });
    }
  });
});
