#!/usr/bin/env node
/**
 * Smoke test for the built `dist/` output (run after `pnpm build`):
 * - ESM and CJS entry points load and expose the documented API
 * - `advanced-client-fetch/all` shares core with `advanced-client-fetch` (same classes)
 * - browser/Edge safety: no static Node built-in imports in the bundles
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

const esmIndex = await import(new URL('dist/index.js', root));
const esmAll = await import(new URL('dist/all.js', root));
const cjsIndex = require('../dist/index.cjs');
const cjsAll = require('../dist/all.cjs');

const coreApi = [
  'createClient',
  'createSafeClient',
  'createSSRFProtection',
  'createSafeLookup',
  'createSafeFetchTool',
  'createNodeDnsResolver',
  'toAnthropicTool',
  'toOpenAITool',
  'parseSSEStream',
  'parseNDJSONStream',
  'isPrivateIP',
  'isIPAddress',
  'SecurityError',
  'ValidationError',
  'VERSION'
];
const allApi = [...coreApi, 'retry', 'cache', 'cacheWithSWR', 'dedupe', 'circuitBreaker', 'createNodeClient'];

for (const [name, mod, api] of [
  ['esm index', esmIndex, coreApi],
  ['esm all', esmAll, allApi],
  ['cjs index', cjsIndex, coreApi],
  ['cjs all', cjsAll, allApi]
]) {
  for (const key of api) assert.ok(key in mod, `${name}: missing export ${key}`);
  assert.equal(mod.VERSION, pkg.version, `${name}: VERSION mismatch`);
}

assert.equal(esmAll.SecurityError, esmIndex.SecurityError, 'ESM /all must share core classes');
assert.equal(cjsAll.SecurityError, cjsIndex.SecurityError, 'CJS /all must share core classes');
assert.equal(esmAll.createClient, esmIndex.createClient, 'ESM /all must share createClient');

for (const file of ['dist/index.js', 'dist/all.js']) {
  const src = readFileSync(new URL(file, root), 'utf8');
  assert.ok(!/(?:^|[;\s])import\s*[^(]*?from\s*["']node:/.test(src), `${file}: static node: import`);
}

// Browser bundlers (webpack 5, esbuild --platform=browser) reject bare Node built-in specifiers such as
// import('http'); only lazily loaded `node:` specifiers are allowed in the bundles.
const BARE_BUILTIN = /\b(?:import\(|require\()\s*["'](?:fs|path|url|util|crypto|stream|events|buffer|os|http|https|zlib|net|tls|dns)(?:\/[a-z]+)?["']/;
for (const file of ['dist/index.js', 'dist/all.js', 'dist/index.cjs', 'dist/all.cjs']) {
  const src = readFileSync(new URL(file, root), 'utf8');
  assert.ok(!BARE_BUILTIN.test(src), `${file}: bare Node built-in specifier (use node:)`);
}

// Real browser bundle through esbuild (shipped with tsup) when available
try {
  let esbuild;
  try {
    esbuild = require('esbuild');
  } catch {
    esbuild = createRequire(require.resolve('tsup'))('esbuild');
  }
  for (const entry of ['dist/index.js', 'dist/all.js']) {
    await esbuild.build({
      entryPoints: [new URL(entry, root).pathname],
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'esm',
      logLevel: 'silent',
      external: ['node:*']
    });
  }
} catch (error) {
  if (error && error.code === 'MODULE_NOT_FOUND') {
    console.warn('esbuild not resolvable, skipped browser bundle check');
  } else {
    throw error;
  }
}

// End-to-end through the built bundle with a mock transport
const client = esmAll.createClient({
  plugins: [esmAll.retry({ retries: 1, minDelay: 1, maxDelay: 1 })],
  transport: async () =>
    new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })
});
const res = await client.get('https://example.com/');
assert.deepEqual(res.data, { ok: true });

const safe = esmIndex.createSafeClient({ transport: async () => new Response('no') });
await assert.rejects(safe.get('http://169.254.169.254/latest/meta-data/'), (e) => e instanceof esmAll.SecurityError);

console.log(`dist smoke test passed (v${pkg.version}, ${Object.keys(esmAll).length} exports in /all)`);
