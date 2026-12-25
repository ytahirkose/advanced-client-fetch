import { afterEach, describe, expect, it, vi } from "vitest";
import type { Middleware, SecurityViolation } from "../index";
import {
  cleanHopByHopHeaders,
  createClient,
  createComprehensiveSecurity,
  createSafeClient,
  createSSRFProtection,
  DEFAULT_SENSITIVE_HEADERS,
  getRegisteredRequestBody,
  getRequestSize,
  isLocalhost,
  isPrivateIP,
  RateLimitError,
  SecurityError as SecErr,
  SecurityError,
  validateUrlForSSRF
} from "../index";

afterEach(() => {
  vi.unstubAllGlobals();
});

const redirectingTransport = (status: number, seen: Request[]) => async (req: Request) => {
  seen.push(req);
  if (req.url.startsWith("https://a.example/")) {
    return new Response(null, { status, headers: { location: "https://b.example/next" } });
  }
  return new Response("ok");
};

describe("address ranges and hooks", () => {
  it("blocks newly covered IPv4/IPv6 reserved ranges", () => {
    for (const ip of [
      "192.0.0.8",
      "192.0.2.1",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.7",
      "203.0.113.9",
      "255.255.255.255",
      "fec0::1",
      "2001::1",
      "2001:db8::1",
      "64:ff9b::7f00:1", // NAT64 -> 127.0.0.1
      "64:ff9b::10.0.0.1",
      "2002:a9fe:a9fe::1" // 6to4 -> 169.254.169.254
    ]) {
      expect(isPrivateIP(ip), ip).toBe(true);
    }
    expect(isPrivateIP("64:ff9b::8.8.8.8")).toBe(false);
    expect(isPrivateIP("2002:0808:0808::1")).toBe(false);
    expect(isPrivateIP("198.20.0.1")).toBe(false);
    expect(isPrivateIP("2606:4700::1111")).toBe(false);
    expect(validateUrlForSSRF("http://[64:ff9b::a9fe:a9fe]/latest")).toBe(false);
    expect(validateUrlForSSRF("http://[2002:7f00:1::]/")).toBe(false);
  });

  it("checks every resolved address when resolveHost is provided (initial URL and redirect hops)", async () => {
    const transport = vi.fn(async (req: Request) =>
      req.url.startsWith("https://public.example.com")
        ? new Response(null, { status: 302, headers: { location: "https://rebind.example.com/" } })
        : new Response("ok")
    );
    const resolveHost = vi.fn(async (host: string) =>
      host === "internal.example.com" || host === "rebind.example.com"
        ? ["93.184.216.34", "10.0.0.5"]
        : ["93.184.216.34"]
    );
    const client = createSafeClient({ resolveHost, transport });

    await expect(client.get("https://internal.example.com/")).rejects.toBeInstanceOf(SecurityError);
    expect(transport).not.toHaveBeenCalled();

    const err = await client.get("https://public.example.com/").catch((e) => e);
    expect(err).toBeInstanceOf(SecurityError);
    expect(err.message).toMatch(/10\.0\.0\.5/);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("rejects opaque redirects (browser redirect: manual) with a clear SecurityError", async () => {
    const opaque = new Response(null, { status: 200 });
    Object.defineProperty(opaque, "type", { value: "opaqueredirect" });
    Object.defineProperty(opaque, "status", { value: 0 });
    const client = createClient({
      plugins: [createSSRFProtection()],
      transport: async () => opaque
    });
    const err = await client.get("https://api.example.com/").catch((e) => e);
    expect(err).toBeInstanceOf(SecurityError);
    expect(err.type).toBe("redirect");
    expect(err.message).toMatch(/cannot be validated/);
  });

  it("throws typed SecurityError for blocked URLs and redirect limits", async () => {
    const client = createSafeClient({
      maxRedirects: 0,
      transport: async () => new Response(null, { status: 301, headers: { location: "/next" } })
    });
    await expect(client.get("http://127.0.0.1/")).rejects.toBeInstanceOf(SecurityError);
    await expect(client.get("https://api.example.com/")).rejects.toBeInstanceOf(SecurityError);
  });

  it("createSafeClient implements blockedHeaders, size limits, custom validators and rate limiting", async () => {
    const violations: SecurityViolation[] = [];
    const seen: Request[] = [];
    const client = createSafeClient({
      blockedHeaders: ["X-Internal-Token"],
      maxRequestSize: 10,
      maxResponseSize: 5,
      customValidators: [async (ctx) => !ctx.req.url.includes("forbidden")],
      enableRateLimiting: true,
      rateLimitMax: 4,
      rateLimitWindow: 60000,
      onSecurityViolation: (v) => violations.push(v),
      transport: async (req) => {
        seen.push(req);
        return new Response(req.url.endsWith("/big") ? "way too large" : "ok");
      }
    });

    await client.get("https://api.example.com/a", { headers: { "x-internal-token": "s3cret" } });
    expect(seen[0]!.headers.has("x-internal-token")).toBe(false);
    expect(violations.some((v) => v.type === "header")).toBe(true);

    await expect(
      client.post("https://api.example.com/upload", "this body is too long")
    ).rejects.toMatchObject({ name: "SecurityError", type: "size" });

    await expect(client.get("https://api.example.com/big")).rejects.toMatchObject({
      name: "SecurityError",
      type: "size"
    });

    await expect(client.get("https://api.example.com/forbidden")).rejects.toMatchObject({
      type: "validator"
    });

    await client.get("https://api.example.com/b");
    const err = await client.get("https://api.example.com/c").catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.retryAfter).toBeGreaterThan(0);
  });
});

describe("guards", () => {
  it("enforces maxRequestSize even after blockedHeaders rewrites Request without Content-Length", async () => {
    const violations: SecurityViolation[] = [];
    const client = createSafeClient({
      blockedHeaders: ["x-secret"],
      maxRequestSize: 10,
      onSecurityViolation: (v) => violations.push(v),
      transport: async () => new Response("ok")
    });

    await expect(
      client.post("https://api.example.com/upload", "0123456789abcdef", {
        headers: { "x-secret": "leak" }
      })
    ).rejects.toBeInstanceOf(SecurityError);
    expect(violations.some((v) => v.type === "size")).toBe(true);
  });

  it("createSSRFProtection preserves registered request body for downstream middleware", async () => {
    let seenBody: unknown;
    let seenSize = 0;
    const inspect: Middleware = async (ctx, next) => {
      seenBody = getRegisteredRequestBody(ctx.req);
      seenSize = getRequestSize(ctx.req);
      await next();
    };
    const client = createClient({
      plugins: [createSSRFProtection(), inspect],
      transport: async () => new Response("ok")
    });

    await client.post("https://api.example.com/items", { hello: "world" });
    expect(seenBody).toBe('{"hello":"world"}');
    expect(seenSize).toBe(17);
  });

  it("blocks RFC 2765 IPv4-translated IPv6 (::ffff:0:0:0/96) and fails closed on non-IP resolveHost entries", async () => {
    expect(isPrivateIP("::ffff:0:127.0.0.1")).toBe(true);
    expect(isPrivateIP("0:0:0:0:ffff:0:169.254.169.254")).toBe(true);
    expect(isLocalhost("::ffff:0:127.0.0.1")).toBe(true);
    expect(validateUrlForSSRF("http://[::ffff:0:10.0.0.1]/secret")).toBe(false);

    const transport = vi.fn(async () => new Response("ok"));
    const client = createSafeClient({
      resolveHost: async () => ["not-an-ip"],
      transport
    });
    await expect(client.get("https://api.example.com/")).rejects.toBeInstanceOf(SecurityError);
    expect(transport).not.toHaveBeenCalled();
  });

  it("cancels response bodies on rejected redirects and oversized Content-Length, and handles maxRequestSize: 0", async () => {
    let cancelledRedirect = false;
    const redirClient = createSafeClient({
      transport: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelledRedirect = true;
            }
          }),
          { status: 302, headers: { location: "http://127.0.0.1/private" } }
        )
    });
    await expect(redirClient.get("https://api.example.com/go")).rejects.toBeInstanceOf(
      SecurityError
    );
    expect(cancelledRedirect).toBe(true);

    let cancelledBig = false;
    const bigClient = createSafeClient({
      maxResponseSize: 10,
      transport: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelledBig = true;
            }
          }),
          { status: 200, headers: { "content-length": "9999" } }
        )
    });
    await expect(bigClient.get("https://api.example.com/big")).rejects.toBeInstanceOf(
      SecurityError
    );
    expect(cancelledBig).toBe(true);

    const zeroClient = createClient({
      plugins: [createComprehensiveSecurity({ maxRequestSize: 0 })],
      transport: async () => new Response("ok")
    });
    await expect(zeroClient.post("https://api.example.com/", "x")).rejects.toBeInstanceOf(
      SecurityError
    );
  });
});

