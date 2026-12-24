import { describe, expect, it, vi } from "vitest";
import type { SecurityViolation } from "../index";
import {
  AdvancedClientFetchAbortError,
  ClientError,
  createClient,
  createSafeClient,
  createSecurityMiddleware,
  createSSRFProtection,
  isLocalhost,
  isPrivateIP,
  isSafeUrl,
  NetworkError,
  ServerError,
  validateUrlForSSRF
} from "../index";

describe("core client", () => {
  it("performs GET and POST requests with query params, headers, and credentials", async () => {
    const seen: Request[] = [];
    const client = createClient({
      baseURL: "https://api.example.com",
      headers: { "x-app": "test" },
      withCredentials: true,
      transport: async (req) => {
        seen.push(req);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    const getRes = await client.get<any>("/users", { query: { page: 2, tag: ["a", "b"] } });
    expect(getRes.status).toBe(200);
    expect(getRes.data).toEqual({ ok: true });
    expect(seen[0]!.url).toBe("https://api.example.com/users?page=2&tag=a&tag=b");
    expect(seen[0]!.headers.get("x-app")).toBe("test");
    expect(seen[0]!.credentials).toBe("include");

    await client.post("/users", { name: "Alice" });
    expect(seen[1]!.method).toBe("POST");
    expect(seen[1]!.headers.get("content-type")).toContain("application/json");
    expect(await seen[1]!.text()).toBe(JSON.stringify({ name: "Alice" }));
  });

  it("supports async request and response interceptors", async () => {
    const client = createClient({
      baseURL: "https://api.example.com",
      interceptors: {
        request: [
          async (req) => {
            const headers = new Headers(req.headers);
            headers.set("authorization", "Bearer secret");
            return new Request(req, { headers });
          }
        ],
        response: [async (res) => ({ ...res, data: { wrapped: res.data } })]
      },
      transport: async (req) => {
        expect(req.headers.get("authorization")).toBe("Bearer secret");
        return new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    const res = await client.get<any>("/item");
    expect(res.data).toEqual({ wrapped: { id: 1 } });
  });

  it("handles 204 No Content and empty JSON responses without crashing", async () => {
    const client = createClient({
      baseURL: "https://api.example.com",
      transport: async (req) => {
        if (req.url.endsWith("/empty-json")) {
          return new Response("", { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(null, { status: 204 });
      }
    });

    const res204 = await client.delete<any>("/item/1");
    expect(res204.status).toBe(204);
    expect(res204.data).toBeUndefined();

    const resEmptyJson = await client.get<any>("/empty-json");
    expect(resEmptyJson.data).toBeUndefined();
  });

  it("throws ClientError on 4xx and ServerError on 5xx", async () => {
    const client = createClient({
      baseURL: "https://api.example.com",
      transport: async (req) =>
        new Response("err", { status: req.url.endsWith("/404") ? 404 : 503 })
    });

    await expect(client.get("/404")).rejects.toBeInstanceOf(ClientError);
    await expect(client.get("/503")).rejects.toBeInstanceOf(ServerError);
  });

  it("preserves AbortError instead of wrapping in NetworkError", async () => {
    const controller = new AbortController();
    const client = createClient({
      baseURL: "https://api.example.com",
      transport: async (req) => {
        if (req.signal.aborted) {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          throw err;
        }
        return new Response("ok");
      }
    });

    controller.abort();
    await expect(client.get("/abort", { signal: controller.signal })).rejects.toBeInstanceOf(
      AdvancedClientFetchAbortError
    );

    const netClient = createClient({
      baseURL: "https://api.example.com",
      transport: async () => {
        throw new Error("ECONNRESET");
      }
    });
    await expect(netClient.get("/fail")).rejects.toBeInstanceOf(NetworkError);
  });

  it("enforces SSRF protection accurately including IPv6 and exact/subdomain matching", async () => {
    expect(isPrivateIP("[::1]")).toBe(true);
    expect(isPrivateIP("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIP("169.254.169.254")).toBe(true);
    expect(isLocalhost("[::1]")).toBe(true);

    expect(validateUrlForSSRF("https://api.example.com/data")).toBe(true);
    expect(isSafeUrl("https://api.example.com/data")).toBe(true);
    expect(isSafeUrl("http://[::ffff:127.0.0.1]/admin")).toBe(false);
    expect(isSafeUrl("http://[::ffff:169.254.169.254]/latest/meta-data/")).toBe(false);
    expect(validateUrlForSSRF("http://[::1]:8080/admin")).toBe(false);
    expect(
      validateUrlForSSRF("http://127.0.0.1/admin", { allowLocalhost: true, allowPrivateIPs: true })
    ).toBe(true);

    // Subdomain bypass attempt must fail
    expect(
      validateUrlForSSRF("https://example.com.evil.org/steal", {
        allowedHosts: ["example.com"]
      })
    ).toBe(false);
    expect(
      validateUrlForSSRF("https://sub.example.com/ok", {
        allowedHosts: ["example.com"]
      })
    ).toBe(true);

    const transport = vi.fn(async () => new Response("ok"));
    const secureClient = createClient({
      plugins: [createSecurityMiddleware({ allowedHosts: ["example.com"] })],
      transport
    });
    await expect(secureClient.get("https://evil.org/x")).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });

  it("createSafeClient blocks direct SSRF targets and redirect-chain metadata SSRF attacks", async () => {
    const violations: SecurityViolation[] = [];
    const transport = vi.fn(async (req: Request) => {
      if (req.url === "https://api.example.com/go") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" }
        });
      }
      return new Response("should not reach metadata", { status: 200 });
    });

    const safeClient = createSafeClient({
      onSecurityViolation: (v) => violations.push(v),
      transport
    });

    await expect(safeClient.get("http://127.0.0.1/admin")).rejects.toThrow(/SSRF/i);
    await expect(safeClient.get("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(
      /SSRF/i
    );
    await expect(safeClient.get("http://[::ffff:7f00:1]/admin")).rejects.toThrow(/SSRF/i);
    expect(transport).not.toHaveBeenCalled();

    // Redirect-chain attack: initial URL is public, hop 1 redirects to cloud metadata IP
    await expect(safeClient.get("https://api.example.com/go")).rejects.toThrow(/SSRF/i);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0]![0].url).toBe("https://api.example.com/go");
    expect(transport.mock.calls[0]![0].redirect).toBe("manual");
    expect(
      violations.some(
        (v) => v.type === "ssrf" && v.url === "http://169.254.169.254/latest/meta-data/"
      )
    ).toBe(true);
  });

  it("createSafeClient follows safe redirects, strips cross-origin credentials, and preserves method semantics", async () => {
    const seen: Array<{
      url: string;
      method: string;
      auth: string | null;
      cookie: string | null;
      proxyAuth: string | null;
      body: string;
    }> = [];

    const safeClient = createSafeClient({
      transport: async (req: Request) => {
        const body = req.body ? await req.text() : "";
        seen.push({
          url: req.url,
          method: req.method,
          auth: req.headers.get("authorization"),
          cookie: req.headers.get("cookie"),
          proxyAuth: req.headers.get("proxy-authorization"),
          body
        });

        if (req.url === "https://api.example.com/a") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://cdn.example.com/b" }
          });
        }
        if (req.url === "https://api.example.com/same-origin") {
          return new Response(null, {
            status: 302,
            headers: { location: "/final" }
          });
        }
        if (req.url === "https://api.example.com/post-302") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://api.example.com/get-target" }
          });
        }
        if (req.url === "https://api.example.com/post-307") {
          return new Response(null, {
            status: 307,
            headers: { location: "https://cdn.example.com/webhook-v2" }
          });
        }

        return new Response(JSON.stringify({ ok: true, url: req.url }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    // Cross-origin 302 must strip authorization, cookie, and proxy-authorization
    const crossOriginRes = await safeClient.get<any>("https://api.example.com/a", {
      headers: {
        authorization: "Bearer secret-token",
        cookie: "session=abc",
        "proxy-authorization": "Basic xyz",
        "x-trace-id": "123"
      }
    });
    expect(crossOriginRes.status).toBe(200);
    expect(crossOriginRes.data.url).toBe("https://cdn.example.com/b");
    expect(seen[0]!.auth).toBe("Bearer secret-token");
    expect(seen[1]!.auth).toBeNull();
    expect(seen[1]!.cookie).toBeNull();
    expect(seen[1]!.proxyAuth).toBeNull();

    // Same-origin relative redirect keeps Authorization
    seen.length = 0;
    await safeClient.get("https://api.example.com/same-origin", {
      headers: { authorization: "Bearer keep-me" }
    });
    expect(seen[1]!.url).toBe("https://api.example.com/final");
    expect(seen[1]!.auth).toBe("Bearer keep-me");

    // 302 POST switches to GET without body
    seen.length = 0;
    await safeClient.post("https://api.example.com/post-302", { hello: "world" });
    expect(seen[0]!.method).toBe("POST");
    expect(seen[1]!.method).toBe("GET");
    expect(seen[1]!.body).toBe("");

    // 307 POST preserves method & body while stripping cross-origin Authorization
    seen.length = 0;
    await safeClient.post(
      "https://api.example.com/post-307",
      { event: "paid" },
      { headers: { authorization: "Bearer secret" } }
    );
    expect(seen[0]!.method).toBe("POST");
    expect(seen[1]!.method).toBe("POST");
    expect(seen[1]!.body).toBe(JSON.stringify({ event: "paid" }));
    expect(seen[1]!.auth).toBeNull();
  });

  it("enforces maxRedirects and fires redirect SecurityViolation when exceeded", async () => {
    const violations: SecurityViolation[] = [];
    let hops = 0;

    const safeClient = createSafeClient({
      maxRedirects: 2,
      onSecurityViolation: (v) => violations.push(v),
      transport: async () => {
        hops++;
        return new Response(null, {
          status: 302,
          headers: { location: `https://api.example.com/step-${hops}` }
        });
      }
    });

    await expect(safeClient.get("https://api.example.com/start")).rejects.toThrow(
      /Maximum redirects/i
    );
    expect(hops).toBe(3); // initial + 2 redirects -> 3rd redirect exceeds maxRedirects: 2
    expect(violations).toHaveLength(1);
    expect(violations[0]!.type).toBe("redirect");

    // validateRedirects: false checks only initial URL without chasing hops
    const noRedirectClient = createSafeClient({
      validateRedirects: false,
      validateStatus: () => true,
      transport: async () =>
        new Response(null, { status: 302, headers: { location: "http://127.0.0.1/inner" } })
    });
    const raw302 = await noRedirectClient.get<any>("https://api.example.com/start");
    expect(raw302.status).toBe(302);
    expect(typeof createSSRFProtection).toBe("function");
  });

  it("blocks file://, gopher://, CGNAT, IPv6 link-local/unique-local, and .localhost subdomains against SSRF", async () => {
    expect(isPrivateIP("100.64.0.1")).toBe(true);
    expect(isPrivateIP("100.127.255.254")).toBe(true);
    expect(isPrivateIP("100.128.0.1")).toBe(false);
    expect(isPrivateIP("[fe80::1]")).toBe(true);
    expect(isPrivateIP("[fc00::1]")).toBe(true);
    expect(isPrivateIP("[fd12:3456::1]")).toBe(true);
    expect(isLocalhost("admin.localhost")).toBe(true);

    const blockedTargets = [
      "file:///etc/passwd",
      "gopher://example.com:70/1",
      "http://100.64.0.1/internal",
      "http://[fe80::1]/status",
      "http://[fc00::1]/metrics",
      "http://admin.localhost:3000/panel"
    ];

    for (const url of blockedTargets) {
      expect(validateUrlForSSRF(url)).toBe(false);
    }

    // allowPrivateIPs alone must still block .localhost subdomains
    expect(validateUrlForSSRF("http://admin.localhost/panel", { allowPrivateIPs: true })).toBe(
      false
    );

    const violations: SecurityViolation[] = [];
    const transport = vi.fn(async (req: Request) => {
      const hopMap: Record<string, string> = {
        "https://api.example.com/hop-file": "file:///etc/passwd",
        "https://api.example.com/hop-gopher": "gopher://example.com:70/1",
        "https://api.example.com/hop-cgnat": "http://100.64.0.1/internal",
        "https://api.example.com/hop-fe80": "http://[fe80::1]/status",
        "https://api.example.com/hop-fc00": "http://[fc00::1]/metrics",
        "https://api.example.com/hop-localhost": "http://admin.localhost/panel"
      };
      const redirectLocation = hopMap[req.url];
      if (redirectLocation) {
        return new Response(null, { status: 302, headers: { location: redirectLocation } });
      }
      return new Response("should not reach target", { status: 200 });
    });

    const safeClient = createSafeClient({
      onSecurityViolation: (v) => violations.push(v),
      transport
    });

    // Direct requests must be rejected before touching transport
    for (const url of blockedTargets) {
      await expect(safeClient.get(url)).rejects.toThrow(/SSRF/i);
    }
    expect(transport).not.toHaveBeenCalled();

    // Redirect-hop requests to any of these targets must also be blocked
    const hopPaths = [
      "https://api.example.com/hop-file",
      "https://api.example.com/hop-gopher",
      "https://api.example.com/hop-cgnat",
      "https://api.example.com/hop-fe80",
      "https://api.example.com/hop-fc00",
      "https://api.example.com/hop-localhost"
    ];
    for (const url of hopPaths) {
      await expect(safeClient.get(url)).rejects.toThrow(/SSRF/i);
    }
    expect(transport).toHaveBeenCalledTimes(hopPaths.length);
    expect(violations.filter((v) => v.type === "ssrf")).toHaveLength(
      blockedTargets.length + hopPaths.length
    );
  });

  it("resolves same-origin relative redirects (/v2/data) while preserving Authorization, unlike cross-origin redirects", async () => {
    const violations: SecurityViolation[] = [];
    const seen: Array<{
      url: string;
      auth: string | null;
      cookie: string | null;
      custom: string | null;
    }> = [];

    const safeClient = createSafeClient({
      onSecurityViolation: (v) => violations.push(v),
      transport: async (req: Request) => {
        seen.push({
          url: req.url,
          auth: req.headers.get("authorization"),
          cookie: req.headers.get("cookie"),
          custom: req.headers.get("x-custom")
        });

        if (req.url === "https://api.example.com/v1/data?filter=active") {
          return new Response(null, {
            status: 302,
            headers: { location: "/v2/data" }
          });
        }
        if (req.url === "https://api.example.com/v1/handoff") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://cdn.other-domain.com/v2/data" }
          });
        }
        return new Response(JSON.stringify({ url: req.url }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });

    // Same-origin relative redirect resolves cleanly and preserves Authorization + Cookie
    const sameOriginRes = await safeClient.get<{ url: string }>(
      "https://api.example.com/v1/data?filter=active",
      {
        headers: {
          authorization: "Bearer same-origin-token",
          cookie: "sid=abc",
          "x-custom": "trace-1"
        }
      }
    );
    expect(sameOriginRes.status).toBe(200);
    expect(sameOriginRes.data.url).toBe("https://api.example.com/v2/data");
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({
      url: "https://api.example.com/v2/data",
      auth: "Bearer same-origin-token",
      cookie: "sid=abc",
      custom: "trace-1"
    });

    // Cross-origin redirect strips Authorization + Cookie while keeping non-credential headers
    seen.length = 0;
    const crossOriginRes = await safeClient.get<{ url: string }>(
      "https://api.example.com/v1/handoff",
      {
        headers: {
          authorization: "Bearer same-origin-token",
          cookie: "sid=abc",
          "x-custom": "trace-2"
        }
      }
    );
    expect(crossOriginRes.status).toBe(200);
    expect(crossOriginRes.data.url).toBe("https://cdn.other-domain.com/v2/data");
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({
      url: "https://cdn.other-domain.com/v2/data",
      auth: null,
      cookie: null,
      custom: "trace-2"
    });
    expect(violations).toEqual([]);
  });
});
