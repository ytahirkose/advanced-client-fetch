import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

// The core is published as part of the root `advanced-client-fetch` package
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    lite: 'src/lite.ts',
    edge: 'src/edge.ts',
    node: 'src/node.ts'
  },
  format: ['esm', 'cjs'],
  removeNodeProtocol: false,
  dts: false,
  tsconfig: './tsconfig.json',
  sourcemap: false,
  clean: true,
  splitting: true,
  chunkSizeWarningLimit: 1000,
  outDir: 'dist',
  outExtension: ({ format }) => ({
    js: format === 'cjs' ? '.cjs' : '.js'
  }),
  minify: true,
  treeshake: true,
  target: 'es2020',
  platform: 'neutral',
  define: {
    __ACF_VERSION__: JSON.stringify(pkg.version)
  },
  external: [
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
  ]
});