describe("allowLocalhost and allowPrivateIPs", () => {
  it("allowLocalhost alone allows loopback literals but not other private ranges", async () => {
    const { validateUrlForSSRF } = await import("../index");
    expect(validateUrlForSSRF("http://127.0.0.1:3000/", { allowLocalhost: true })).toBe(true);
    expect(validateUrlForSSRF("http://[::1]/", { allowLocalhost: true })).toBe(true);
    expect(validateUrlForSSRF("http://10.0.0.1/", { allowLocalhost: true })).toBe(false);
    expect(validateUrlForSSRF("http://127.0.0.1/", { allowPrivateIPs: true })).toBe(false);
    expect(validateUrlForSSRF("http://10.0.0.1/", { allowPrivateIPs: true })).toBe(true);
    expect(validateUrlForSSRF("http://127.0.0.1/")).toBe(false);
  });
});

describe("redirects", () => {
  it("strips API-key style headers on cross-origin redirects (configurable)", async () => {
    expect(DEFAULT_SENSITIVE_HEADERS).toContain("x-api-key");
    const seen: Request[] = [];
    const client = createSafeClient({ transport: redirectingTransport(302, seen) });
    await client.get("https://a.example/start", {
      headers: { "x-api-key": "SECRET", "x-goog-api-key": "G", "x-trace": "t" }
    });
    expect(seen[1]!.url).toBe("https://b.example/next");
    expect(seen[1]!.headers.get("x-api-key")).toBeNull();
    expect(seen[1]!.headers.get("x-goog-api-key")).toBeNull();
    expect(seen[1]!.headers.get("x-trace")).toBe("t");

    const custom: Request[] = [];
    const client2 = createSafeClient({
      transport: redirectingTransport(302, custom),
      sensitiveHeaders: ["x-trace"]
    });
    await client2.get("https://a.example/start", { headers: { "x-trace": "t" } });
    expect(custom[1]!.headers.get("x-trace")).toBeNull();
  });

  it("a Location with credentials is a SecurityError, not a raw TypeError", async () => {
    const client = createSafeClient({
      transport: async () =>
        new Response(null, { status: 302, headers: { location: "https://u:p@b.example/" } })
    });
    await expect(client.get("https://a.example/")).rejects.toBeInstanceOf(SecErr);
  });

  it("string bodies are replayed on 307 without a tee; streamed bodies are not buffered", async () => {
    const seen: Request[] = [];
    const client = createSafeClient({ transport: redirectingTransport(307, seen) });
    await client.post("https://a.example/upload", "payload", {
      headers: { "content-type": "text/plain" }
    });
    expect(await seen[1]!.text()).toBe("payload");

    // A streamed body is sent once; a 307 cannot replay it -> SecurityError (no hidden buffering)
    const streamSeen: Request[] = [];
    const streaming = createSafeClient({ transport: redirectingTransport(307, streamSeen) });
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("chunk"));
        c.close();
      }
    });
    await expect(streaming.post("https://a.example/upload", body)).rejects.toBeInstanceOf(SecErr);

    // Without a redirect the streamed upload reaches the transport untouched
    const plain: Request[] = [];
    const ok = createSafeClient({
      transport: async (req) => {
        plain.push(req);
        return new Response("ok");
      }
    });
    const body2 = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("data"));
        c.close();
      }
    });
    await ok.post("https://b.example/upload", body2);
    expect(await plain[0]!.text()).toBe("data");
  });
});

