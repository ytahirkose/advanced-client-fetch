import { describe, expect, it } from "vitest";
import { createLazyLoader } from "../index";

describe("createLazyLoader", () => {
  it("loads again after a failed load", async () => {
    let calls = 0;
    const loader = createLazyLoader(() =>
      ++calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(5)
    );
    await expect(loader.getAsync()).rejects.toThrow("offline");
    expect(await loader.getAsync()).toBe(5);
    expect(await loader.getAsync()).toBe(5);
    expect(calls).toBe(2);
  });
});
