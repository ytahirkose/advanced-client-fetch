import { afterEach, describe, expect, it } from "vitest";
import { ConfigurationError, createClient, createSafeClient } from "../../core/index";
import { cache, cacheWithSWR, dedupe, dedupeWithHeaders } from "../index";
import { __setCredentialDigestForTests, credentialDigest } from "../shared/credentials";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", ...headers }
  });

const tenantTransport = (header: string) => async (req: Request) => {
  await tick(30);
  return json({ t: req.headers.get(header) });
};

const echo = (header: string) => async (req: Request) => {
  await tick(30);
  return new Response(JSON.stringify({ t: req.headers.get(header) }), {
    headers: { "content-type": "application/json", "cache-control": "max-age=60" }
  });
};

afterEach(() => __setCredentialDigestForTests(undefined));

describe("API-key headers", () => {
  for (const [name, make] of [
    ["cache", () => cache()],
    ["cacheWithSWR", () => cacheWithSWR()]
  ] as const) {
    it(`${name} never shares a response between different X-API-Key callers`, async () => {
      const c = createClient({
        transport: async (req) => json({ tenant: req.headers.get("x-api-key") }),
        plugins: [make()]
      });
      await c.get("https://api.test/me", { headers: { "x-api-key": "A" } });
      await tick();
      const b = await c.get("https://api.test/me", { headers: { "x-api-key": "B" } });
      expect(b.data.tenant).toBe("B");
    });
  }
});

describe("sensitiveHeaders", () => {
  for (const header of [
    "authorization",
    "x-api-key",
    "api-key",
    "x-auth-token",
    "x-access-token",
    "x-goog-api-key",
    "private-token",
    "x-amz-security-token",
    "proxy-authorization",
    "cookie"
  ]) {
    it(`dedupe() never merges callers with different ${header}`, async () => {
      const c = createClient({
        transport: tenantTransport(header),
        plugins: [dedupe({ maxAge: 60_000 })]
      });
      const [, b] = await Promise.all([
        c.get("https://api.test/me", { headers: { [header]: "A" } }),
        c.get("https://api.test/me", { headers: { [header]: "B" } })
      ]);
      expect(b.data.t).toBe("B");
      await tick();
      const later = await c.get("https://api.test/me", { headers: { [header]: "C" } });
      expect(later.data.t).toBe("C");
    });
  }

  it("dedupe() and cache() honour the client's sensitiveHeaders and the plugin option", async () => {
    for (const make of [() => dedupe({ maxAge: 60_000 }), () => cache(), () => cacheWithSWR()]) {
      const c = createClient({
        sensitiveHeaders: ["X-Tenant-Token"],
        transport: tenantTransport("x-tenant-token"),
        plugins: [make()]
      });
      await c.get("https://api.test/me", { headers: { "x-tenant-token": "A" } });
      await tick();
      expect(
        (await c.get("https://api.test/me", { headers: { "x-tenant-token": "B" } })).data.t
      ).toBe("B");
    }
    for (const make of [
      () => dedupe({ maxAge: 60_000, sensitiveHeaders: ["x-org"] }),
      () => cache({ sensitiveHeaders: ["x-org"] })
    ]) {
      const c = createClient({ transport: tenantTransport("x-org"), plugins: [make()] });
      await c.get("https://api.test/me", { headers: { "x-org": "A" } });
      await tick();
      expect((await c.get("https://api.test/me", { headers: { "x-org": "B" } })).data.t).toBe("B");
    }
  });

  it("dedupe keys never contain credential values in clear", async () => {
    const keys: string[] = [];
    const c = createClient({
      sensitiveHeaders: ["x-tenant-token"],
      transport: tenantTransport("x-tenant-token"),
      plugins: [dedupe({ maxAge: 60_000, onDedupe: (k) => keys.push(k) })]
    });
    const headers = { "x-tenant-token": "super-secret-value", authorization: "Bearer top-secret" };
    await Promise.all([
      c.get("https://api.test/me", { headers }),
      c.get("https://api.test/me", { headers })
    ]);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k).not.toContain("super-secret");
      expect(k).not.toContain("top-secret");
    }
  });
});