describe("address literals", () => {
  it("IPv4 loopback is matched on IP literals only; extra reserved IPv6 ranges", () => {
    expect(isLocalhost("127.0.0.1.nip.io")).toBe(false);
    expect(isLocalhost("127.1.2.3")).toBe(true);
    for (const ip of ["2001:2::1", "2001:10::1", "2001:20::1", "3fff::1", "5f00::1"])
      expect(isPrivateIP(ip), ip).toBe(true);
    expect(isPrivateIP("2001:4860::8888")).toBe(false);
  });
});

describe("redirect downgrade", () => {
  it("blockHttpsDowngrade rejects https -> http redirects", async () => {
    const client = createSafeClient({
      blockHttpsDowngrade: true,
      transport: async (req) =>
        req.url.startsWith("https:")
          ? new Response(null, { status: 302, headers: { location: "http://example.com/plain" } })
          : new Response("plain")
    });
    await expect(client.get("https://example.com/")).rejects.toBeInstanceOf(SecErr);
  });
});

describe("sensitive headers", () => {
  it("a custom sensitiveHeaders list extends the defaults (Authorization/Cookie still stripped)", async () => {
    const hops: Record<string, string>[] = [];
    const client = createSafeClient({
      resolveHost: async () => ["93.184.216.34"],
      sensitiveHeaders: ["X-My-Token"],
      transport: async (req) => {
        hops.push(Object.fromEntries(req.headers.entries()));
        return hops.length === 1
          ? new Response(null, { status: 302, headers: { location: "https://other.example/" } })
          : new Response("ok");
      }
    });
    await client.get("https://example.com/", {
      headers: {
        Authorization: "a",
        Cookie: "c",
        "X-My-Token": "t",
        "Private-Token": "p",
        "X-Amz-Security-Token": "s",
        "X-Other": "o"
      }
    });
    expect(hops[1]).toEqual({ "x-other": "o" });
  });
});

