import { afterEach, describe, expect, it, vi } from "vitest";
import type { SecurityViolation } from "../index";
import {
  createClient,
  createComprehensiveSecurity,
  createEnhancedSecurity,
  isLocalhost,
  isPrivateIP,
  validateUrlForSSRF
} from "../index";

describe("security hardening (v1.5)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("strips trailing FQDN dots so localhost., 127.0.0.1., and evil.com. cannot bypass SSRF checks", () => {
    expect(isLocalhost("localhost.")).toBe(true);
    expect(isLocalhost("sub.localhost.")).toBe(true);
    expect(isLocalhost("127.0.0.1.")).toBe(true);
    expect(isLocalhost("127.0.0.2.")).toBe(true);
    expect(isPrivateIP("127.0.0.1.")).toBe(true);
    expect(isPrivateIP("10.0.0.1.")).toBe(true);

    expect(validateUrlForSSRF("http://localhost./secret")).toBe(false);
    expect(validateUrlForSSRF("http://sub.localhost./secret")).toBe(false);
    expect(validateUrlForSSRF("http://127.0.0.1./secret")).toBe(false);
    expect(validateUrlForSSRF("http://evil.com./path", { blockedHosts: ["evil.com"] })).toBe(false);
    expect(
      validateUrlForSSRF("https://api.example.com./v1", { allowedHosts: ["example.com"] })
    ).toBe(true);
    expect(
      validateUrlForSSRF("https://example.com.evil.org./v1", { allowedHosts: ["example.com"] })
    ).toBe(false);
  });

  it("normalizes full-form IPv4-mapped IPv6 and IPv4-compatible IPv6 addresses", () => {
    expect(isPrivateIP("0:0:0:0:0:ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIP("[0:0:0:0:0:ffff:7f00:1]")).toBe(true);
    expect(isPrivateIP("[0000:0000:0000:0000:0000:ffff:a9fe:a9fe]")).toBe(true);
    expect(isPrivateIP("[::127.0.0.1]")).toBe(true);
    expect(isPrivateIP("[::10.0.0.1]")).toBe(true);
    expect(isPrivateIP("0:0:0:0:0:0:192.168.1.1")).toBe(true);

    expect(isLocalhost("[0:0:0:0:0:ffff:127.0.0.1]")).toBe(true);
    expect(isLocalhost("[::127.0.0.1]")).toBe(true);
    expect(isLocalhost("0:0:0:0:0:0:0:1")).toBe(true);
    expect(isLocalhost("[::]")).toBe(true);
    expect(isLocalhost("0.0.0.0")).toBe(true);
    expect(isLocalhost("127.0.1.1")).toBe(true);

    expect(validateUrlForSSRF("http://[::127.0.0.1]/admin")).toBe(false);
    expect(validateUrlForSSRF("http://[::10.0.0.1]/internal")).toBe(false);
    expect(validateUrlForSSRF("http://[0:0:0:0:0:ffff:127.0.0.1]/admin")).toBe(false);
  });

  it("blocks IPv4 multicast, IPv4 reserved, and IPv6 multicast ranges", () => {
    expect(isPrivateIP("224.0.0.1")).toBe(true);
    expect(isPrivateIP("239.255.255.255")).toBe(true);
    expect(isPrivateIP("223.255.255.255")).toBe(false);

    expect(isPrivateIP("240.0.0.1")).toBe(true);
    expect(isPrivateIP("255.255.255.255")).toBe(true);

    expect(isPrivateIP("ff02::1")).toBe(true);
    expect(isPrivateIP("[ff00::1]")).toBe(true);
    expect(isPrivateIP("FF05::2")).toBe(true);

    expect(validateUrlForSSRF("http://224.0.0.1/")).toBe(false);
    expect(validateUrlForSSRF("http://240.0.0.1/")).toBe(false);
    expect(validateUrlForSSRF("http://[ff02::1]/")).toBe(false);
  });

  it("createEnhancedSecurity blocks rate-limited requests BEFORE hitting transport and isolates stores", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

    delete (globalThis as any).__rateLimitStore;

    const violations: SecurityViolation[] = [];
    const transport1 = vi.fn(async () => new Response("ok", { status: 200 }));
    const client1 = createClient({
      plugins: [
        createEnhancedSecurity({
          rateLimitMax: 2,
          rateLimitWindow: 1000,
          onSecurityViolation: (v) => violations.push(v)
        })
      ],
      transport: transport1
    });

    await client1.get("https://api.example.com/1");
    await client1.get("https://api.example.com/2");
    await expect(client1.get("https://api.example.com/3")).rejects.toThrow(/Rate limit exceeded/);

    // Must be blocked BEFORE transport is called
    expect(transport1).toHaveBeenCalledTimes(2);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.type).toBe("rate_limit");
    expect((globalThis as any).__rateLimitStore).toBeUndefined();

    // Separate middleware instance has an isolated store
    const transport2 = vi.fn(async () => new Response("ok", { status: 200 }));
    const client2 = createClient({
      plugins: [createEnhancedSecurity({ rateLimitMax: 1, rateLimitWindow: 1000 })],
      transport: transport2
    });
    await expect(client2.get("https://api.example.com/1")).resolves.toBeDefined();
    expect(transport2).toHaveBeenCalledTimes(1);

    // After window expires, pruned timestamps allow new requests
    vi.advanceTimersByTime(1001);
    await expect(client1.get("https://api.example.com/4")).resolves.toBeDefined();
    expect(transport1).toHaveBeenCalledTimes(3);
  });
});

describe("security middleware", () => {
  it("createComprehensiveSecurity limits a body without Content-Length", async () => {
    const client = createClient({
      plugins: [createComprehensiveSecurity({ maxResponseSize: 5 })],
      transport: async () =>
        new Response(new Blob(["x".repeat(100)]).stream(), {
          headers: { "content-type": "text/plain" }
        })
    });
    await expect(client.get("https://api.test/")).rejects.toMatchObject({ name: "SecurityError" });
  });

  it("createEnhancedSecurity does not scan every known client per request", async () => {
    const middleware = createEnhancedSecurity({});
    const start = performance.now();
    for (let i = 0; i < 20_000; i++) {
      const req = new Request("https://api.test/", { headers: { "x-forwarded-for": `c${i}` } });
      await middleware({ req, meta: {} } as any, async () => {});
    }
    // 2.2 s with the scan, 0.15 s without
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