describe("key collisions", () => {
  it("forced constant credential digest + URL-only key: no in-flight join, no maxAge reuse", async () => {
    __setCredentialDigestForTests(() => "collide");
    const joined: string[] = [];
    const c = createClient({
      sensitiveHeaders: ["x-tenant-token"],
      transport: echo("x-tenant-token"),
      plugins: [
        dedupe({ maxAge: 60_000, keyGenerator: (r) => r.url, onDedupe: (k) => joined.push(k) })
      ]
    });
    const [a, b] = await Promise.all([
      c.get("https://api.test/me", { headers: { "x-tenant-token": "X" } }),
      c.get("https://api.test/me", { headers: { "x-tenant-token": "Y" } })
    ]);
    expect(a.data.t).toBe("X");
    expect(b.data.t).toBe("Y");
    await tick();
    expect(
      (await c.get("https://api.test/me", { headers: { "x-tenant-token": "Z" } })).data.t
    ).toBe("Z");
    expect(
      (await c.get("https://api.test/me", { headers: { authorization: "Bearer Q" } })).data.t
    ).toBe(null);
    expect(joined).toEqual([]);
    // same tenant still shares
    const [d, e] = await Promise.all([
      c.get("https://api.test/x", { headers: { "x-tenant-token": "X" } }),
      c.get("https://api.test/x", { headers: { "x-tenant-token": "X" } })
    ]);
    expect([d.data.t, e.data.t]).toEqual(["X", "X"]);
    expect(joined.length).toBe(1);
  });

  it("forced collision in cache({ cacheAuthenticated }) and cacheWithSWR(): no cross-tenant hit", async () => {
    __setCredentialDigestForTests(() => "collide");
    for (const make of [
      () => cache({ cacheAuthenticated: true }),
      () => cacheWithSWR({ cacheAuthenticated: true })
    ]) {
      const c = createClient({ transport: echo("authorization"), plugins: [make()] });
      expect((await c.get("https://api.test/me", { headers: { authorization: "A" } })).data.t).toBe(
        "A"
      );
      await tick();
      expect((await c.get("https://api.test/me", { headers: { authorization: "B" } })).data.t).toBe(
        "B"
      );
      await tick();
      expect(
        (await c.get("https://api.test/me", { headers: { authorization: "A" } })).data.t
      ).toMatch(/A|B/);
    }
  });

  it("the credential digest is keyed and 128-bit; keys and onDedupe never carry values", async () => {
    expect(credentialDigest("authorization:Bearer x")).toMatch(/^[0-9a-f]{32}$/);
    expect(credentialDigest("a")).not.toBe(credentialDigest("b"));
    const keys: string[] = [];
    const c = createClient({
      transport: echo("x-org"),
      plugins: [dedupeWithHeaders(["x-org"], { maxAge: 60_000, onDedupe: (k) => keys.push(k) })]
    });
    const h = { headers: { "x-org": "SECRET3" } };
    await Promise.all([c.get("https://api.test/o", h), c.get("https://api.test/o", h)]);
    const [p, q] = await Promise.all([
      c.get("https://api.test/p", { headers: { "x-org": "A" } }),
      c.get("https://api.test/p", { headers: { "x-org": "B" } })
    ]);
    expect([p.data.t, q.data.t]).toEqual(["A", "B"]);
    expect(keys.length).toBe(1);
    expect(keys.join()).not.toContain("SECRET3");
  });
});

