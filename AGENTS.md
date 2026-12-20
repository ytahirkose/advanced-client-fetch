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
npm pack --dry-run --json --cache /tmp/npm-cache
```

When using the cached pnpm binary directly:

```bash
npm_config_manage_package_manager_versions=false node /Users/yasartahirkose/.cache/node/corepack/v1/pnpm/10.34.9/bin/pnpm.cjs run <script>
```

## Key Invariants

- **Zero runtime dependencies** in `advanced-client-fetch` and `@advanced-client-fetch/*`.
- **No Node-only types in public declarations (`.d.ts`/`.d.cts`):** never expose `Buffer`, `BufferEncoding`, or `NodeJS.Timeout` — use `Uint8Array`, `string`, and `ReturnType<typeof setTimeout>`.
- **Browser/Edge bundle safety:** Node built-ins (such as `node:dns/promises` in `packages/core/src/agent-tool.ts`) MUST only be loaded via dynamic `await import(...)` inside async functions and listed in `external` in both `tsup.config.ts` and `packages/core/tsup.config.ts`.
- **DTS file list:** `packages/core/tsconfig.dts.json` enumerates `src/*.ts` explicitly; add every new core source file there.
- **Version parity:** `packages/core/src/__tests__/audit-fixes.test.ts` asserts `VERSION === root package.json version`. Keep root `package.json` and `packages/core/package.json` aligned (plus `demo/index.html` references).
- **SSRF & security invariants:**
  - `createSSRFProtection` validates initial URL and every `301/302/303/307/308` redirect hop (`redirect: 'manual'`), cancels rejected/replaced bodies, releases request body tees in `finally`, strips `authorization`/`cookie`/`proxy-authorization` cross-origin, and fails closed when `resolveHost` errors, returns empty, or returns non-IP strings.
  - `parseSSEStream` / `parseNDJSONStream` enforce raw UTF-8 byte caps before decoding and always cancel readers & detach abort listeners in `finally`.
  - Avoid backtracking regexes on untrusted HTML/headers; `stripHtmlToText` must remain linear-time.
  - `deepMerge` must reject `__proto__`, `constructor`, and `prototype`.
- **Cookie & plugin safety:** `dedupe()` defaults to in-flight-only sharing on `GET`/`HEAD`/`OPTIONS`; `cache()` skips `Authorization`/`Cookie` requests unless `cacheAuthenticated: true`.
- **Release rule:** Do not commit, tag, push, or publish unless explicitly requested.
