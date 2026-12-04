import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts'
  },
  format: ['esm', 'cjs'],
  dts: {
    compilerOptions: {
      strict: false,
      skipLibCheck: true,
      composite: false
    }
  },
  sourcemap: false,
  clean: true,
  splitting: false,
  minify: true,
  treeshake: true,
  target: 'es2020',
  platform: 'neutral',
  outExtension({ format }) {
    return {
      js: format === 'cjs' ? '.cjs' : '.js'
    };
  },
  external: ['advanced-client-fetch']
});
