import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LookupFunction } from "../index";
import { createClient, createSafeLookup, isIPAddress } from "../index";

const fakeDns =
  (table: Record<string, Array<{ address: string; family: number }>>): LookupFunction =>
  (hostname, _opts, cb) =>
    setTimeout(() => cb(null, table[hostname] ?? []), 0);

const call = (lookup: ReturnType<typeof createSafeLookup>, host: string, opts: any) =>
  new Promise<{ err: any; address: any; family: any }>((resolve) =>
    lookup(host, opts, (err, address, family) => resolve({ err, address, family }))
  );

const table = {
  "public.test": [{ address: "93.184.216.34", family: 4 }],
  "mixed.test": [
    { address: "93.184.216.34", family: 4 },
    { address: "::ffff:169.254.169.254", family: 6 }
  ],
  "loop.test": [{ address: "127.0.0.1", family: 4 }],
  "private.test": [{ address: "10.0.0.5", family: 4 }]
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createSafeLookup", () => {
  it("returns the single-address form or the all:true array form", async () => {
    const lookup = createSafeLookup({ lookup: fakeDns(table) });
    expect(await call(lookup, "public.test", {})).toEqual({
      err: null,
      address: "93.184.216.34",
      family: 4
    });
    const all = await call(lookup, "public.test", { all: true });
    expect(all.address).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("blocks when ANY resolved address is private, mapped, loopback or empty", async () => {
    const onBlocked = vi.fn();
    const lookup = createSafeLookup({ lookup: fakeDns(table), onBlocked });
    for (const host of ["mixed.test", "loop.test", "private.test", "nothing.test"]) {
      const { err } = await call(lookup, host, { all: true });
      expect(err?.code).toBe("ESSRF");
    }
    expect(onBlocked).toHaveBeenCalledWith({
      hostname: "mixed.test",
      address: "::ffff:169.254.169.254",
      family: 6
    });
  });

  it("honours allowPrivateIPs / allowLocalhost / isAllowed and the (host, cb) call form", async () => {
    const lookup = createSafeLookup({
      lookup: fakeDns(table),
      allowPrivateIPs: true,
      allowLocalhost: true,
      isAllowed: (address) => address !== "10.0.0.5"
    });
    expect((await call(lookup, "loop.test", {})).err).toBeNull();
    expect((await call(lookup, "private.test", {})).err?.code).toBe("ESSRF");
    await new Promise<void>((resolve) =>
      lookup("public.test", (err, address) => {
        expect(err).toBeNull();
        expect(address).toBe("93.184.216.34");
        resolve();
      })
    );
  });

  it("blocks a real socket connection to localhost at connect time (default node:dns)", async () => {
    const server = http.createServer((_req, res) => res.end("secret"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const { port } = server.address() as AddressInfo;
    const get = (lookup: any) =>
      new Promise<{ code?: string; body?: string }>((resolve) => {
        const req = http.get({ host: "localhost", port, path: "/", lookup, family: 4 }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ body }));
        });
        req.on("error", (e: any) => resolve({ code: e.code }));
      });
    try {
      expect(await get(createSafeLookup())).toEqual({ code: "ESSRF" });
      expect(await get(createSafeLookup({ allowLocalhost: true }))).toEqual({ body: "secret" });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("isIPAddress recognises literals only", () => {
    expect(isIPAddress("10.0.0.1")).toBe(true);
    expect(isIPAddress("[::1]")).toBe(true);
    expect(isIPAddress("::ffff:7f00:1")).toBe(true);
    expect(isIPAddress("example.com")).toBe(false);
  });
});

describe("typed connect-time errors", () => {
  it("maps an ESSRF cause from the transport to SecurityError", async () => {
    const { SecurityError } = await import("../index");
    const client = createClient({
      transport: async () => {
        const inner = Object.assign(new Error("SSRF protection: x resolves to 10.0.0.1"), {
          code: "ESSRF"
        });
        throw Object.assign(new TypeError("fetch failed"), { cause: inner });
      }
    });
    const error = await client.get("https://x.test/").catch((e) => e);
    expect(error).toBeInstanceOf(SecurityError);
    expect(error.type).toBe("ssrf");
    expect(error.message).toContain("10.0.0.1");
  });
});

describe("failing isAllowed", () => {
  it("createSafeLookup survives a throwing isAllowed and calls back once", async () => {
    const lookup = createSafeLookup({
      lookup: (_h: string, _o: any, cb: any) => cb(null, [{ address: "93.184.216.34", family: 4 }]),
      isAllowed: () => {
        throw new Error("policy bug");
      }
    });
    const result = await new Promise<any>((resolve) =>
      lookup("example.com", {}, (err: any) => resolve(err))
    );
    expect(result?.code).toBe("ESSRF");

    let calls = 0;
    const sync = createSafeLookup({
      lookup: (_h: string, _o: any, cb: any) => cb(null, [{ address: "93.184.216.34", family: 4 }])
    });
    expect(() =>
      sync("example.com", {}, () => {
        calls++;
        throw new Error("callback failure");
      })
    ).toThrow("callback failure");
    expect(calls).toBe(1);
  });
});
