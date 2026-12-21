import { readFileSync } from 'node:fs';
import { defineConfig, type Options } from 'tsup';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

const NODE_BUILTINS: (string | RegExp)[] = [
  /^node:/,
  'fs',
  'path',
  'url',
  'util',
  'crypto',
  'stream',
  'events',
  'buffer',
  'os',
  'http',
  'https',
  'zlib',
  'net',
  'tls',
  'dns',
  'node:dns',
  'node:dns/promises'
];

const shared: Options = {
  format: ['esm', 'cjs'],
  sourcemap: false,
  clean: false,
  splitting: false,
  minify: true,
  treeshake: true,
  target: 'es2020',
  platform: 'neutral',
  define: {
    __ACF_VERSION__: JSON.stringify(pkg.version)
  },
  outExtension({ format }) {
    return {
      js: format === 'cjs' ? '.cjs' : '.js'
    };
  },
  external: NODE_BUILTINS,
  // Keep `node:` specifiers (Deno / Workers nodejs_compat resolve built-ins only with the prefix)
  removeNodeProtocol: false
};

/**
 * `advanced-client-fetch/all` must NOT carry its own copy of core: otherwise error classes
 * (`instanceof RateLimitError`), the request-body registry and other module state differ between
 * `advanced-client-fetch` and `advanced-client-fetch/all`. Core imports in the `all` build are
 * rewritten to the published `./index.js` / `./index.cjs` entry and kept external.
 */
const shareCoreWithIndexEntry = {
  name: 'share-core-with-index-entry',
  setup(build: any) {
    // tsup may hand esbuild `format: 'esm'` and convert to CJS later; the output extension is reliable.
    const isCjs =
      build.initialOptions.format === 'cjs' || build.initialOptions.outExtension?.['.js'] === '.cjs';
    const target = isCjs ? './index.cjs' : './index.js';
    build.onResolve(
      { filter: /^@advanced-client-fetch\/core$|[\\/]packages[\\/]core[\\/]src[\\/]index(\.ts)?$/ },
      () => ({ path: target, external: true })
    );
    build.onResolve({ filter: /^\.\.\/packages\/core\/src\/index$/ }, () => ({
      path: target,
      external: true
    }));
  }
};

export default defineConfig([
  {
    ...shared,
    entry: { index: 'src/index.ts' },
    dts: {
      entry: { index: 'src/index.ts', all: 'src/all.ts' },
      compilerOptions: {
        strict: false,
        skipLibCheck: true,
        composite: false,
        noUnusedLocals: false,
        noUnusedParameters: false
      }
    }
  },
  {
    ...shared,
    entry: { all: 'src/all.ts' },
    dts: false,
    esbuildPlugins: [shareCoreWithIndexEntry]
  }
]);
