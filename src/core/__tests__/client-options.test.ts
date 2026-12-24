import { afterEach, describe, expect, it, vi } from "vitest";
import type { Middleware, StandardSchemaV1 } from "../index";
import {
  buildURL,
  createClient,
  createSafeClient,
  deepMerge,
  getRequestSize,
  getResponseSize,
  parseRetryAfter,
  registerRequestBody,
  ValidationError
} from "../index";

afterEach(() => {
  vi.unstubAllGlobals();
});

const userSchema: StandardSchemaV1<unknown, { id: number }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      value && typeof (value as any).id === "number"
        ? { value: { id: (value as any).id } }
        : { issues: [{ message: "Expected number", path: ["id"] }] }
  }
};

const jsonClient = (body: unknown) =>
  createClient({
    transport: async () =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  });

describe("per-request options", () => {
  it("exposes retry/cache/progress options on ctx.meta and supports onResponse + maxRedirects: 0", async () => {
    let meta: Record<string, any> = {};
    let redirectMode: string | undefined;
    const spy: Middleware = async (ctx, next) => {
      meta = ctx.meta;
      redirectMode = ctx.req.redirect;
      await next();
    };
    const onResponse = vi.fn();
    const onUploadProgress = vi.fn();
    const client = createClient({ plugins: [spy], transport: async () => new Response("ok") });
    const res = await client.get("https://api.example.com/", {
      retry: false,
      cache: false,
      onUploadProgress,
      maxRedirects: 0,
      onResponse
    });
    expect(meta.retry).toBe(false);
    expect(meta.cache).toBe(false);
    expect(meta.onUploadProgress).toBe(onUploadProgress);
    expect(redirectMode).toBe("manual");
    expect(onResponse).toHaveBeenCalledWith(expect.any(Response));
    // ClientResponse envelope typing
    const status: number = res.status;
    const data: string = res.data;
    expect([status, data]).toEqual([200, "ok"]);
  });
});

describe("hardening", () => {
  it("prevents deepMerge prototype pollution and hardens parseRetryAfter, getRequestSize, getResponseSize, and buildURL", () => {
    const merged = deepMerge(
      { a: 1 } as Record<string, any>,
      JSON.parse('{"__proto__":{"polluted":true},"b":2}')
    );
    expect(merged.b).toBe(2);
    expect(({} as any).polluted).toBeUndefined();

    expect(parseRetryAfter("2020-01-01T00:00:00Z")).toBe(0);
    expect(parseRetryAfter("5")).toBe(5000);
    expect(parseRetryAfter("-5")).toBe(1000);

    const spoofed = new Request("https://api.example.com/", {
      method: "POST",
      headers: { "content-length": "2" },
      body: "0123456789"
    });
    registerRequestBody(spoofed, "0123456789");
    expect(getRequestSize(spoofed)).toBe(10);
    expect(getResponseSize(new Response("ok", { headers: { "content-length": "-5" } }))).toBe(1000);

    expect(buildURL("https://api.example.com", "file:///etc/passwd")).toBe("file:///etc/passwd");
    expect(buildURL("https://api.example.com", "javascript:alert(1)")).toBe("javascript:alert(1)");
    expect(buildURL("https://api.example.com", "/users")).toBe("https://api.example.com/users");
  });
});

describe("fetchOptions", () => {
  it("forwards merged fetchOptions to the transport and drops client-controlled keys", async () => {
    const calls: unknown[] = [];
    const dispatcher = { name: "agent" };
    const client = createClient({
      fetchOptions: { dispatcher, cache: "no-store", redirect: "follow" } as any,
      transport: async (_req, init) => {
        calls.push(init);
        return new Response("ok");
      }
    });
    await client.get("https://x.test/", {
      fetchOptions: { keepalive: true, signal: new AbortController().signal } as any
    });
    expect(calls[0]).toEqual({ dispatcher, cache: "no-store", keepalive: true });
  });

  it("default transport passes fetchOptions as the fetch init", async () => {
    const fetchMock = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const dispatcher = { name: "agent" };
    const client = createClient({ fetchOptions: { dispatcher } });
    await client.get("https://x.test/");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toEqual({ dispatcher });

    await createClient().get("https://x.test/");
    expect((fetchMock.mock.calls[1] as unknown[]).length).toBe(1);
  });

  it("reaches every SSRF redirect hop", async () => {
    const inits: unknown[] = [];
    const client = createSafeClient({
      fetchOptions: { dispatcher: "pinned" },
      transport: async (req, init) => {
        inits.push(init);
        if (req.url.endsWith("/start")) {
          return new Response(null, { status: 302, headers: { location: "/end" } });
        }
        return new Response("done");
      }
    });
    const res = await client.text("https://public.example.com/start");
    expect(res.data).toBe("done");
    expect(inits).toEqual([{ dispatcher: "pinned" }, { dispatcher: "pinned" }]);
  });
});

describe("responseSchema", () => {
  it("returns the schema output on success", async () => {
    const res = await jsonClient({ id: 1, extra: true }).get<{ id: number }>("https://x.test/", {
      schema: userSchema
    });
    expect(res.data).toEqual({ id: 1 });
  });

  it("rejects with a ValidationError carrying the issues", async () => {
    const error = await jsonClient({ id: "nope" })
      .get("https://x.test/", { schema: userSchema })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.field).toBe("schema");
    expect(error.message).toContain("id: Expected number");
    expect(error.value).toEqual([{ message: "Expected number", path: ["id"] }]);
  });

  it("rejects objects that are not Standard Schema validators", async () => {
    await expect(
      jsonClient({}).get("https://x.test/", { schema: {} as any })
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
