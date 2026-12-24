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

describe("forms", () => {
  it("encodes objects as a form when the content type says so", async () => {
    const send = async (data: any, type = "application/x-www-form-urlencoded") =>
      (await make().post(U, data, { headers: { "content-type": type } })).data;
    const form = async (data: any) => decodeURIComponent((await send(data)).body);
    expect((await send({ a: 1, b: "x y", c: null })).body).toBe("a=1&b=x+y");
    expect((await send({ a: 1 })).type).toContain("x-www-form-urlencoded");
    expect(await form({ a: [1, 2], b: [{ x: 1 }], c: { d: { e: 1 } }, t: new Date(0) })).toBe(
      "a[]=1&a[]=2&b[0][x]=1&c[d][e]=1&t=1970-01-01T00:00:00.000Z"
    );
    expect((await send("a=1")).body).toBe("a=1");
    expect((await send({ a: 1 }, "application/json")).body).toBe('{"a":1}');
    const loop: any = {};
    loop.self = loop;
    await expect(send(loop)).rejects.toThrow(/Circular/);
  });
});
