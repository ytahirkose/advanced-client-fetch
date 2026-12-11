import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const rootPkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
);

export default defineConfig({
  define: {
    __ACF_VERSION__: JSON.stringify(rootPkg.version)
  },
  test: {
    environment: 'node',
    globals: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        'dist/',
        '**/*.test.ts',
        '**/*.spec.ts',
        '**/__tests__/**',
        '**/__mocks__/**',
        '**/coverage/**',
        '**/.nyc_output/**',
        '**/test/**',
        '**/tests/**',
        '**/spec/**',
        '**/specs/**',
        '**/*.d.ts',
        '**/types.ts',
        '**/index.ts'
      ]
    }
  }
});