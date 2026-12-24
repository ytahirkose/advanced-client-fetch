import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bodyAwareKeyGenerator,
  createClient,
  defaultKeyGenerator,
  generateRequestId,
  hashKey,
  registerRequestBody
} from "../index";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("key generation", () => {
  it("bodyAwareKeyGenerator includes the body; unknown bodies get unique keys", () => {
    const mk = (body: string) => {
      const req = new Request("https://api.example.com/x", { method: "POST", body });
      registerRequestBody(req, body);
      return req;
    };
    expect(bodyAwareKeyGenerator(mk("a"))).toBe(bodyAwareKeyGenerator(mk("a")));
    expect(bodyAwareKeyGenerator(mk("a"))).not.toBe(bodyAwareKeyGenerator(mk("b")));
    const unregistered = () =>
      new Request("https://api.example.com/x", { method: "POST", body: "a" });
    expect(bodyAwareKeyGenerator(unregistered())).not.toBe(bodyAwareKeyGenerator(unregistered()));
    expect(defaultKeyGenerator(mk("a"))).toBe(defaultKeyGenerator(mk("b")));
  });

  it("'md5'/'sha256' are the real algorithms since 1.9.1 (earlier: aliases of the FNV hash)", () => {
    expect(hashKey("abc", "md5")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(hashKey("abc", "sha256")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    expect(hashKey("abc")).toHaveLength(16);
  });
});

describe("runtime", () => {
  it("works without a global `crypto` (Node 18)", async () => {
    vi.stubGlobal("crypto", undefined);
    expect(generateRequestId()).toMatch(/^req_/);
    const client = createClient({
      transport: async () =>
        new Response('{"ok":true}', { headers: { "content-type": "application/json" } })
    });
    const res = await client.get("https://api.test/x");
    expect(res.data).toEqual({ ok: true });
  });
});

describe("hash algorithms", () => {
  it("hashKey('sha256' | 'md5') are the real algorithms (UTF-8)", async () => {
    const { hashKey } = await import("../hash");
    const { createHash } = await import("node:crypto");
    for (const input of [
      "",
      "abc",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(64),
      "ğüş€😀",
      "x".repeat(5000)
    ]) {
      expect(hashKey(input, "sha256")).toBe(
        createHash("sha256").update(input, "utf8").digest("hex")
      );
      expect(hashKey(input, "md5")).toBe(createHash("md5").update(input, "utf8").digest("hex"));
    }
  });
});
