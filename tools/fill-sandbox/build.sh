#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
mkdir -p .tmp/fill-worker
bun build --compile apps/madarch/src/fill-worker.ts --outfile .tmp/fill-worker/worker
cc -O2 -Wall -Wextra -Werror -shared -fPIC tools/fill-sandbox/guard.c -o .tmp/fill-worker/guard.so
