import { describe, expect, it } from "vitest";
import { createAxiosAdapter } from "../index";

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

const U = "https://api.test/";

describe("accessors", () => {
  it("response headers have case-insensitive get()/has() without changing keys", async () => {
    const axios = createAxiosAdapter({
      transport: async () =>
        new Response("{}", {
          headers: { "content-type": "application/json", "X-Request-Id": "r1" }
        })
    } as any);
    const res = await axios.get("https://api.test/h");
    expect((res.headers as any).get("X-REQUEST-ID")).toBe("r1");
    expect((res.headers as any).has("content-type")).toBe(true);
    expect(Object.keys(res.headers)).not.toContain("get");
    expect(JSON.parse(JSON.stringify(res.headers))["x-request-id"]).toBe("r1");
  });
});

describe("removal", () => {
  it.each([null, false, undefined])("header %s removes a default header", async (value) => {
    for (const headers of [
      { Authorization: "S" },
      { common: { Authorization: "S" } },
      { get: { Authorization: "S" } }
    ]) {
      const api = make({ headers });
      expect((await api.get(U)).data.auth).toBe("S");
      expect((await api.get(U, { headers: { authorization: value } as any })).data.auth).toBeNull();
      expect(
        (await api.create({ headers: { Authorization: value } as any }).get(U)).data.auth
      ).toBeNull();
      expect((await api.get(U)).data.auth).toBe("S");
    }
  });
});

describe("server-sent names", () => {
  it("a response header named like an accessor does not break the accessors", async () => {
    const api = createAxiosAdapter({
      transport: async () => new Response("{}", { headers: { get: "x", "x-a": "1" } })
    });
    const { headers } = await api.get("https://api.test/");
    expect(headers.get("X-A")).toBe("1");
  });
});
