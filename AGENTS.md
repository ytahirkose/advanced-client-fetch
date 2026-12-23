# AGENTS.md

Repository guide for coding agents working in `advanced-client-fetch`.

## Architecture

This is a pnpm workspace monorepo that publishes **two** npm packages:

1. `advanced-client-fetch` (root `package.json`) — bundles:
   - `packages/core` (`@advanced-client-fetch/core`, internal build input)
   - `packages/plugins` (`@advanced-client-fetch/plugins`, internal build input)
   - `packages/presets` (`@advanced-client-fetch/presets`, internal build input)
   - Entry points: `src/index.ts` (core only -> `dist/index.{js,cjs,d.ts,d.cts}`), `src/all.ts` (core + plugins + presets -> `dist/all.{js,cjs,d.ts,d.cts}`).
2. `advanced-client-fetch-axios-adapter` (`packages/axios-adapter`, independently versioned; do NOT bump unless explicitly requested).

## Commands

Run all commands via pnpm (or the cached pnpm binary if corepack is offline):

```bash
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run build
pnpm run analyze
pnpm run test:dist   # smoke test of dist/ (run after build)
npm pack --dry-run --json --cache /tmp/npm-cache
```

If `pnpm` is not on `PATH`, run it through Corepack: `corepack pnpm run <script>`.

## Key Invariants

- **Zero runtime dependencies** in `advanced-client-fetch` and `@advanced-client-fetch/*`.
- **No Node-only types in public declarations (`.d.ts`/`.d.cts`):** never expose `Buffer`, `BufferEncoding`, or `NodeJS.Timeout` — use `Uint8Array`, `string`, and `ReturnType<typeof setTimeout>`.
- **One copy of core:** the root `tsup.config.ts` builds `dist/all.*` with core imports rewritten to `./index.js` / `./index.cjs` (external). Never let `all` bundle core again; `pnpm test:dist` (`scripts/smoke-dist.mjs`) asserts the classes are shared.
- **Browser/Edge bundle safety:** Node built-ins (such as `node:dns/promises` in `packages/core/src/agent-tool.ts` and `node:dns` in `packages/core/src/dns-guard.ts`) MUST only be loaded via dynamic `await import(...)` inside async functions and listed in `external` in both `tsup.config.ts` and `packages/core/tsup.config.ts`.
- **DTS file list:** `packages/core/tsconfig.dts.json` enumerates `src/*.ts` explicitly; add every new core source file there.
- **Node 18:** engines claim `>=18`; CI only runs a runtime smoke on Node 18 (`scripts/smoke-runtime.mjs`), so do not use APIs missing there (global `crypto` is only reachable via `globalThis.crypto?.`).
- **Version parity:** `packages/core/src/__tests__/audit-fixes.test.ts` asserts `VERSION === root package.json version`. Keep root `package.json` and `packages/core/package.json` aligned (plus `demo/index.html` references).
- **SSRF & security invariants:**
  - `createSSRFProtection` validates initial URL and every `301/302/303/307/308` redirect hop (`redirect: 'manual'`), cancels rejected/replaced bodies, releases request body tees in `finally`, strips `DEFAULT_SENSITIVE_HEADERS` (+ `sensitiveHeaders`) cross-origin, never tees a registered streamed request body (307/308 needing it fails with `SecurityError('redirect')`), and fails closed when `resolveHost` errors, returns empty, or returns non-IP strings.
  - `parseSSEStream` / `parseNDJSONStream` enforce raw UTF-8 byte caps before decoding and always cancel readers & detach abort listeners in `finally`.
  - Avoid backtracking regexes on untrusted HTML/headers; `stripHtmlToText` must remain linear-time (including the raw-text closing-tag search).
  - Line parsers (`LineBuffer`) keep a zero-copy view only for a line inside one chunk and copy lines that span chunks; never keep views of several network chunks across reads.
  - `createSafeFetchTool` defaults `resolveHost` to `createNodeDnsResolver()` on Node-like runtimes; tests must stub `resolveHost` or mock `node:dns/promises`.
  - `deepMerge` must reject `__proto__`, `constructor`, and `prototype`.
- **Cookie & plugin safety:** `dedupe()` defaults to in-flight-only sharing on `GET`/`HEAD`/`OPTIONS` and its default key hashes `DEDUPE_KEY_HEADERS` (every `DEFAULT_SENSITIVE_HEADERS` entry + `Accept*`); with any key generator it appends a keyed digest of the credential headers (defaults + client's / plugin's `sensitiveHeaders`) and compares them exactly before joining or reusing an entry (`plugins/src/body-buffer.ts`); stored cache / dedupe entries keep body bytes and each hit gets a fresh `Response` (no `clone()`); `cache()` skips requests carrying any `DEFAULT_SENSITIVE_HEADERS` header (`Authorization`, `Cookie`, `X-API-Key`, ...) unless `cacheAuthenticated: true`, honours `Expires`, and never stores `206`/`Range`, `Set-Cookie`, streaming or > `maxEntryBytes` responses; successful unsafe methods invalidate the URL.
- **Compose forks:** middleware may call `next(forkedCtx)` (`Next` type). `dedupe()` and `cacheWithSWR()` revalidation run the rest of the chain on a forked context with its own signal; never mutate the caller's ctx from a shared/background request.
- **Response tees:** never `await` `cancel()` on one branch of a cloned response (it waits for the sibling branch); cancel without awaiting, and do not leave clone branches unread.
- **Signals & streams:** for streamed/raw responses the client keeps the caller's signal linked until the body ends (`attachStreamCleanup` / `attachResponseCleanup` in `utils.ts`; `timeout()` and `retry()` use the same helper); do not call the combined-signal `cleanup()` before the body is consumed.
- **fetchOptions:** `method`, `headers`, `body`, `signal`, `redirect` are always stripped (`CONTROLLED_FETCH_KEYS`), otherwise SSRF redirect validation could be bypassed.
- **Docs:** `llms-full.txt` is generated by `scripts/build-llms-full.mjs` during `pnpm build`; edit `llms.txt` / `docs/*.md` instead.
- **Release rule:** Do not commit, tag, push, or publish unless explicitly requested. Releases are published by `.github/workflows/release.yml` (npm trusted publishing with provenance) when a `v<version>` tag on `main` is pushed; `scripts/publish.sh` is the manual fallback.
- **CI workflows:** actions are pinned to full commit SHAs (with a version comment) and must run on the node24 action runtime; keep top-level `permissions: contents: read` and `persist-credentials: false`.
