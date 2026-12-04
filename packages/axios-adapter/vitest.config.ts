import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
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
