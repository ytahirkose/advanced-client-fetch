import { describe, expect, it, vi } from "vitest";
import { createAxiosAdapter } from "../index";

describe("advanced-client-fetch-axios-adapter", () => {
  it("supports HTTP methods, request/response interceptors modifying URL/data, and transforms", async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      transformRequest: [
        (data) => (typeof data === "object" && data !== null ? { ...data, added: true } : data)
      ],
      transformResponse: [
        (data) =>
          typeof data === "object" && data !== null ? { ...(data as any), transformed: true } : data
      ],
      transport: async (req) => {
        seen.push(req);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    const reqId = api.interceptors.request.use((config) => ({
      ...config,
      url: `${config.url}?intercepted=1`,
      headers: { ...config.headers, "x-token": "abc" }
    }));

    const res = await api.post("/items", { name: "Widget" });
    expect(seen[0]!.url).toBe("https://api.example.com/items?intercepted=1");
    expect(seen[0]!.headers.get("x-token")).toBe("abc");
    expect(await seen[0]!.json()).toEqual({ name: "Widget", added: true });
    expect(res.data).toEqual({ ok: true, transformed: true });

    api.interceptors.request.eject(reqId);
  });

  it("preserves HTTP response status in error interceptors", async () => {
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      transport: async () => new Response("Not Found", { status: 404, statusText: "Not Found" })
    });

    let capturedStatus: number | undefined;
    api.interceptors.response.use(undefined, (err) => {
      capturedStatus = err.response?.status;
      return Promise.reject(err);
    });

    await expect(api.get("/missing")).rejects.toMatchObject({
      isAxiosError: true,
      response: { status: 404 }
    });
    expect(capturedStatus).toBe(404);
  });

  it("supports real CancelToken.source().cancel() cancellation", async () => {
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      transport: async (req) => {
        if (req.signal.aborted) {
          const err = new Error("Canceled");
          err.name = "AbortError";
          throw err;
        }
        return new Response("ok");
      }
    });

    const source = api.CancelToken.source();
    source.cancel("user aborted");

    await expect(api.get("/cancel", { cancelToken: source.token })).rejects.toMatchObject({
      code: "ERR_CANCELED",
      isAxiosError: true
    });
  });

  it("creates isolated instances via .create()", () => {
    const api = createAxiosAdapter({ baseURL: "https://a.example.com", timeout: 5000 });
    const child = api.create({ baseURL: "https://b.example.com" });

    expect(api.defaults.baseURL).toBe("https://a.example.com");
    expect(child.defaults.baseURL).toBe("https://b.example.com");
    expect(child.defaults.timeout).toBe(5000);
  });

  it("exposes parsed error response data/headers and axios error codes", async () => {
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      transport: async (req) => {
        if (req.url.endsWith("/bad")) {
          return new Response(JSON.stringify({ error: "invalid" }), {
            status: 422,
            headers: { "content-type": "application/json", "x-trace": "t1" }
          });
        }
        if (req.url.endsWith("/boom")) {
          return new Response("oops", { status: 503 });
        }
        throw new TypeError("fetch failed");
      }
    });

    await expect(api.get("/bad")).rejects.toMatchObject({
      code: "ERR_BAD_REQUEST",
      status: 422,
      response: { status: 422, data: { error: "invalid" }, headers: { "x-trace": "t1" } }
    });
    await expect(api.get("/boom")).rejects.toMatchObject({
      code: "ERR_BAD_RESPONSE",
      response: { data: "oops" }
    });
    await expect(api.get("/net")).rejects.toMatchObject({ code: "ERR_NETWORK" });
  });

  it("maps timeouts to ECONNABORTED", async () => {
    const api = createAxiosAdapter({
      transport: (req) =>
        new Promise((_resolve, reject) => {
          req.signal.addEventListener("abort", () => reject(req.signal.reason));
        })
    });
    await expect(api.get("https://api.example.com/slow", { timeout: 10 })).rejects.toMatchObject({
      code: "ECONNABORTED"
    });
  });

  it("runs request interceptors in reverse order, calls onRejected, and lets response onRejected recover", async () => {
    const order: string[] = [];
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      transport: async () => new Response("nope", { status: 500 })
    });
    api.interceptors.request.use((c) => {
      order.push("first");
      return c;
    });
    api.interceptors.request.use(() => {
      order.push("second");
      throw new Error("interceptor failed");
    });
    let rejectedSeen: unknown;
    api.interceptors.request.use(undefined, (err) => {
      rejectedSeen = err;
      throw err;
    });
    // Third interceptor runs first (reverse order) -> no error yet; second throws; first is skipped
    await expect(api.get("/x")).rejects.toThrow("interceptor failed");
    expect(order).toEqual(["second"]);
    expect(rejectedSeen).toBeUndefined();

    const api2 = createAxiosAdapter({
      baseURL: "https://api.example.com",
      transport: async () => new Response("nope", { status: 500 })
    });
    const seen: string[] = [];
    api2.interceptors.request.use((c) => {
      seen.push("A");
      return c;
    });
    api2.interceptors.request.use((c) => {
      seen.push("B");
      return c;
    });
    api2.interceptors.response.use(undefined, (err) => ({
      data: "recovered",
      status: err.response.status
    }));
    const res = await api2.get("/x");
    expect(seen).toEqual(["B", "A"]);
    expect(res).toEqual({ data: "recovered", status: 500 });
  });

  it("calls request onRejected handlers of earlier-run interceptors", async () => {
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      transport: async () =>
        new Response('{"ok":true}', { headers: { "content-type": "application/json" } })
    });
    const rejected = vi.fn((_err: unknown) => ({
      url: "https://api.example.com/recovered",
      method: "get",
      headers: {}
    }));
    api.interceptors.request.use(undefined, rejected); // runs second
    api.interceptors.request.use(() => {
      throw new Error("bad config");
    }); // runs first
    const res = await api.get("/x");
    expect(rejected).toHaveBeenCalledTimes(1);
    expect(res.data).toEqual({ ok: true });
  });

  it("honours per-request baseURL, validateStatus, auth, paramsSerializer, callable instance and mutable defaults", async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({
      baseURL: "https://a.example.com",
      transport: async (req) => {
        seen.push(req);
        return new Response("not json", { status: 404 });
      }
    });

    api.defaults.headers = { ...api.defaults.headers, common: { "x-default": "1" } };
    api.defaults.timeout = 1234;

    const res = await (api as any)({
      url: "/items",
      baseURL: "https://b.example.com/v1/",
      params: { a: 1 },
      paramsSerializer: (p: Record<string, any>) => `custom=${p.a}`,
      validateStatus: () => true,
      auth: { username: "user", password: "pässword" }
    });
    expect(res.status).toBe(404);
    expect(res.data).toBe("not json");
    expect(seen[0]!.url).toBe("https://b.example.com/v1/items?custom=1");
    expect(seen[0]!.headers.get("x-default")).toBe("1");
    const expected = "Basic " + Buffer.from("user:pässword", "utf8").toString("base64");
    expect(seen[0]!.headers.get("authorization")).toBe(expected);

    await (api as any)("/plain", { validateStatus: null });
    expect(seen[1]!.url).toBe("https://a.example.com/plain");
    expect(api.getUri({ url: "/u", params: { q: "x y" } })).toBe("https://a.example.com/u?q=x+y");
  });

  it("reads VERSION from package.json", async () => {
    const { readFileSync } = await import("node:fs");
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    expect(createAxiosAdapter().VERSION).toBe(pkg.version);
  });

  it("merges headers case-insensitively, overrides lowercase authorization on auth, and blocks prototype keys", async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      headers: {
        "content-type": "text/plain",
        "x-parent": "1",
        common: { "x-common": "parent" }
      },
      params: { a: "1", b: "parent" },
      transport: async (req) => {
        seen.push(req);
        return new Response("ok", { status: 200 });
      }
    });

    const poisonedHeaders = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"Content-Type":"application/json","authorization":"Bearer stale"}'
    );
    await api.post(
      "/items",
      { ok: true },
      {
        headers: poisonedHeaders,
        auth: { username: "u", password: "p" }
      }
    );

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(seen[0]!.headers.get("content-type")).toBe("application/json");
    expect(seen[0]!.headers.get("authorization")).toBe(
      "Basic " + Buffer.from("u:p").toString("base64")
    );
    expect(seen[0]!.headers.get("x-parent")).toBe("1");
    expect(seen[0]!.headers.get("x-common")).toBe("parent");

    // instance.create() merges headers (incl. Headers instances and method groups) & params
    const child = api.create({
      headers: new Headers({ "X-Parent": "2", "x-child": "yes" }),
      params: { b: "child", c: "3" }
    });
    await child.get("/merged");
    expect(seen[1]!.headers.get("x-parent")).toBe("2");
    expect(seen[1]!.headers.get("x-child")).toBe("yes");
    expect(seen[1]!.headers.get("x-common")).toBe("parent");
    expect(seen[1]!.headers.get("content-type")).toBe("text/plain");
    expect(seen[1]!.url).toBe("https://api.example.com/merged?a=1&b=child&c=3");
  });
});
