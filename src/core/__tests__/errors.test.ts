import { describe, expect, it, vi } from "vitest";
import {
  CircuitBreakerError,
  ClientError,
  createClient,
  isTimeoutError,
  ServerError,
  ValidationError
} from "../index";

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers as any) }
  });

describe("typed errors", () => {
  it("passes BaseError subclasses thrown by middleware through unchanged", async () => {
    const thrown = new CircuitBreakerError("Circuit breaker is open", "open", 3);
    const client = createClient({
      plugins: [
        async () => {
          throw thrown;
        }
      ],
      transport: async () => new Response("ok")
    });
    await expect(client.get("https://api.example.com/x")).rejects.toBe(thrown);
  });

  it("does not re-wrap or re-classify plain middleware errors by message text", async () => {
    const original = new Error("fetch config is broken (timeout setting)");
    const client = createClient({
      plugins: [
        async () => {
          throw original;
        }
      ],
      transport: async () => new Response("ok")
    });
    const err = await client.get("https://api.example.com/x").catch((e) => e);
    expect(err).toBe(original);
    expect(err.requestId).toMatch(/^req_/);
  });

  it("rejects invalid URLs with a ValidationError instead of a raw TypeError", async () => {
    const onError = vi.fn();
    const client = createClient({ transport: async () => new Response("ok") });
    await expect(client.get("not a url", { onError })).rejects.toBeInstanceOf(ValidationError);
    expect(onError).toHaveBeenCalledWith(expect.any(ValidationError));
  });

  it("surfaces client timeouts as timeout errors (isTimeoutError)", async () => {
    const client = createClient({
      timeout: 10,
      transport: (req) =>
        new Promise((_r, reject) =>
          req.signal.addEventListener("abort", () => reject(req.signal.reason))
        )
    });
    const err = await client.get("https://api.example.com/slow").catch((e) => e);
    expect(isTimeoutError(err)).toBe(true);
  });

  it("attaches parsed error body data to HTTP errors while keeping error.response readable", async () => {
    const client = createClient({
      transport: async (req) =>
        req.url.endsWith("/422")
          ? json({ error: "bad" }, { status: 422 })
          : new Response("upstream down", { status: 502 })
    });
    const e1 = await client.get("https://api.example.com/422").catch((e) => e);
    expect(e1).toBeInstanceOf(ClientError);
    expect(e1.data).toEqual({ error: "bad" });
    expect(await e1.response.json()).toEqual({ error: "bad" });
    const e2 = await client.get("https://api.example.com/502").catch((e) => e);
    expect(e2).toBeInstanceOf(ServerError);
    expect(e2.data).toBe("upstream down");
  });
});
