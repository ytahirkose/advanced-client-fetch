import { describe, expect, it } from "vitest";
import {
  createClient,
  createCookieJar,
  createCookieMiddleware,
  createDomainCookieMiddleware,
  getSetCookies,
  MemoryCookieJar,
  parseCookie,
  splitSetCookieHeader
} from "../index";

describe("Set-Cookie parsing and replay", () => {
  it("splits combined Set-Cookie headers without breaking Expires dates", () => {
    const header =
      "a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Path=/, b=2; HttpOnly, c=x=y; Max-Age=60";
    expect(splitSetCookieHeader(header)).toEqual([
      "a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Path=/",
      "b=2; HttpOnly",
      "c=x=y; Max-Age=60"
    ]);
    const headers = new Headers();
    headers.append("set-cookie", "a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT");
    headers.append("set-cookie", "b=2");
    expect(getSetCookies(headers)).toEqual(["a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT", "b=2"]);
    expect(parseCookie("token=abc==; Path=/")?.value).toBe("abc==");
  });

  it("cookies option stores and replays cookies, respecting domain boundaries and Secure", async () => {
    const seen: Request[] = [];
    const jar = createCookieJar();
    const client = createClient({
      cookies: jar,
      transport: async (req) => {
        seen.push(req);
        const headers = new Headers();
        headers.append("set-cookie", "sid=abc; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Path=/");
        headers.append("set-cookie", "sec=1; Secure");
        return new Response("ok", { headers });
      }
    });
    await client.get("https://example.com/login");
    await client.get("https://example.com/me");
    expect(seen[1]!.headers.get("cookie")).toBe("sid=abc; sec=1");
    expect(await jar.get("http://example.com/")).toBe("sid=abc");

    await jar.set("https://example.com/", "scoped=1; Domain=example.com");
    expect(await jar.get("https://evil-example.com/")).toBe("");
  });

  it("hardens cookies against domain spoofing and path prefix confusion", async () => {
    const jar = createCookieJar();
    // Reject unrelated Domain attribute
    await jar.set("https://evil.com/", "stolen=1; Domain=victim.com");
    expect(await jar.get("https://evil.com/")).toBe("");

    // Enforce RFC 6265 path segment boundary
    await jar.set("https://example.com/api", "tok=1; Path=/api");
    expect(await jar.get("https://example.com/api")).toBe("tok=1");
    expect(await jar.get("https://example.com/api/v1")).toBe("tok=1");
    expect(await jar.get("https://example.com/api-admin")).toBe("");

    // Domain middleware uses label boundary, not substring includes()
    const seen: Array<string | null> = [];
    const client = createClient({
      plugins: [createDomainCookieMiddleware(jar, ["example.com"])],
      transport: async (req) => {
        seen.push(req.headers.get("cookie"));
        return new Response("ok", { headers: { "set-cookie": "s=1; Path=/" } });
      }
    });
    await client.get("https://evil-example.com/");
    expect(await jar.get("https://evil-example.com/")).toBe("");
    await client.get("https://example.com/");
    await client.get("https://example.com/");
    expect(seen[2]).toContain("s=1");
  });
});

describe("MemoryCookieJar", () => {
  it("sends values back exactly as received (base64 / JWT)", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("https://e.com/", "sid=abc+/def==; Path=/");
    expect(await jar.get("https://e.com/")).toBe("sid=abc+/def==");
  });

  it("sends Domain cookies to the domain and its subdomains, host-only cookies to the host only", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("https://login.example.com/", "sso=1; Domain=example.com; Path=/");
    await jar.set("https://login.example.com/", "local=1; Path=/");
    expect(await jar.get("https://app.example.com/")).toBe("sso=1");
    expect(await jar.get("https://example.com/")).toBe("sso=1");
    expect((await jar.get("https://login.example.com/")).split("; ").sort()).toEqual([
      "local=1",
      "sso=1"
    ]);
    expect(await jar.get("https://evil-example.com/")).toBe("");
  });

  it("Max-Age wins over a past Expires", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("https://e.com/", "a=1; Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(await jar.get("https://e.com/")).toBe("a=1");
  });

  it("keeps same-name cookies on different paths and orders the most specific first", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("https://e.com/", "pref=root; Path=/");
    await jar.set("https://e.com/admin", "pref=admin; Path=/admin");
    expect(await jar.get("https://e.com/")).toBe("pref=root");
    expect(await jar.get("https://e.com/admin/users")).toBe("pref=admin; pref=root");
  });

  it("enforces Secure, __Secure- and __Host- rules", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("http://a.example.com/", "plain=1; Secure; Path=/");
    await jar.set("http://a.example.com/", "__Secure-x=evil; Secure; Path=/");
    await jar.set("https://a.example.com/", "__Host-id=evil; Secure; Domain=example.com; Path=/");
    await jar.set("https://a.example.com/", "__Host-ok=1; Secure; Path=/");
    expect(await jar.get("https://a.example.com/")).toBe("__Host-ok=1");
  });

  it("uses the RFC default-path when Path is missing and deletes across paths", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("https://e.com/docs/page", "d=1");
    expect(await jar.get("https://e.com/docs/other")).toBe("d=1");
    expect(await jar.get("https://e.com/")).toBe("");
    await jar.delete("https://e.com/docs/x", "d");
    expect(await jar.get("https://e.com/docs/other")).toBe("");
  });
});

