import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    node: 'src/node.ts',
    edge: 'src/edge.ts',
    browser: 'src/browser.ts',
    deno: 'src/deno.ts',
    bun: 'src/bun.ts'
  },
  format: ['esm', 'cjs'],
  dts: false,
  sourcemap: false,
  clean: true,
  splitting: true,
  minify: true,
  treeshake: true,
  target: 'es2020',
  platform: 'neutral',
  outExtension: ({ format }) => ({
    js: format === 'cjs' ? '.cjs' : '.js'
  }),
  external: [
    '@advanced-client-fetch/core',
    '@advanced-client-fetch/plugins',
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
    'zlib'
  ]
});
