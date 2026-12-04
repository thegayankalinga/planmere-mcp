#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUTPUT_PATH="${1:-${REPO_DIR}/planmere.mcpb}"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/planmere-mcpb-XXXXXX")"
cleanup() {
  rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT

cd "${REPO_DIR}"

echo "==> Building dist into staging directory"
./node_modules/.bin/tsc -p tsconfig.build.json --outDir "${STAGE_DIR}/dist" --sourceMap false
chmod +x "${STAGE_DIR}/dist/index.js"

cp "${REPO_DIR}/manifest.json" "${STAGE_DIR}/manifest.json"
cp "${REPO_DIR}/package.json" "${STAGE_DIR}/package.json"
cp "${REPO_DIR}/package-lock.json" "${STAGE_DIR}/package-lock.json"

echo "==> Installing runtime dependencies only"
(
  cd "${STAGE_DIR}"
  npm ci --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund >/dev/null
)

rm -f "${STAGE_DIR}/package-lock.json" "${STAGE_DIR}/node_modules/.package-lock.json"

echo "==> Validating manifest.json"
./node_modules/.bin/mcpb validate "${STAGE_DIR}/manifest.json"

echo "==> Packing ${OUTPUT_PATH}"
./node_modules/.bin/mcpb pack "${STAGE_DIR}" "${OUTPUT_PATH}"
