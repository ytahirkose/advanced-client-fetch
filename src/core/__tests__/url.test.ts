import { afterEach, describe, expect, it, vi } from "vitest";
import { buildURL, createClient, isWithinBaseURL, ValidationError } from "../index";

const makeClient = (allowAbsoluteUrls?: boolean) => {
  const seen: string[] = [];
  const client = createClient({
    baseURL: "https://api.example.com/v1",
    headers: { authorization: "Bearer secret" },
    ...(allowAbsoluteUrls !== undefined ? { allowAbsoluteUrls } : {}),
    transport: async (req) => {
      seen.push(req.url);
      return new Response("ok");
    }
  });
  return { client, seen };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

const base = "https://api.example.com/v1";

const URL_ = "https://api.test/x";

describe("allowAbsoluteUrls", () => {
  it("default keeps axios/fetch semantics (absolute URL replaces baseURL)", async () => {
    const { client, seen } = makeClient();
    await client.get("https://evil.example.net/steal");
    expect(seen[0]).toBe("https://evil.example.net/steal");
  });

  it("false keeps every URL below baseURL so default credentials cannot leak", async () => {
    const { client, seen } = makeClient(false);
    await client.get("https://evil.example.net/steal");
    await client.get("//evil.example.net/steal");
    await client.get("/users", { query: { page: 1 } });
    expect(seen).toEqual([
      "https://api.example.com/v1/https://evil.example.net/steal",
      "https://api.example.com/v1/evil.example.net/steal",
      "https://api.example.com/v1/users?page=1"
    ]);
  });

  it("can be overridden per request and is exposed on buildURL", async () => {
    const { client, seen } = makeClient(false);
    await client.get("https://other.example.com/x", { allowAbsoluteUrls: true });
    expect(seen[0]).toBe("https://other.example.com/x");
    expect(buildURL("https://a.test", "https://b.test/x", undefined, undefined, false)).toBe(
      "https://a.test/https://b.test/x"
    );
  });
});

describe("allowAbsoluteUrls containment", () => {
  it("dot segments cannot climb out of the baseURL path", async () => {
    const base = "https://api.example.com/v1/tenant/42";
    for (const path of ["../../admin", "%2e%2e/%2e%2e/admin", ".%2E/.%2e/other-tenant", ".."]) {
      expect(() => buildURL(base, path, undefined, undefined, false)).toThrow(/outside baseURL/);
    }
    expect(buildURL(base, "users/1", { a: 1 }, undefined, false)).toBe(
      "https://api.example.com/v1/tenant/42/users/1?a=1"
    );
    expect(buildURL("https://api.example.com", "../x", undefined, undefined, false)).toBe(
      "https://api.example.com/../x"
    );
    expect(isWithinBaseURL("https://api.example.com/v1x", "https://api.example.com/v1")).toBe(
      false
    );
    expect(isWithinBaseURL("/api/a", "/api")).toBe(true);

    const client = createClient({
      baseURL: base,
      allowAbsoluteUrls: false,
      transport: async () => new Response("x")
    });
    await expect(client.get("../../admin")).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("query parameters", () => {
  it("params serialise Dates/objects, go before #fragment, keep the baseURL query", () => {
    const d = new Date("2026-12-22T00:00:00Z");
    expect(buildURL(undefined, "https://a.test/x", { at: d, f: { a: 1 } })).toBe(
      `https://a.test/x?at=${encodeURIComponent(d.toISOString())}&f=${encodeURIComponent('{"a":1}')}`
    );
    expect(buildURL(undefined, "https://a.test/x#top", { q: 1 })).toBe("https://a.test/x?q=1#top");
    expect(buildURL("https://a.test/api?key=k", "/items", { q: 1 })).toBe(
      "https://a.test/api/items?key=k&q=1"
    );
  });
});

describe("encoded dot segments", () => {
  it("rejects encoded separators inside dot segments with allowAbsoluteUrls: false; keeps encoded IDs", () => {
    const base = "https://api.example.com/v1";
    for (const path of [
      "..%2fadmin",
      "%2E%2E%2Fadmin",
      "..%5cadmin",
      "%2e%2e%5Cadmin",
      "x/..%2F..%2Fadmin",
      "%252e%252e%252fadmin"
    ]) {
      expect(() => buildURL(base, path, undefined, undefined, false), path).toThrow(
        /outside baseURL/
      );
      expect(isWithinBaseURL(`${base}/${path}`, base), path).toBe(false);
    }
    expect(buildURL(base, "projects/group%2Fproject", undefined, undefined, false)).toBe(
      "https://api.example.com/v1/projects/group%2Fproject"
    );
  });

  it("protocol-relative URLs: unchanged with allowAbsoluteUrls: true, a path below baseURL with false (as in 1.8)", async () => {
    expect(buildURL("https://api.example.com", "//cdn.example/x")).toBe("//cdn.example/x");
    expect(buildURL("https://api.example.com/v1", "//users", undefined, undefined, false)).toBe(
      "https://api.example.com/v1/users"
    );
    expect(
      buildURL("https://api.example.com/v1", "//evil.example/x", undefined, undefined, false)
    ).toBe("https://api.example.com/v1/evil.example/x");
  });
});

describe("disguised dot segments", () => {
  it("rejects ..; path parameters, deep encodings, overlong UTF-8, %u and fullwidth separators", () => {
    for (const path of [
      "..;/admin",
      "x/..;/..;/admin",
      "%2e%2e;/admin",
      "%2525252e%2525252e%2525252fadmin",
      "%c0%ae%c0%ae/admin",
      "..%c0%afadmin",
      "%e0%80%ae%e0%80%ae/admin",
      "x/%2e%2e%u002fadmin",
      "%u002e%u002e%u005cadmin",
      "..%ef%bc%8fadmin",
      "..%00/admin",
      "x/%20..%20%2fadmin"
    ]) {
      expect(() => buildURL(base, path, undefined, undefined, false), path).toThrow(
        /outside baseURL/
      );
    }
  });

  it("keeps legitimate encoded IDs (no false positives)", () => {
    for (const path of [
      "files/a%2Fb",
      "files/report..final.pdf",
      "files/..hidden",
      "files/a..b%2Fc",
      "q/%2E%2Ebashrc",
      "tags/C%2B%2B",
      "users/john%40x.com",
      "search/100%25",
      "pkg/%40scope%2Fname",
      "x/%2E%2E%2E",
      "x/a%2F..b",
      "x/%252F",
      "x/..%2e",
      "x/%2e",
      "x/...",
      "x/%E2%80%A5",
      "x/a%2F.%2Fb",
      "items/%2e%2e%20draft",
      "x/%ZZ..%2f",
      "matrix;v=1/a"
    ]) {
      expect(() => buildURL(base, path, undefined, undefined, false), path).not.toThrow();
    }
  });
});

describe("query values", () => {
  it("query: dates as ISO 8601, objects as JSON", async () => {
    let url = "";
    const c = createClient({ transport: async (r) => ((url = r.url), new Response("")) });
    await c.get(URL_, { query: { d: new Date(0), o: { a: 1 }, l: [1, 2] } });
    expect(new URL(url).searchParams.get("d")).toBe("1970-01-01T00:00:00.000Z");
    expect(new URL(url).searchParams.get("o")).toBe('{"a":1}');
    expect(new URL(url).searchParams.getAll("l")).toEqual(["1", "2"]);
  });

  it("query: objects with a text form of their own are sent as that text", async () => {
    let url = "";
    const transport = async (req: Request) => ((url = req.url), new Response("{}"));
    class Decimal {
      toString() {
        return "1.5";
      }
      toJSON() {
        return "1.5";
      }
    }
    const query = {
      u: new URL("https://x.y/z"),
      s: new URLSearchParams("a=1"),
      d: new Decimal(),
      o: { a: 1 },
      n: Object.create(null)
    } as any;
    await createClient({ transport }).get("https://example.com/", { query });
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      u: "https://x.y/z",
      s: "a=1",
      d: "1.5",
      o: '{"a":1}',
      n: "{}"
    });
  });
});
