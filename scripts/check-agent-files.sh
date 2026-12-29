#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_DIR}"

LIST_FILE="security/agent-files.txt"
WARNING="This file gives orders to AI tools. Gayan looks at the change, then Claude renews the list."

if [[ ! -f "${LIST_FILE}" ]]; then
  echo "FAIL: ${LIST_FILE} is missing. ${WARNING}" >&2
  exit 1
fi

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

is_agent_file() {
  local path="$1"
  case "${path}" in
    AGENTS.md|*/AGENTS.md|CLAUDE.md|*/CLAUDE.md|GEMINI.md|*/GEMINI.md)
      return 0
      ;;
    .claude/*|*/.claude/*|.cursor/*|*/.cursor/*|.gemini/*|*/.gemini/*|.agents/*|*/.agents/*)
      return 0
      ;;
    .github/copilot-instructions.md|.mcp.json|*/.mcp.json)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

FAILED=0

# Check every matching file present in git (tracked or untracked, excluding ignored)
while IFS= read -r -d '' path; do
  if ! is_agent_file "${path}"; then
    continue
  fi
  if [[ ! -f "${path}" ]]; then
    continue
  fi

  expected="$(awk -v target="${path}" 'NF >= 2 { p = substr($0, index($0, $2)); if (p == target) { print $1; exit } }' "${LIST_FILE}")"
  if [[ -z "${expected}" ]]; then
    echo "FAIL: ${path} is not in ${LIST_FILE}. ${WARNING}" >&2
    FAILED=1
    continue
  fi

  actual="$(hash_file "${path}")"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "FAIL: ${path} SHA-256 mismatch (expected ${expected}, got ${actual}). ${WARNING}" >&2
    FAILED=1
  fi
done < <(git ls-files --cached --others --exclude-standard -z)

# Check every listed file still exists
while IFS= read -r line; do
  [[ -z "${line}" || "${line}" == \#* ]] && continue
  listed_path="$(printf '%s\n' "${line}" | awk '{ print substr($0, index($0, $2)) }')"
  if [[ ! -f "${listed_path}" ]]; then
    echo "FAIL: ${listed_path} listed in ${LIST_FILE} is missing. ${WARNING}" >&2
    FAILED=1
  fi
done < "${LIST_FILE}"

if [[ "${FAILED}" -ne 0 ]]; then
  exit 1
fi
