# Contributing to Advanced Client Fetch

Thank you for your interest in contributing to Advanced Client Fetch! 🚀

## 🎯 How to Contribute

### 1. Fork and Clone
```bash
git clone https://github.com/your-username/advanced-client-fetch.git
cd advanced-client-fetch
```

### 2. Install Dependencies
```bash
pnpm install
```

### 3. Create a Branch
```bash
git checkout -b feature/amazing-feature
```

### 4. Make Changes
- Write your code
- Add tests for new features
- Update documentation if needed

### 5. Test Your Changes
```bash
# Run all tests
pnpm test

# Run tests for specific package
pnpm --filter @advanced-client-fetch/core test

# Run tests in watch mode
pnpm test:watch
```

### 6. Build and Lint
```bash
# Build all packages
pnpm build

# Lint code
pnpm lint

# Fix linting issues
pnpm lint:fix
```

### 7. Commit and Push
```bash
git add .
git commit -m "feat: add amazing feature"
git push origin feature/amazing-feature
```

### 8. Create Pull Request
Create a pull request on GitHub with a clear description of your changes.

## 📋 Development Guidelines

### Code Style
- Use TypeScript for all new code
- Follow existing code patterns
- Use meaningful variable and function names
- Add JSDoc comments for public APIs

### Testing
- Write tests for all new features
- Aim for high test coverage
- Test both success and error cases
- Use descriptive test names

### Documentation
- Update README.md for user-facing changes
- Add JSDoc comments for new APIs
- Update examples if needed

## 🏗️ Project Structure

```
advanced-client-fetch/
├── packages/
│   ├── core/           # Core HTTP client
│   ├── plugins/        # Plugin collection
│   ├── axios-adapter/  # Axios compatibility
│   └── presets/        # Platform presets
├── docs/               # Documentation
├── examples/           # Usage examples
├── scripts/            # Build helpers, dist + Node 18 runtime smoke tests
└── demo/               # Static interactive demo (GitHub Pages)
```

## 🐛 Bug Reports

When reporting bugs, please include:
- Clear description of the issue
- Steps to reproduce
- Expected vs actual behavior
- Environment details (Node version, OS, etc.)
- Code example if possible

## 💡 Feature Requests

When requesting features, please include:
- Clear description of the feature
- Use case and motivation
- Proposed API design
- Examples of how it would be used

## 🔧 Development Setup

### Prerequisites
- Node.js 22+ recommended for development (tests run on Node 20+; the published package supports Node.js 18+, checked by the CI runtime smoke job)
- pnpm 10 (`minimumReleaseAge` in `pnpm-workspace.yaml` needs pnpm >= 10.16)

### Commands
```bash
# Install dependencies
pnpm install

# Build all packages
pnpm build

# Run tests
pnpm test

# Run tests in watch mode
pnpm test:watch

# Lint code
pnpm lint

# Fix linting issues
pnpm lint:fix

# Clean build artifacts
pnpm clean

# Type check
pnpm typecheck
```

### Package-specific Commands
```bash
# Core package
pnpm --filter @advanced-client-fetch/core build
pnpm --filter @advanced-client-fetch/core test

# Plugins package
pnpm --filter @advanced-client-fetch/plugins build
pnpm --filter @advanced-client-fetch/plugins test

# Axios adapter
pnpm --filter advanced-client-fetch-axios-adapter build
pnpm --filter advanced-client-fetch-axios-adapter test

# Presets package
pnpm --filter @advanced-client-fetch/presets build
pnpm --filter @advanced-client-fetch/presets test
```

## 📝 Commit Convention

We use conventional commits:

- `feat:` - New features
- `fix:` - Bug fixes
- `docs:` - Documentation changes
- `style:` - Code style changes
- `refactor:` - Code refactoring
- `test:` - Test changes
- `chore:` - Build/tooling changes

Examples:
```bash
git commit -m "feat: add retry plugin with exponential backoff"
git commit -m "fix: resolve CORS issue in browser environment"
git commit -m "docs: update README with new examples"
```

## 🚀 Release Process

Releases use [npm trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, no npm token)
with provenance, from `.github/workflows/release.yml`:

1. Bump the version in `package.json` and `packages/core/package.json` (and
   `packages/axios-adapter/package.json` when the adapter changed), the demo pins in
   `demo/index.html` and `RELEASE_NOTES.md`; update `CHANGELOG.md`; run `pnpm build` (regenerates
   `llms-full.txt`).
2. Open a PR; merge into `main` once CI is green.
3. Tag the merge commit `v<root version>` and push the tag. The workflow checks that the tag is on
   `main` and matches `package.json`, runs lint/typecheck/tests/build/smoke tests, packs both packages
   (the adapter with `pnpm pack`, which rewrites `workspace:` ranges), and publishes from a separate
   job (environment `npm`, `id-token: write`, npm >= 11.5.1): `advanced-client-fetch` first, then
   `advanced-client-fetch-axios-adapter`. Versions already on npm are skipped.

One-time setup (maintainer): on npmjs.com add a trusted publisher for **both** packages (GitHub
Actions, `ytahirkose/advanced-client-fetch`, workflow `release.yml`, environment `npm`), then set
"Require two-factor authentication and disallow tokens"; create the `npm` environment in the GitHub
repository settings (deployment tags `v*`).

Fallback: `scripts/publish.sh [--dry-run]` publishes from a maintainer machine (interactive
`npm login` with 2FA; no provenance).

### Supported Node.js versions

`engines` is `>=18` and is not narrowed in a minor/patch release. CI runs the full test suite on
Node 20, 22, 24 and 26 and a runtime smoke test of the built package on Node 18. As of December 2026
Node 18 and 20 are end-of-life, 22 and 24 are maintenance LTS and 26 is the active LTS; fixes are
only guaranteed on supported Node lines (older lines also ship an unpatched `undici`).

## 🤝 Community

- [GitHub Issues](https://github.com/ytahirkose/advanced-client-fetch/issues) - Bug reports and feature requests

## 📄 License

By contributing to Advanced Client Fetch, you agree that your contributions will be licensed under the MIT License.

---

Thank you for contributing to Advanced Client Fetch! 🎉