import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    lite: 'src/lite.ts',
    edge: 'src/edge.ts',
    node: 'src/node.ts'
  },
  format: ['esm', 'cjs'],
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
  external: [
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
    'dns'
  ]
});
