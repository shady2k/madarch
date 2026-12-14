#!/bin/sh
# Scan additions in the index and working tree, untracked files, and each
# commit since the base. Do not print matches or pattern text in public CI.
set -eu
mode=${1:---private}
base=${2:-origin/main}
case "$mode" in
  --private|--neutrality) ;;
  *) echo "Usage: sh .githooks/privacy-range.sh [--private|--neutrality] [base-ref]" >&2; exit 2 ;;
esac

cd "$(git rev-parse --show-toplevel)"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
patterns=$scratch/patterns

# Boundaries belong to the workspace, never to the public repository.
printf '%s\n' 'MULTICA[-]RUNTIME' > "$scratch/neutral"
cp "$scratch/neutral" "$patterns"
if [ "$mode" = --private ]; then
  if [ -n "${MADARCH_PRIVATE_PATTERNS:-}" ]; then
    printf '%s\n' "$MADARCH_PRIVATE_PATTERNS" > "$scratch/private"
    unset MADARCH_PRIVATE_PATTERNS
  else
    : > "$scratch/private"
    for file in "$(git rev-parse --git-path info/private-patterns)" "${XDG_CONFIG_HOME:-$HOME/.config}/madarch/private-patterns"; do
      if [ -e "$file" ] || [ -L "$file" ]; then cat "$file" >> "$scratch/private"; printf '\n' >> "$scratch/private"; fi
    done
  fi
  if ! grep -vE '^[[:space:]]*(#|$)' "$scratch/private" > "$scratch/rules"; then
    echo 'Privacy check refused: supply the owner’s private patterns.' >&2
    exit 1
  fi
  cat "$scratch/rules" >> "$patterns"
fi

scan() {
  result=0
  grep -aqiE -f "$patterns" "$1" 2>/dev/null || result=$?
  case "$result" in
    0) echo "Privacy check refused: a forbidden pattern was found in $2." >&2; exit 1 ;;
    1) ;;
    *) echo "Privacy check refused: unable to scan $2 or read the pattern list." >&2; exit 1 ;;
  esac
}

git merge-base HEAD "$base" > "$scratch/base"
base=$(cat "$scratch/base")

result=0
git grep --cached -a -qi -E -f "$scratch/neutral" -- . 2>/dev/null || result=$?
case "$result" in
  0) echo 'Privacy check refused: a forbidden pattern was found in tracked content.' >&2; exit 1 ;;
  1) ;;
  *) echo 'Privacy check refused: unable to scan tracked content.' >&2; exit 1 ;;
esac

scan_diff() {
  # -U0 removes context, so deleting a private line does not reintroduce it.
  # Headers on additions also check new and renamed paths.
  sed -n '/^+/p' "$scratch/diff" > "$scratch/additions"
  scan "$scratch/additions" "$1"
}

git diff --cached --text --no-color --no-ext-diff --no-textconv --no-renames -U0 HEAD > "$scratch/diff"
scan_diff 'the staged diff'
git diff --text --no-color --no-ext-diff --no-textconv --no-renames -U0 > "$scratch/diff"
scan_diff 'the working tree diff'

git ls-files --others --exclude-standard -z > "$scratch/untracked"
# Keep names and contents in scratch so unusual path characters stay literal.
xargs -0 sh -c 'for file do
  printf "%s\n" "$file"
  if [ -L "$file" ]; then readlink -- "$file"; elif [ -f "$file" ]; then cat -- "$file" || exit; fi
  printf "\n"
done' untracked < "$scratch/untracked" > "$scratch/untracked-content"
scan "$scratch/untracked-content" 'untracked files'

git rev-list "$base..HEAD" > "$scratch/commits"
while IFS= read -r commit; do
  git show --no-patch --format=%B "$commit" > "$scratch/message"
  scan "$scratch/message" "commit message $commit"
  git show --format= --diff-merges=first-parent --text --no-color --no-ext-diff --no-textconv --no-renames -U0 "$commit" > "$scratch/diff"
  scan_diff "commit $commit"
done < "$scratch/commits"
