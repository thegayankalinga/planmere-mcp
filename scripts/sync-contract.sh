#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_DIR}"

CONTRACT_REPO="${REPO_DIR}/../project-tracker-contract"
DEST_CONTRACT="${REPO_DIR}/contract/openapi.yaml"
SCHEMA_OUTPUT="${REPO_DIR}/src/api/schema.d.ts"
TAG="${1:-}"

mkdir -p "$(dirname "${DEST_CONTRACT}")" "$(dirname "${SCHEMA_OUTPUT}")"

if [[ -n "${TAG}" ]]; then
  if [[ ! -d "${CONTRACT_REPO}/.git" ]]; then
    echo "ERROR: Contract repo not found at ${CONTRACT_REPO}" >&2
    exit 1
  fi
  if ! git -C "${CONTRACT_REPO}" rev-parse --verify --quiet "refs/tags/${TAG}" >/dev/null; then
    echo "ERROR: Tag '${TAG}' not found in ${CONTRACT_REPO}" >&2
    exit 1
  fi
  echo "==> Copying openapi.yaml from ${CONTRACT_REPO} at tag ${TAG}..."
  git -C "${CONTRACT_REPO}" show "${TAG}:openapi.yaml" > "${DEST_CONTRACT}"
elif [[ -f "${CONTRACT_REPO}/openapi.yaml" ]]; then
  echo "==> Copying openapi.yaml from ${CONTRACT_REPO}..."
  cp "${CONTRACT_REPO}/openapi.yaml" "${DEST_CONTRACT}"
elif [[ ! -f "${DEST_CONTRACT}" ]]; then
  echo "ERROR: Provide a contract tag (e.g. ./scripts/sync-contract.sh v0.39.0) or keep ${DEST_CONTRACT}" >&2
  exit 1
fi

echo "==> Generating TypeScript schema from ${DEST_CONTRACT}..."
npx openapi-typescript "${DEST_CONTRACT}" -o "${SCHEMA_OUTPUT}"

echo "==> Contract sync complete."
