import { describe, expect, it } from "vitest";
import { CircuitBreakerError, createClient } from "../../core/index";
import { circuitBreaker } from "../index";

const URL_ = "https://api.test/x";

const hang = (req: Request) =>
  new Promise<Response>((_, reject) =>
    req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true })
  );

describe("origins and probes", () => {
  it("is keyed per origin and does not keep healthy or unbounded entries", async () => {
    const storage = new Map();
    const client = createClient({
      validateStatus: () => true,
      plugins: [
        circuitBreaker({
          failureThreshold: 1000,
          window: 1000,
          resetTimeout: 1000,
          storage,
          maxEntries: 50
        })
      ],
      transport: async (req) => new Response("x", { status: req.url.includes("fail") ? 503 : 200 })
    });
    for (let i = 0; i < 200; i++) {
      await client.get(`https://h${i}.example.com/fail?id=${i}`);
    }
    expect(storage.size).toBeLessThanOrEqual(50);
    await client.get("https://ok.example.com/a");
    expect(storage.has("https://ok.example.com")).toBe(false);
  });

  it("only the half-open probe may close the circuit", async () => {
    const states: string[] = [];
    let mode: "slow-ok" | "fail" | "hang" = "fail";
    const client = createClient({
      plugins: [
        circuitBreaker({
          failureThreshold: 2,
          window: 10000,
          resetTimeout: 10,
          onStateChange: (_k, s) => states.push(s)
        })
      ],
      transport: async () => {
        const m = mode;
        if (m === "fail") return new Response("x", { status: 500 });
        if (m === "hang") {
          await new Promise((r) => setTimeout(r, 120));
          return new Response("x", { status: 500 });
        }
        await new Promise((r) => setTimeout(r, 60));
        return new Response("ok");
      }
    });
    await client.get("https://e.com/f0").catch(() => {});
    mode = "slow-ok";
    const slow = client.get("https://e.com/slow");
    await new Promise((r) => setTimeout(r, 1));
    mode = "fail";
    await client.get("https://e.com/f").catch(() => {});
    await new Promise((r) => setTimeout(r, 15));
    mode = "hang";
    const probe = client.get("https://e.com/probe").catch(() => {});
    await slow;
    expect(states).toEqual(["open", "half-open"]);
    await probe;
    expect(states).toEqual(["open", "half-open", "open"]);
  });
});

describe("concurrent failures", () => {
  it("opens under a burst of concurrent failures", async () => {
    let calls = 0;
    const states: string[] = [];
    const client = createClient({
      plugins: [
        circuitBreaker({
          failureThreshold: 3,
          window: 10_000,
          resetTimeout: 10_000,
          onStateChange: (_k, s) => states.push(s)
        })
      ],
      transport: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 5));
        return new Response("down", { status: 503 });
      }
    });
    await Promise.allSettled(Array.from({ length: 20 }, () => client.get("https://api.test/x")));
    expect(states).toContain("open");
    await expect(client.get("https://api.test/x")).rejects.toBeInstanceOf(CircuitBreakerError);
    expect(calls).toBe(20);
  });
});

describe("what counts as a failure", () => {
  it("circuitBreaker: caller aborts do not count, timeouts and errors do", async () => {
    let mode: "hang" | "ok" | "fail" = "hang";
    const mk = () =>
      createClient({
        transport: async (req) => {
          if (mode === "hang") return hang(req);
          if (mode === "fail") throw new TypeError("down");
          return new Response("ok");
        },
        plugins: [circuitBreaker({ failureThreshold: 2, window: 60_000, resetTimeout: 20 })]
      });
    const abortOne = async (c: ReturnType<typeof mk>, reason?: unknown) => {
      const ac = new AbortController();
      const p = c.get(URL_, { signal: ac.signal }).catch((e) => e);
      setTimeout(() => ac.abort(reason), 2);
      return p;
    };
    let c = mk();
    for (let i = 0; i < 4; i++) await abortOne(c, i % 2 ? new Error("left page") : undefined);
    mode = "ok";
    expect((await c.get(URL_)).status).toBe(200);

    c = mk();
    mode = "hang";
    for (let i = 0; i < 2; i++) await c.get(URL_, { timeout: 5 }).catch(() => {});
    mode = "ok";
    await expect(c.get(URL_)).rejects.toMatchObject({ name: "CircuitBreakerError" });

    // an aborted half-open probe leaves room for the next one
    await new Promise((r) => setTimeout(r, 30));
    mode = "hang";
    await abortOne(c);
    mode = "ok";
    expect((await c.get(URL_)).status).toBe(200);
  });
});
