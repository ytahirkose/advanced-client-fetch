import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    all: 'src/all.ts'
  },
  format: ['esm', 'cjs'],
  dts: {
    compilerOptions: {
      strict: false,
      skipLibCheck: true,
      composite: false,
      noUnusedLocals: false,
      noUnusedParameters: false
    }
  },
  sourcemap: false,
  clean: true,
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
    'dns',
    'node:dns',
    'node:dns/promises'
  ]
});
