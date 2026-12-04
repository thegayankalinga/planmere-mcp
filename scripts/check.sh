#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_DIR}"

echo "==> Lint"
npm run lint

echo "==> Typecheck"
npm run typecheck

echo "==> Build"
npm run build

echo "==> Test"
npm test

echo "==> All checks passed."
