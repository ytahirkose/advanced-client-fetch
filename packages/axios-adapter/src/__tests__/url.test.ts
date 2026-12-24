import { describe, expect, it } from "vitest";
import { createAxiosAdapter } from "../index";

const echo = (seen: Request[]) => async (req: Request) => {
  seen.push(req);
  return new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
};

const U = "https://api.test/";

describe("containment", () => {
  it("allowAbsoluteUrls: false rejects dot segments that climb out of baseURL", async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({
      baseURL: "https://api.test/v1/tenant/42",
      allowAbsoluteUrls: false,
      transport: echo(seen)
    });
    for (const path of ["../../admin", "%2e%2e/%2e%2e/admin", ".%2E/.%2e/other"]) {
      await expect(api.get(path)).rejects.toMatchObject({ code: "ERR_INVALID_URL" });
    }
    await api.get("users/7?x=1");
    expect(seen[0]!.url).toBe("https://api.test/v1/tenant/42/users/7?x=1");
    expect(seen).toHaveLength(1);
  });
});

describe("encoded dot segments", () => {
  it("rejects encoded separators inside dot segments with allowAbsoluteUrls: false", async () => {
    const axios = createAxiosAdapter({
      baseURL: "https://api.example.com/v1",
      allowAbsoluteUrls: false,
      transport: async () => new Response("{}", { headers: { "content-type": "application/json" } })
    } as any);
    for (const path of ["..%2fadmin", "%2E%2E%2Fadmin", "..%5cadmin"]) {
      await expect(axios.get(path)).rejects.toMatchObject({ code: "ERR_INVALID_URL" });
    }
    await expect(axios.get("projects/group%2Fproject")).resolves.toMatchObject({ status: 200 });
  });
});

describe("disguised dot segments", () => {
  it("rejects ..; and overlong forms; //host stays a path below baseURL", async () => {
    const seen: string[] = [];
    const axios = createAxiosAdapter({
      baseURL: "https://api.example.com/v1",
      allowAbsoluteUrls: false,
      transport: async (req: Request) => {
        seen.push(req.url);
        return new Response("{}", { headers: { "content-type": "application/json" } });
      }
    } as any);
    for (const path of ["..;/admin", "%c0%ae%c0%ae/admin", "x/%2e%2e%u002fadmin"]) {
      await expect(axios.get(path)).rejects.toMatchObject({ code: "ERR_INVALID_URL" });
    }
    await axios.get("//users");
    expect(seen).toEqual(["https://api.example.com/v1/users"]);
  });
});

describe("params", () => {
  const make = (options: any = {}) =>
    createAxiosAdapter({
      transport: async (r: Request) =>
        new Response(
          JSON.stringify({
            url: r.url,
            auth: r.headers.get("authorization"),
            type: r.headers.get("content-type"),
            body: await r.text()
          })
        ),
      ...options
    });

  it("params: null drops the default params", async () => {
    expect((await make({ params: { a: 1 } }).get(U, { params: null as any })).data.url).toBe(U);
  });

  it("preserves query strings in baseURL when combining with a path", async () => {
    const api = make({ baseURL: "https://api.example.com/v1?key=1" });
    expect((await api.get("/users")).data.url).toBe("https://api.example.com/v1/users?key=1");
    expect((await api.get("/users?page=2#top")).data.url).toBe(
      "https://api.example.com/v1/users?page=2&key=1#top"
    );
  });
});

describe("allowAbsoluteUrls", () => {
  const make = (options: Record<string, unknown> = {}) => {
    const seen: Request[] = [];
    const inits: unknown[] = [];
    const api = createAxiosAdapter({
      baseURL: "https://api.example.com",
      headers: { Authorization: "Bearer secret" },
      ...options,
      transport: async (req: Request, init?: unknown) => {
        seen.push(req);
        inits.push(init);
        return new Response("{}", { headers: { "content-type": "application/json" } });
      }
    } as any);
    return { api, seen, inits };
  };

  it("allowAbsoluteUrls: false keeps absolute and protocol-relative URLs below baseURL", async () => {
    const { api, seen } = make({ allowAbsoluteUrls: false });
    await api.get("https://evil.example.net/x");
    await api.get("//evil.example.net/y");
    expect(seen.map((r) => r.url)).toEqual([
      "https://api.example.com/https://evil.example.net/x",
      "https://api.example.com/evil.example.net/y"
    ]);
    expect(api.getUri({ url: "https://evil.example.net/z" })).toBe(
      "https://api.example.com/https://evil.example.net/z"
    );
  });

  it("default and per-request allowAbsoluteUrls keep axios semantics", async () => {
    const { api, seen } = make({ allowAbsoluteUrls: false });
    await api.get("https://other.example.com/x", { allowAbsoluteUrls: true });
    const plain = make();
    await plain.api.get("https://other.example.com/y");
    expect(seen[0]!.url).toBe("https://other.example.com/x");
    expect(plain.seen[0]!.url).toBe("https://other.example.com/y");
  });
});
