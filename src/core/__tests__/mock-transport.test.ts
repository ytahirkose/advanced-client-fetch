import { describe, expect, it } from "vitest";
import { createClient, createMockTransport } from "../index";

describe("createMockTransport", () => {
  it("createMockTransport: routes, times, JSON bodies, recorded calls, 404 fallback", async () => {
    const transport = createMockTransport([
      { method: "GET", url: "/users/1", reply: { body: { id: 1 } } },
      { url: /\/flaky$/, reply: { status: 503 }, times: 1 },
      { url: /\/flaky$/, reply: { body: "ok", headers: { "content-type": "text/plain" } } }
    ]);
    const client = createClient({ baseURL: "https://api.test", transport });
    expect((await client.get("/users/1")).data).toEqual({ id: 1 });
    await expect(client.get("/flaky")).rejects.toMatchObject({ status: 503 });
    expect((await client.get("/flaky")).data).toBe("ok");
    await expect(client.get("/nope")).rejects.toMatchObject({ status: 404 });
    expect(transport.calls.map((r) => new URL(r.url).pathname)).toEqual([
      "/users/1",
      "/flaky",
      "/flaky",
      "/nope"
    ]);
  });
});
