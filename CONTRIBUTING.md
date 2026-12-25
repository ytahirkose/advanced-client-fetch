# Contributing

Bug reports and pull requests are welcome. For larger changes, please open an [issue](https://github.com/ytahirkose/advanced-client-fetch/issues) first. Report security problems [privately](./SECURITY.md).

A useful bug report has the package version, the runtime and its version, and a few lines of code that show the problem.

## Setup

You need Node.js 22.18 or later and pnpm 10.16 or later in the 10.x line.

```bash
git clone https://github.com/ytahirkose/advanced-client-fetch.git
cd advanced-client-fetch
pnpm install
```

| Command | |
|---------|---|
| `pnpm test` | all tests; `pnpm test src/plugins/__tests__/retry.test.ts` for one file |
| `pnpm format` | format and fix lint errors |
| `pnpm build` | build both packages and `llms-full.txt` |
| `pnpm verify` | everything CI checks |

## Where things are

- `src/core`: client, SSRF checks, streaming, cookies, fetch tool
- `src/plugins`, `src/presets`
- `packages/axios-adapter`: the axios adapter, a package of its own
- `docs`, `examples`, `demo`
- [AGENTS.md](./AGENTS.md): rules the code relies on. Worth reading before you change `src/core`.

## Pull requests

- A bug fix needs a test that fails without it.
- Neither package may get a runtime dependency.
- Public functions and options need JSDoc. Update `docs/` when behaviour changes, and add a line under `[Unreleased]` in `CHANGELOG.md`.
- Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, ...).
- `pnpm verify` has to pass.

Releases are described in [RELEASING.md](./RELEASING.md). Contributions are under the [MIT License](./LICENSE).
