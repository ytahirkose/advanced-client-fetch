#!/bin/bash

# Advanced Client Fetch publish script
#
# Publishes the two public packages of this monorepo:
#   1. advanced-client-fetch                (repository root; entry points "advanced-client-fetch" and
#                                            "advanced-client-fetch/all")
#   2. advanced-client-fetch-axios-adapter  (packages/axios-adapter)
#
# The regular release path is .github/workflows/release.yml (push a v<version> tag on main): it
# publishes with npm trusted publishing (OIDC) and provenance. This script is the manual fallback
# (interactive `npm login` with 2FA; no provenance).
#
# Usage: scripts/publish.sh [--dry-run]

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DRY_RUN=""
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN="--dry-run"
  echo "Running in dry-run mode"
fi

if [[ -z "$DRY_RUN" ]] && ! npm whoami > /dev/null 2>&1; then
  echo "Please login to npm first: npm login"
  exit 1
fi

pnpm verify

ROOT_VERSION="$(node -p "require('./package.json').version")"
ADAPTER_VERSION="$(node -p "require('./packages/axios-adapter/package.json').version")"

echo "Publishing advanced-client-fetch@${ROOT_VERSION}..."
npm publish --access public --ignore-scripts $DRY_RUN

echo "Publishing advanced-client-fetch-axios-adapter@${ADAPTER_VERSION}..."
(cd packages/axios-adapter && pnpm publish --access public --no-git-checks --ignore-scripts $DRY_RUN)

echo ""
echo "Published:"
echo "  - advanced-client-fetch@${ROOT_VERSION}"
echo "  - advanced-client-fetch-axios-adapter@${ADAPTER_VERSION}"
