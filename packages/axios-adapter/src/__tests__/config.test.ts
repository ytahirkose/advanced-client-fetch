import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createAxiosAdapter } from "../index";

const echo = (seen: Request[]) => async (req: Request) => {
  seen.push(req);
  return new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
};

const U = "https://api.test/";

describe("instances and defaults", () => {
  it("instances created from one config object never share header objects", async () => {
    const base = {
      baseURL: "https://api.test",
      headers: { common: { Accept: "application/json" } }
    };
    const seenA: Request[] = [];
    const seenB: Request[] = [];
    const userA = createAxiosAdapter({ ...base, transport: echo(seenA) });
    const userB = createAxiosAdapter({ ...base, transport: echo(seenB) });
    (userA.defaults.headers as any).common.Authorization = "Bearer USER_A";
    await userB.get("/me");
    expect(seenB[0]!.headers.get("authorization")).toBeNull();
    expect(base.headers.common).toEqual({ Accept: "application/json" });
    await userA.get("/me");
    expect(seenA[0]!.headers.get("authorization")).toBe("Bearer USER_A");
  });

  it("defaults.headers.common and method groups exist", async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({ baseURL: "https://api.test", transport: echo(seen) });
    (api.defaults.headers as any).common.Authorization = "Bearer T";
    (api.defaults.headers as any).post["X-Post"] = "1";
    await api.post("/x", { a: 1 });
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer T");
    expect(seen[0]!.headers.get("x-post")).toBe("1");
  });
});

describe("inheritance", () => {
  it("create() inherits defaults changed after creation", async () => {
    const seen: Record<string, string | null>[] = [];
    const axios = createAxiosAdapter({
      transport: async (req: Request) => {
        seen.push({ url: req.url, auth: req.headers.get("x-token") });
        return new Response("{}", { headers: { "content-type": "application/json" } });
      }
    } as any);
    axios.defaults.baseURL = "https://api.test/v2";
    axios.defaults.headers!.common["X-Token"] = "t1";
    const child = axios.create({ timeout: 1000 });
    await child.get("/users");
    expect(seen[0]).toEqual({ url: "https://api.test/v2/users", auth: "t1" });
  });
});

describe("peer range", () => {
  it("requires a core that enforces maxContentLength on streamed bodies (1.9.0+) with the 1.9.1 fixes", () => {
    // With core 1.6–1.8 (admitted by the old `^1.6.0`), `responseType: 'stream'` and `data:` URLs
    // ignored maxContentLength (the axios CVE-2025-58754 class this adapter documents as covered).
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    expect(pkg.peerDependencies["advanced-client-fetch"]).toBe("^1.9.1");
  });
});

describe("undefined options", () => {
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

  it("undefined options keep the defaults", async () => {
    const api = make({
      baseURL: `${U}v1`,
      allowAbsoluteUrls: false,
      auth: { username: "u", password: "p" },
      maxContentLength: 1
    });
    const unset = { allowAbsoluteUrls: undefined, auth: undefined, baseURL: undefined };
    for (const [client, config] of [
      [api, unset],
      [api.create(unset), {}]
    ] as const) {
      const res = await client.get("https://evil.test/x", { ...config, maxContentLength: 9999 });
      expect(res.data.url).toBe(`${U}v1/https://evil.test/x`);
      expect(res.data.auth).toBe("Basic dTpw");
    }
    await expect(api.get("x", { maxContentLength: undefined })).rejects.toThrow();
    const strict = make({ transport: async () => new Response("", { status: 500 }) });
    expect((await strict.get(U, { validateStatus: undefined })).status).toBe(500);
  });
});

describe("fetchOptions", () => {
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

  it("forwards core fetchOptions (e.g. an undici dispatcher) to the transport", async () => {
    const { api, inits } = make({ fetchOptions: { dispatcher: "agent" } });
    await api.get("/x");
    expect(inits[0]).toEqual({ dispatcher: "agent" });
  });
});