describe("sensitive headers at creation", () => {
  it("createSSRFProtection validates sensitiveHeaders at creation", async () => {
    const { createSSRFProtection } = await import("../security/ssrf-protection");
    const { ConfigurationError } = await import("../errors");
    expect(() => createSSRFProtection({ sensitiveHeaders: ["x tenant"] })).toThrow(
      ConfigurationError
    );
    expect(() => createSSRFProtection({ sensitiveHeaders: [" X-Tenant "] })).not.toThrow();
  });
});

describe("redirect limits", () => {
  it("createSafeClient: per-request maxRedirects: 0 returns the 3xx, client-wide 0 still refuses", async () => {
    let calls = 0;
    const transport = async () => (
      calls++,
      new Response(null, { status: 302, headers: { location: "https://example.com/next" } })
    );
    const res = await createSafeClient({ transport, validateStatus: () => true }).get(
      "https://example.com/a",
      { maxRedirects: 0 }
    );
    expect([res.status, calls]).toEqual([302, 1]);
    await expect(
      createSafeClient({ transport, maxRedirects: 0 }).get("https://example.com/a")
    ).rejects.toThrow(/Maximum redirects/);
    await expect(
      createSafeClient({ transport }).get("http://127.0.0.1/", { maxRedirects: 0 })
    ).rejects.toThrow();
  });

  it("a nested createSSRFProtection keeps its own redirect policy", async () => {
    const seen: Request[] = [];
    const transport = async (req: Request) => {
      seen.push(req);
      return req.url.includes("/redir")
        ? new Response(null, { status: 302, headers: { location: "http://other.test/end" } })
        : new Response("{}");
    };
    const headers = { "x-tenant-secret": "S" };
    const strip = createSSRFProtection({ sensitiveHeaders: ["x-tenant-secret"] });
    await createSafeClient({ transport, headers, plugins: [strip] }).get("https://a.test/redir");
    expect(seen.map((r) => r.headers.get("x-tenant-secret"))).toEqual(["S", null]);
    const noDowngrade = createSSRFProtection({ blockHttpsDowngrade: true });
    await expect(
      createSafeClient({ transport, plugins: [noDowngrade] }).get("https://a.test/redir")
    ).rejects.toThrow();
  });
});