describe("sensitiveHeaders per request", () => {
  for (const meta of [
    { sensitiveHeaders: [] },
    { sensitiveHeaders: undefined },
    { sensitiveHeaders: "x-session" },
    { sensitiveHeaders: ["x-session"] }
  ]) {
    it(`meta ${JSON.stringify(meta)}`, async () => {
      for (const make of [() => dedupe({ maxAge: 60_000 }), () => cache()]) {
        const c = createClient({
          sensitiveHeaders: ["x-tenant-token"],
          transport: echo("x-tenant-token"),
          plugins: [make()]
        });
        await c.get("https://api.test/me", { headers: { "x-tenant-token": "A" }, meta });
        await tick();
        expect(
          (await c.get("https://api.test/me", { headers: { "x-tenant-token": "B" }, meta })).data.t
        ).toBe("B");
      }
    });
  }

  it("an earlier plugin emptying ctx.meta.sensitiveHeaders does not remove the client list", async () => {
    const c = createClient({
      sensitiveHeaders: ["x-tenant-token"],
      transport: echo("x-tenant-token"),
      plugins: [
        async (ctx, next) => {
          (ctx.meta.sensitiveHeaders as string[]).length = 0;
          await next();
        },
        cache()
      ]
    });
    await c.get("https://api.test/me", { headers: { "x-tenant-token": "A" } });
    await tick();
    expect(
      (await c.get("https://api.test/me", { headers: { "x-tenant-token": "B" } })).data.t
    ).toBe("B");
  });

  it("a request can add names (string or array)", async () => {
    const c = createClient({ transport: echo("x-session"), plugins: [cache()] });
    await c.get("https://api.test/me", {
      headers: { "x-session": "A" },
      meta: { sensitiveHeaders: "X-Session" }
    });
    await tick();
    expect(
      (
        await c.get("https://api.test/me", {
          headers: { "x-session": "B" },
          meta: { sensitiveHeaders: ["x-session"] }
        })
      ).data.t
    ).toBe("B");
  });
});

describe("sensitiveHeaders validation", () => {
  it("trims and lower-cases; invalid names throw ConfigurationError at creation, never per request", async () => {
    const c = createClient({
      sensitiveHeaders: [" X-Tenant ", ""],
      transport: echo("x-tenant"),
      plugins: [cache(), dedupe()]
    });
    await c.get("https://api.test/me", { headers: { "x-tenant": "A" } });
    await tick();
    expect((await c.get("https://api.test/me", { headers: { "x-tenant": "B" } })).data.t).toBe("B");
    for (const bad of ["x tenant", "x-tenant:", "x\r\ny", 42 as any]) {
      expect(() => createClient({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
      expect(() => createSafeClient({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
      expect(() => cache({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
      expect(() => dedupe({ sensitiveHeaders: [bad] })).toThrow(ConfigurationError);
    }
    // invalid per-request names are ignored, the request still succeeds
    const d = createClient({ transport: echo("x-a"), plugins: [cache(), dedupe()] });
    const r = await d.get("https://api.test/me", {
      meta: { sensitiveHeaders: ["bad name", "x-a:"] }
    });
    expect(r.status).toBe(200);
  });
});

describe("custom keyGenerator", () => {
  it("dedupe({ keyGenerator }) separates default and client credential headers", async () => {
    for (const header of ["authorization", "cookie", "x-api-key", "x-tenant"]) {
      const c = createClient({
        sensitiveHeaders: ["x-tenant"],
        transport: echo(header),
        plugins: [dedupe({ maxAge: 60_000, keyGenerator: (r) => r.url })]
      });
      const [, b] = await Promise.all([
        c.get("https://api.test/me", { headers: { [header]: "A" } }),
        c.get("https://api.test/me", { headers: { [header]: "B" } })
      ]);
      expect(b.data.t, header).toBe("B");
      await tick();
      expect(
        (await c.get("https://api.test/me", { headers: { [header]: "C" } })).data.t,
        header
      ).toBe("C");
    }
  });

  it("cache({ cacheAuthenticated, keyGenerator }) keeps one entry per credential set", async () => {
    let calls = 0;
    const transport = async (req: Request) => {
      calls++;
      return echo("authorization")(req);
    };
    const c = createClient({
      transport,
      plugins: [cache({ cacheAuthenticated: true, keyGenerator: (r) => r.url })]
    });
    await c.get("https://api.test/me", { headers: { authorization: "A" } });
    await tick();
    expect((await c.get("https://api.test/me", { headers: { authorization: "B" } })).data.t).toBe(
      "B"
    );
    await tick();
    expect((await c.get("https://api.test/me", { headers: { authorization: "A" } })).data.t).toBe(
      "A"
    );
    expect(calls).toBe(2);
  });
});
