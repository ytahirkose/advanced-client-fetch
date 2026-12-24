import { describe, expect, it } from "vitest";
import { createClient, once, parallel } from "../index";

describe("compose helpers", () => {
  it("once() keeps two anonymous middleware apart", async () => {
    const seen: string[] = [];
    const a = once(async (_c, n) => {
      seen.push("a");
      await n();
    });
    const b = once(async (_c, n) => {
      seen.push("b");
      await n();
    });
    const client = createClient({ plugins: [a, b], transport: async () => new Response("x") });
    await client.get("https://e.com");
    expect(seen).toEqual(["a", "b"]);
  });

  it("parallel() runs side-effect middleware and sends the request once", async () => {
    let fetches = 0;
    const seen: string[] = [];
    const client = createClient({
      plugins: [
        parallel(
          async (_c, n) => {
            seen.push("x");
            await n();
          },
          async () => {
            seen.push("y");
          }
        )
      ],
      transport: async () => {
        fetches++;
        return new Response("ok");
      }
    });
    const res = await client.text("https://e.com");
    expect(res.data).toBe("ok");
    expect(fetches).toBe(1);
    expect(seen.sort()).toEqual(["x", "y"]);
  });
});