describe("host names", () => {
  it("a long run of dots in a host name takes linear time", () => {
    const start = performance.now();
    expect(isPrivateIP(`${".".repeat(60_000)}x`)).toBe(false);
    // 1.5 s with the former /\.+$/
    expect(performance.now() - start).toBeLessThan(200);
  });

  it.each([
    ["*.evil.com", "http://sub.evil.com/"],
    [".evil.com", "http://sub.evil.com/"],
    ["bücher.de", "http://bücher.de/"],
    ["evil.com:8080", "http://evil.com:8080/"],
    ["https://evil.com", "http://evil.com/"],
    ["EVIL.com.", "http://evil.com/"]
  ])("blockedHosts entry %s blocks %s", (pattern, url) => {
    expect(validateUrlForSSRF(url, { blockedHosts: [pattern] })).toBe(false);
  });

  it("host patterns match no more than they say", () => {
    expect(validateUrlForSSRF("http://evil.com/", { blockedHosts: ["*.evil.com"] })).toBe(true);
    expect(validateUrlForSSRF("http://notevil.com/", { blockedHosts: ["*.evil.com"] })).toBe(true);
    expect(validateUrlForSSRF("http://evil.com/", { blockedHosts: ["evil.com:8080"] })).toBe(true);
    expect(validateUrlForSSRF("http://a.ok.com/", { allowedHosts: ["*.ok.com"] })).toBe(true);
    expect(validateUrlForSSRF("http://ok.com.evil.com/", { allowedHosts: ["*.ok.com"] })).toBe(
      false
    );
    // trailing whitespace must not drop the port restriction
    expect(
      validateUrlForSSRF("https://example.com:9000/", { allowedHosts: ["example.com:8443 "] })
    ).toBe(false);
    expect(
      validateUrlForSSRF("https://example.com:8443/", { allowedHosts: ["example.com:8443 "] })
    ).toBe(true);
    // colon-digits in the path must not be parsed as a port
    expect(
      validateUrlForSSRF("https://example.com/item:123", {
        blockedHosts: ["https://example.com/item:123"]
      })
    ).toBe(false);
  });
});

describe("headers of redirected and forwarded requests", () => {
  it("a redirect that becomes a GET drops the headers that describe the body", async () => {
    let names: string[] = [];
    const client = createSafeClient({
      transport: async (request) => {
        if (request.url.endsWith("/a"))
          return new Response(null, { status: 303, headers: { location: "/b" } });
        names = [...request.headers.keys()];
        return new Response("");
      }
    });
    await client.post("http://api.test/a", "x", {
      headers: { "content-encoding": "gzip", "content-language": "en", "x-kept": "1" }
    });
    expect(names).toEqual(["x-kept"]);
  });

  it("cleanHopByHopHeaders removes Trailer and the headers named in Connection", () => {
    const cleaned = cleanHopByHopHeaders(
      new Headers({
        connection: "close, X-Internal",
        trailer: "x",
        "x-internal": "1",
        "x-kept": "1"
      })
    );
    expect([...cleaned.keys()]).toEqual(["x-kept"]);
  });
});

describe("redirects and DNS checks inside the middleware chain", () => {
  it("maxRedirects: 0 keeps redirect: manual when an interceptor rebuilds the request", async () => {
    const modes: string[] = [];
    const client = createSafeClient({
      validateStatus: () => true,
      interceptors: { request: [(req) => new Request(req.url, { headers: req.headers })] },
      transport: async (request) => {
        modes.push(request.redirect);
        return new Response("ok");
      }
    });
    await client.get("https://a.example/", { maxRedirects: 0 });
    await client.get("https://a.example/");
    expect(modes).toEqual(["manual", "manual"]);
  });

  it("the timeout and an abort end a DNS check that never answers", async () => {
    const transport = vi.fn(async () => new Response("ok"));
    const client = createSafeClient({ resolveHost: () => new Promise(() => {}), transport });
    await expect(client.get("https://a.example/", { timeout: 20 })).rejects.toMatchObject({
      name: "TimeoutError"
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    await expect(
      client.get("https://a.example/", { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AdvancedClientFetchAbortError" });
    expect(transport).not.toHaveBeenCalled();
  }, 1000);

  it("does not wait for a redirect body that another reader still holds", async () => {
    let other: Response | undefined;
    const client = createSafeClient({
      transport: async (request) => {
        if (request.url.endsWith("/b")) return new Response("ok");
        const moved = new Response("moved", { status: 302, headers: { location: "/b" } });
        other = moved.clone();
        return moved;
      }
    });
    expect((await client.get("https://a.example/a")).data).toBe("ok");
    expect(await other?.text()).toBe("moved");
  }, 1000);

  it("blocks the Azure platform endpoint", () => {
    expect(isPrivateIP("168.63.129.16")).toBe(true);
    expect(isPrivateIP("168.63.129.17")).toBe(false);
  });
});
