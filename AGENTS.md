# AGENTS.md

Repository guide for coding agents working in `advanced-client-fetch` (v1.11.0).

## Architecture

This is a pnpm workspace monorepo that publishes **two** npm packages:

1. `advanced-client-fetch` (root `package.json`):
   - `src/core` (client, `security/`, `streaming/`, `cookies/`, `agent/`), `src/plugins`, `src/presets`; imports only go in that direction.
   - Entry points: `src/index.ts` (core only -> `dist/index.{js,cjs,d.ts,d.cts}`), `src/all.ts` (core + plugins + presets -> `dist/all.{js,cjs,d.ts,d.cts}`).
2. `advanced-client-fetch-axios-adapter` (`packages/axios-adapter`, independently versioned; do NOT bump unless explicitly requested); its tests run against `src/` of the root package.

## Commands

Run all commands via pnpm (or the cached pnpm binary if corepack is offline):

```bash
pnpm verify          # everything below, as CI and prepublishOnly run it
pnpm typecheck       # also isolatedDeclarations (tsconfig.build.json)
pnpm lint            # Biome; `pnpm format` fixes
pnpm test
pnpm build           # tsdown, both packages; regenerates llms-full.txt
pnpm smoke           # dist/ of both packages (run after build)
pnpm check-versions  # version pins in docs and demo
pnpm check-package   # publint and attw on the packed tarballs
```

If `pnpm` is not on `PATH`, run it through Corepack: `corepack pnpm run <script>`.

## Key Invariants

- **Zero runtime dependencies** in both packages (the adapter has `advanced-client-fetch` as peer dependency).
- **No Node-only types in public declarations (`.d.ts`/`.d.cts`):** never expose `Buffer`, `BufferEncoding`, or `NodeJS.Timeout` — use `Uint8Array`, `string`, and `ReturnType<typeof setTimeout>`.
- **One copy of core:** `tsdown.config.ts` builds both entry points in one build, so `dist/index.*` and `dist/all.*` share a chunk. Never build them separately; `pnpm smoke` (`scripts/smoke-dist.mjs`) asserts the classes are shared.
- **Browser/Edge bundle safety:** Node built-ins (`node:dns/promises`, `node:dns`) MUST only be loaded via dynamic `await import("node:...")` inside async functions.
- **Minified output:** a closure that only mentions a variable (`() => void request`) does not keep it alive after minification; keep objects alive through a data structure (`createRequestPins` in `src/core/signal.ts`).
- **Node 18 / 20:** engines claim `>=18`; CI only runs the smoke scripts there, so do not use APIs missing in Node 18 (global `crypto` is only reachable via `globalThis.crypto?.`).
- **Versions:** the two `package.json` files are the source; `VERSION` is injected at build time and `pnpm check-versions` lists every document or demo pin that differs.
- **Timers:** pass user-supplied delays through `src/core/timers.ts` (`setTimeout` fires at once above 2^31 - 1 ms).
- **Tests:** one file per topic in `__tests__`; a bug fix comes with a test that fails without it. `axios-parity.test.ts` compares the adapter with the real axios.
- **SSRF & security invariants:**
  - `createSSRFProtection` validates initial URL and every `301/302/303/307/308` redirect hop (`redirect: 'manual'`, set before any other middleware runs, also for `maxRedirects: 0`), cancels rejected/replaced bodies, releases request body tees in `finally`, strips `DEFAULT_SENSITIVE_HEADERS` (+ `sensitiveHeaders`) cross-origin, never tees a registered streamed request body (307/308 needing it fails with `SecurityError('redirect')`), and fails closed when `resolveHost` errors, returns empty, or returns non-IP strings.
  - `parseSSEStream` / `parseNDJSONStream` enforce raw UTF-8 byte caps before decoding and always cancel readers & detach abort listeners in `finally`.
  - Avoid backtracking regexes on untrusted HTML/headers; `stripHtmlToText` must remain linear-time (including the raw-text closing-tag search).
  - Line parsers (`LineBuffer`) keep a zero-copy view only for a line inside one chunk and copy lines that span chunks; never keep views of several network chunks across reads.
  - `createSafeFetchTool` defaults `resolveHost` to `createNodeDnsResolver()` on Node-like runtimes; tests must stub `resolveHost` or mock `node:dns/promises`.
  - `deepMerge` must reject `__proto__`, `constructor`, and `prototype`.
- **Cookie & plugin safety:** `dedupe()` defaults to in-flight-only sharing on `GET`/`HEAD`/`OPTIONS` and its default key hashes `DEDUPE_KEY_HEADERS` (every `DEFAULT_SENSITIVE_HEADERS` entry + `Accept*`); with any key generator it appends a keyed digest of the credential headers (defaults + client's / plugin's `sensitiveHeaders`) and compares them exactly before joining or reusing an entry (`src/plugins/shared/`); stored cache / dedupe entries keep body bytes and each hit gets a fresh `Response` (no `clone()`); `cache()` skips requests carrying any `DEFAULT_SENSITIVE_HEADERS` header (`Authorization`, `Cookie`, `X-API-Key`, ...) unless `cacheAuthenticated: true`, honours `Expires` and `Age`, treats a failing storage as a miss, and never stores `206`/`Range`, `Set-Cookie`, streaming or > `maxEntryBytes` responses; successful unsafe methods invalidate the URL.
- **Compose forks:** middleware may call `next(forkedCtx)` (`Next` type). `dedupe()` and `cacheWithSWR()` revalidation run the rest of the chain on a forked context with its own signal; never mutate the caller's ctx from a shared/background request.
- **Aborts:** wait for work that cannot be cancelled (DNS, a custom fetcher) through `untilAborted()` (`src/core/signal.ts`), so timeouts still apply.
- **SDK types:** `toAnthropicTool` / `toOpenAITool` / `toAISDKTool` return types must stay assignable to the types of the official SDKs.
- **Response tees:** never `await` `cancel()` on one branch of a cloned response (it waits for the sibling branch); cancel without awaiting, and do not leave clone branches unread.
- **Signals & streams:** for streamed/raw responses the client keeps the caller's signal linked until the body ends (`attachStreamCleanup` / `attachResponseCleanup` in `src/core/response.ts`; `timeout()` and `retry()` use the same helper); do not call the combined-signal `cleanup()` before the body is consumed.
- **fetchOptions:** `method`, `headers`, `body`, `signal`, `redirect` are always stripped (`CONTROLLED_FETCH_KEYS`), otherwise SSRF redirect validation could be bypassed.
- **Docs:** `llms-full.txt` is generated by `scripts/build-llms-full.mjs` during `pnpm build`; edit `llms.txt` / `docs/*.md` instead.
- **Release rule:** Do not commit, tag, push, or publish unless explicitly requested. Releases are published by `.github/workflows/release.yml` (npm trusted publishing with provenance) when a `v<version>` tag on `main` is pushed; `scripts/publish.sh` is the manual fallback.
- **CI workflows:** actions are pinned to full commit SHAs (with a version comment) and must run on the node24 action runtime; keep top-level `permissions: contents: read` and `persist-credentials: false`.
