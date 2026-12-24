import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../../core/index";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as any).document;
  delete (globalThis as any).location;
});

describe("bypass patterns", () => {
  it("proxy bypass enforces dot boundary for *.example.com patterns", async () => {
    const { proxy } = await import("../proxy");
    const seen: unknown[] = [];
    const client = createClient({
      plugins: [
        proxy({ proxy: { host: "proxy.local", port: 8080 }, bypass: ["*.example.com"] }),
        async (ctx, next) => {
          seen.push(ctx.state.proxy);
          await next();
        }
      ],
      transport: async () => new Response("ok")
    });
    await client.get("https://sub.example.com/a");
    await client.get("https://evil-example.com/b");
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toEqual({ host: "proxy.local", port: 8080 });
  });
});
