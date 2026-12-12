#!/usr/bin/env bash
set -euo pipefail

# GitHub passes the matrix as data. Refuse an empty batch and retain the exact
# file and minimum case count checks for each separate Bun invocation.
entries=$(jq -ce '
  if type == "array" and length > 0 and all(.[];
    (.file | type == "string" and length > 0) and
    (.cases | type == "number" and . > 0 and floor == .))
  then .[]
  else error("expected a nonempty SLOW_BATCH of files with positive case counts")
  end
' <<< "${SLOW_BATCH:?SLOW_BATCH must contain the matrix files}")
scratch=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/madarch-slow.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
log="$scratch/slow-file.log"

expect_cases() {
  local path=$1 least=$2 pass fail files headers
  pass=$(awk '$2 == "pass" && $1 ~ /^[0-9]+$/ { n += $1 } END { print n + 0 }' "$log")
  fail=$(awk '$2 == "fail" && $1 ~ /^[0-9]+$/ { n += $1 } END { print n + 0 }' "$log")
  files=$(awk '/^Ran [0-9]+ tests? across [0-9]+ files?\./ { n=$5 } END { print n + 0 }' "$log")
  headers=$(grep -Fxc -- "$path:" "$log" || true)
  if [ "$files" -ne 1 ] || [ "$headers" -ne 1 ]; then
    echo "::error file=$path,line=1::$path expected exact header once and exactly one file; files=$files headers=$headers" >&2
    return 1
  fi
  if [ "$pass" -lt "$least" ] || [ "$fail" -ne 0 ]; then
    echo "::error file=$path,line=1::$path ran $pass passing cases and $fail failures; expected at least $least passes and zero failures" >&2
    return 1
  fi
}

status=0
while IFS= read -r entry; do
  path=$(jq -r '.file' <<< "$entry")
  cases=$(jq -r '.cases' <<< "$entry")
  echo "::group::$path (at least $cases passing cases)"
  # The Bun preload gives each invocation its own scratch home and PostgreSQL.
  if ! scripts/plugin-sandbox-cgroup.sh bun run test --slow --only "$path" 2>&1 | tee "$log"; then
    echo "::error file=$path,line=1::$path test command failed" >&2
    status=1
  fi
  expect_cases "$path" "$cases" || status=1
  echo "::endgroup::"
done <<< "$entries"
exit "$status"