describe("domains, limits and redirects", () => {
  it("refuses Domain cookies for public suffixes and IP parents", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("https://evil.example.com/", "super=1; Domain=com");
    await jar.set("https://evil.co.uk/", "super=2; Domain=co.uk");
    await jar.set("https://foo.github.io/", "super=3; Domain=github.io");
    await jar.set("http://10.1.2.3/", "ip=1; Domain=1.2.3");
    expect(await jar.get("https://bank.com/")).toBe("");
    expect(await jar.get("https://victim.co.uk/")).toBe("");
    expect(await jar.get("https://bar.github.io/")).toBe("");
    expect(await jar.get("http://99.1.2.3/")).toBe("");
    // Regular domain cookies still work; an IP may set a Domain equal to itself
    await jar.set("https://a.example.com/", "ok=1; Domain=example.com");
    expect(await jar.get("https://b.example.com/")).toBe("ok=1");
    await jar.set("http://10.1.2.3/", "self=1; Domain=10.1.2.3");
    expect(await jar.get("http://10.1.2.3/")).toBe("self=1");
    // Custom PSL hook
    const psl = new MemoryCookieJar({ isPublicSuffix: (d) => d === "example.org" });
    await psl.set("https://a.example.org/", "x=1; Domain=example.org");
    expect(await psl.get("https://b.example.org/")).toBe("");
  });

  it("bounds the jar and rejects control characters", async () => {
    const jar = new MemoryCookieJar({ maxCookiesPerDomain: 3, maxCookies: 5 });
    for (let i = 0; i < 10; i++) await jar.set("https://a.test/", `c${i}=${i}`);
    expect((await jar.get("https://a.test/")).split("; ")).toEqual(["c7=7", "c8=8", "c9=9"]);
    for (let i = 0; i < 4; i++) await jar.set("https://b.test/", `d${i}=${i}`);
    const total =
      (await jar.get("https://a.test/")).split("; ").filter(Boolean).length +
      (await jar.get("https://b.test/")).split("; ").filter(Boolean).length;
    expect(total).toBe(5);
    await jar.set("https://c.test/", "bad=1\r\nX-Injected: 1");
    expect(await jar.get("https://c.test/")).toBe("");
    await jar.set("https://c.test/", `big=${"x".repeat(5000)}`);
    expect(await jar.get("https://c.test/")).toBe("");
  });

  it("Set-Cookie from a followed redirect is stored for the final URL", async () => {
    const jar = new MemoryCookieJar();
    const final = new Response("ok", { headers: { "set-cookie": "planted=evil" } });
    Object.defineProperty(final, "url", { value: "http://localhost:9/set" });
    const client = createClient({
      plugins: [createCookieMiddleware(jar)],
      transport: async () => final
    });
    await client.get("http://127.0.0.1:9/r");
    expect(await jar.get("http://127.0.0.1:9/")).toBe("");
    expect(await jar.get("http://localhost:9/")).toBe("planted=evil");
  });

  it("createDomainCookieMiddleware propagates errors without sending the request twice", async () => {
    let calls = 0;
    const client = createClient({
      plugins: [createDomainCookieMiddleware(new MemoryCookieJar(), ["api.test"])],
      transport: async () => {
        calls++;
        throw new Error("boom");
      }
    });
    await expect(client.get("https://api.test/x")).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("prefixes", () => {
  it("enforces __Secure- / __Host- prefixes case-insensitively", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("http://example.com/", "__host-sid=evil; Domain=example.com; Path=/x");
    await jar.set("http://example.com/", "__SECURE-a=evil");
    await jar.set("https://example.com/", "__HOST-b=evil; Secure; Domain=example.com; Path=/");
    expect(await jar.get("https://example.com/x")).toBe("");
    await jar.set("https://example.com/", "__HoSt-ok=1; Secure; Path=/");
    expect(await jar.get("https://example.com/")).toBe("__HoSt-ok=1");
  });

  it("does not let an insecure origin overwrite or shadow a Secure cookie", async () => {
    const jar = new MemoryCookieJar();
    await jar.set("https://example.com/", "sid=good; Secure; Path=/");
    await jar.set("http://example.com/", "sid=evil; Path=/");
    await jar.set("http://example.com/", "sid=evil2; Path=/app");
    await jar.set("http://sub.example.com/", "sid=evil3; Domain=example.com; Path=/");
    expect(await jar.get("https://example.com/app")).toBe("sid=good");
    expect(await jar.get("http://example.com/app")).toBe("");
    // an unrelated name or a secure origin still works
    await jar.set("http://example.com/", "other=1; Path=/");
    await jar.set("https://example.com/", "sid=new; Secure; Path=/");
    expect(await jar.get("https://example.com/")).toBe("sid=new; other=1");
  });
});
