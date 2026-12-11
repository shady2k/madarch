#!/bin/sh
# Connects a checkout to the madarch work gates. Safe to rerun.
# Since M2 the tracker is the product's PostgreSQL store alone: the beads export
# is imported once and archived, and no hook reads it (see integration.md,
# "Tracker layout").
cd "$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "connect: run this inside a clone of the repository."; exit 2; }

missing=""
need() { missing="$missing
  - $1"; }

command -v node >/dev/null 2>&1 || need "node (Node.js 20 or newer): the hooks run the checks with it"
command -v madarch >/dev/null 2>&1 || need "madarch on PATH: the hooks read madarch work"

PRIVATE="$(git rev-parse --git-path info/private-patterns)"
USER_PRIVATE="${XDG_CONFIG_HOME:-$HOME/.config}/madarch/private-patterns"
for f in "$PRIVATE" "$USER_PRIVATE"; do
  { [ -e "$f" ] || [ -L "$f" ]; } && ! cat "$f" >/dev/null 2>&1 && need "a readable private pattern list: $f exists but cannot be read"
done
patterns=$(cat "$PRIVATE" "$USER_PRIVATE" 2>/dev/null | grep -v '^#' | grep -v '^[[:space:]]*$')
if [ -z "$patterns" ]; then
  need "a private pattern list, one extended regular expression per line (# starts a comment),
    at $USER_PRIVATE (per user, outside the repository; keep it in sync between
    your machines yourself) or at $PRIVATE (this clone only).
    The privacy guard refuses every commit without one: this repository is public."
else
  printf '' | grep -E -e "$patterns" >/dev/null 2>&1
  [ $? -eq 2 ] && need "valid private patterns: one in $USER_PRIVATE or $PRIVATE is not an extended regular expression"
fi

if ! git rev-parse --verify -q refs/heads/main >/dev/null; then
  if git rev-parse --verify -q refs/remotes/origin/main >/dev/null; then
    make_main=1
  else
    need "a local main branch (the document gate's target): fetch origin, then rerun"
  fi
fi

if [ -z "$(git config --get user.email)" ]; then
  need "git user.email: commits are signed with the owner's public email (git config user.email <address>)"
fi


# Every local file a hook reads. A hook that cannot find one refuses the commit
# and names this command; connect says what is missing before it writes anything.
for f in \
  .shady2k/adapter.mjs .shady2k/config.json .shady2k/push.mjs \
  .shady2k/argv.mjs .shady2k/regular-file.mjs \
  .shady2k/documents.mjs .shady2k/documents.json .shady2k/document-policy.json \
  .shady2k/checks/check.mjs .shady2k/checks/time-format.mjs \
  .shady2k/checks/check-commits.mjs .shady2k/checks/check-present.mjs \
  .shady2k/checks/check-docs.mjs .shady2k/checks/document-format.mjs \
  .shady2k/checks/check-product.mjs .shady2k/checks/argv.mjs .shady2k/checks/regular-file.mjs \
  .shady2k/adapter.test.mjs .shady2k/documents.test.mjs .shady2k/hooks.test.mjs \
  .shady2k/push.test.mjs \
  .githooks/privacy-guard.sh .githooks/pre-commit \
  .githooks/commit-msg .githooks/pre-push .shady2k/connect.sh; do
  [ -f "$f" ] || need "the files the hooks read: $f is missing from this checkout"
done

if [ -n "$missing" ]; then
  echo "connect: this clone is not connected; nothing was changed. Missing:$missing"
  exit 1
fi

fail() { echo "connect: $1; the clone is not connected. Fix it and rerun."; exit 1; }

# The tracker is the product's PostgreSQL store. A checkout that carries the
# product's catalogue (madarch/catalog.yaml) is the product and reads its own
# store; a code checkout names its product folder once, in this clone's own Git
# configuration, and the adapter passes it to every madarch work command. The
# name stays out of the repository: it is this machine's path.
product="${MADARCH_WORK_PRODUCT:-$(git config --get madarch.workProduct 2>/dev/null)}"
if [ ! -f madarch/catalog.yaml ]; then
  if [ -z "$product" ]; then
    fail "this checkout holds no madarch/catalog.yaml, so it is not the product whose store holds its work.
  Name that product folder once, then rerun: MADARCH_WORK_PRODUCT=<product folder> sh .shady2k/connect.sh"
  fi
  [ -d "$product" ] || fail "the product folder $product named in MADARCH_WORK_PRODUCT or madarch.workProduct does not exist"
  # The name is kept as this machine's absolute path (madarch-7dihq): every git worktree of
  # this clone reads it, and the CLI resolves a relative one from the worktree it runs in.
  product="$(cd "$product" && pwd -P)" || fail "the product folder $product cannot be entered"
fi
node .shady2k/adapter.mjs backlog >/dev/null || fail "cannot read the product tracker; check the product folder (and that its catalogue is published: madarch start --home <products home>)"
if [ -n "$product" ] && [ "$(git config --get madarch.workProduct 2>/dev/null)" != "$product" ]; then
  git config madarch.workProduct "$product" || fail "could not write madarch.workProduct into this clone's Git configuration"
fi

if [ -n "$make_main" ]; then
  git branch main origin/main >/dev/null || fail "could not create local main from origin/main"
  echo "connect: created local main from origin/main"
fi
# core.hooksPath goes last: a write that fails part way leaves the hooks off,
# so the clone is plainly unconnected, and a rerun completes it.
git config core.hooksPath .githooks || fail "could not write git config"

# Prove what the hooks read works here.
[ "$(git config --get core.hooksPath)" = .githooks ] || fail "core.hooksPath did not take effect"
.githooks/privacy-guard.sh || fail "the privacy guard does not pass on this clone"
echo "connect: this clone is connected (madarch work hooks${product:+, product $product}, private patterns, main)."
