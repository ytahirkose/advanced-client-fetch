import { readFileSync } from "node:fs";
import type { UserConfig } from "tsdown";
import { defineConfig } from "tsdown";

const versionOf = (path: string): string =>
  (JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as { version: string }).version;

const shared: UserConfig = {
  format: ["esm", "cjs"],
  platform: "neutral",
  target: "es2020",
  fixedExtension: false,
  tsconfig: "tsconfig.build.json",
  dts: true,
  sourcemap: false,
  minify: true,
  clean: true
};

export default defineConfig([
  {
    ...shared,
    name: "advanced-client-fetch",
    // One build for both entry points: `/all` shares the core chunk with the main entry, so error
    // classes and module state are the same objects whichever entry they come from.
    entry: { index: "src/index.ts", all: "src/all.ts" },
    define: { __ACF_VERSION__: JSON.stringify(versionOf("./package.json")) },
    // Loaded lazily and only on Node-like runtimes; the bundles stay usable in browsers.
    deps: { neverBundle: [/^node:/] }
  },
  {
    ...shared,
    name: "axios-adapter",
    entry: { index: "packages/axios-adapter/src/index.ts" },
    outDir: "packages/axios-adapter/dist",
    define: {
      __ADAPTER_VERSION__: JSON.stringify(versionOf("./packages/axios-adapter/package.json"))
    },
    deps: { neverBundle: ["advanced-client-fetch"] }
  }
]);
