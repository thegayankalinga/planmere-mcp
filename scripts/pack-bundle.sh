#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

VARIANT="prod"
OUTPUT_PATH=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --variant)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --variant requires prod or dev" >&2
        exit 1
      fi
      VARIANT="$2"
      shift 2
      ;;
    --variant=*)
      VARIANT="${1#--variant=}"
      shift
      ;;
    -*)
      echo "ERROR: Unknown option: $1" >&2
      exit 1
      ;;
    *)
      if [[ -n "${OUTPUT_PATH}" ]]; then
        echo "ERROR: Unexpected argument: $1" >&2
        exit 1
      fi
      OUTPUT_PATH="$1"
      shift
      ;;
  esac
done

if [[ "${VARIANT}" != "prod" && "${VARIANT}" != "dev" ]]; then
  echo "ERROR: Variant must be prod or dev (got '${VARIANT}')" >&2
  exit 1
fi

if [[ -z "${OUTPUT_PATH}" ]]; then
  if [[ "${VARIANT}" == "dev" ]]; then
    OUTPUT_PATH="${REPO_DIR}/planmere-dev.mcpb"
  else
    OUTPUT_PATH="${REPO_DIR}/planmere.mcpb"
  fi
fi

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/planmere-mcpb-XXXXXX")"
cleanup() {
  rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT

cd "${REPO_DIR}"

echo "==> Building dist into staging directory (${VARIANT})"
./node_modules/.bin/tsc -p tsconfig.build.json --outDir "${STAGE_DIR}/dist" --sourceMap false
chmod +x "${STAGE_DIR}/dist/index.js"

cp "${REPO_DIR}/icon.png" "${STAGE_DIR}/icon.png"
mkdir -p "${STAGE_DIR}/assets"
if [[ "${VARIANT}" == "dev" ]]; then
  cp "${REPO_DIR}/assets/icon-128.png" "${STAGE_DIR}/assets/icon-128.png"
else
  cp -R "${REPO_DIR}/assets/." "${STAGE_DIR}/assets/"
fi

cp "${REPO_DIR}/package.json" "${STAGE_DIR}/package.json"
cp "${REPO_DIR}/package-lock.json" "${STAGE_DIR}/package-lock.json"

echo "==> Installing runtime dependencies only"
(
  cd "${STAGE_DIR}"
  npm ci --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund >/dev/null
)

rm -f "${STAGE_DIR}/package-lock.json" "${STAGE_DIR}/node_modules/.package-lock.json"

echo "==> Building ${VARIANT} manifest"
node "${REPO_DIR}/scripts/build-manifest.mjs" \
  --variant "${VARIANT}" \
  --dist "${STAGE_DIR}/dist" \
  --out "${STAGE_DIR}/manifest.json"

echo "==> Validating manifest.json"
./node_modules/.bin/mcpb validate "${STAGE_DIR}/manifest.json"

echo "==> Packing ${OUTPUT_PATH}"
./node_modules/.bin/mcpb pack "${STAGE_DIR}" "${OUTPUT_PATH}"
