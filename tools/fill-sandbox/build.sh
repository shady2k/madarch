#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
if [ "$(uname -s)" != Linux ]; then
  exit 0
fi
mkdir -p .tmp/fill-worker
bun build --compile apps/madarch/src/fill-worker.ts --outfile .tmp/fill-worker/worker
cc -O2 -Wall -Wextra -Werror -shared -fPIC tools/fill-sandbox/guard.c -o .tmp/fill-worker/guard.so
if [ "${1:-}" = app ]; then
  bun build --compile apps/madarch/src/main.ts --outfile .tmp/fill-worker/madarch
fi
