import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const versionOf = (path: string): string =>
  (JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as { version: string }).version;

export default defineConfig({
  define: {
    __ACF_VERSION__: JSON.stringify(versionOf("./package.json")),
    __ADAPTER_VERSION__: JSON.stringify(versionOf("./packages/axios-adapter/package.json"))
  },
  resolve: {
    // The adapter tests run against the sources, not against a build that may be stale.
    alias: [
      {
        find: /^advanced-client-fetch\/all$/,
        replacement: fileURLToPath(new URL("./src/all.ts", import.meta.url))
      },
      {
        find: /^advanced-client-fetch$/,
        replacement: fileURLToPath(new URL("./src/index.ts", import.meta.url))
      }
    ]
  },
  test: {
    include: ["src/**/*.test.ts", "packages/*/src/**/*.test.ts"],
    coverage: { include: ["src/**", "packages/*/src/**"], exclude: ["**/__tests__/**"] }
  }
});
