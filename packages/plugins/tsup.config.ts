import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    retry: 'src/retry.ts',
    timeout: 'src/timeout.ts',
    cache: 'src/cache.ts',
    'rate-limit': 'src/rate-limit.ts',
    'circuit-breaker': 'src/circuit-breaker.ts',
    dedupe: 'src/dedupe.ts',
    metrics: 'src/metrics.ts'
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
