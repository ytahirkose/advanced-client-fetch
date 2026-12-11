import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const rootPkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
);
const adapterPkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  define: {
    __ACF_VERSION__: JSON.stringify(rootPkg.version),
    __ADAPTER_VERSION__: JSON.stringify(adapterPkg.version)
  },
  resolve: {
    alias: {
      'advanced-client-fetch': path.resolve(__dirname, '../../src/index.ts'),
      '@advanced-client-fetch/core': path.resolve(__dirname, '../core/src/index.ts')
    }
  },
  test: {
    environment: 'node',
    globals: true
  }
});
