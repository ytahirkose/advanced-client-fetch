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

# Run the tests of one topic
pnpm test src/plugins/__tests__/retry.test.ts

# Run tests in watch mode
pnpm test:watch
```

### 6. Build and Lint
```bash
# Build all packages
pnpm build

# Lint code
pnpm lint

# Fix linting issues and format
pnpm format

# Everything CI checks
pnpm verify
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
├── src/
│   ├── core/           # HTTP client, SSRF guards, streaming, cookies, agent tool
│   ├── plugins/        # Plugin collection
│   └── presets/        # Platform presets
├── packages/
│   └── axios-adapter/  # Axios compatibility (its own npm package)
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
- Node.js 22.18+ or 24+ (the toolchain needs it; the published packages support Node.js 18+, checked by the CI smoke job)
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

# Fix linting issues and format
pnpm format

# Everything CI checks
pnpm verify

# Type check
pnpm typecheck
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

## 🚀 Releases and supported Node.js versions

See [RELEASING.md](./RELEASING.md).

## 🤝 Community

- [GitHub Issues](https://github.com/ytahirkose/advanced-client-fetch/issues) - Bug reports and feature requests

## 📄 License

By contributing to Advanced Client Fetch, you agree that your contributions will be licensed under the MIT License.

---

Thank you for contributing to Advanced Client Fetch! 🎉
