#!/bin/sh
# The release smoke of one madarch binary (madarch-m38l.4 left one wiki app):
# version, list, then `init` in a scratch home and the wiki read the way a reader
# reaches it - the command signs in through a one-time link, the root answers (a
# redirect to the product is followed), the product's /api/status answers with a
# manifest that is not-filled, and the product's page is the wiki app's HTML. The
# home's server is stopped at the end.
# Usage: scripts/smoke-binary.sh <binary>
set -eu
BINARY=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
REPO=$(cd "$(dirname "$0")/.." && pwd)
PLATFORM=$(uname -s)
if [ "$PLATFORM" != Darwin ] && [ "${MADARCH_PLUGIN_SANDBOX:-}" = off ]; then
  echo 'The binary smoke requires normal plugin confinement' >&2
  exit 1
fi
# The macOS release runner cannot launch these smoke plugins under sandbox-exec.
# Keep this exception scoped to plugin execution in the scratch smoke product.
run_plugin_smoke() {
  if [ "$PLATFORM" = Darwin ]; then
    MADARCH_PLUGIN_SANDBOX=off "$BINARY" "$@"
  else
    "$BINARY" "$@"
  fi
}
TMP=$(mktemp -d)
TMP=$(cd "$TMP" && pwd -P)
cleanup() {
  "$BINARY" stop --home "$TMP/home" >/dev/null 2>&1 || true
  if [ -n "${MADARCH_SMOKE_PREVIOUS_BINARY:-}" ]; then
    "$MADARCH_SMOKE_PREVIOUS_BINARY" stop --home "$TMP/previous/home" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
"$BINARY" version
"$BINARY" list --home "$TMP/home"
PORT=$((10000 + $(od -An -N2 -tu2 /dev/urandom) % 20000))
# `init` returns at once; the products home's background server serves the draft.
cd "$TMP"
"$BINARY" init --template everything --home "$TMP/home" --port "$PORT" --json --no-open > "$TMP/init.txt"
cat "$TMP/init.txt"
URL=$(tail -n 1 "$TMP/init.txt" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
case "$URL" in "http://127.0.0.1:$PORT/products/"*) ;; *) echo "madarch init printed no product address on port $PORT: $URL" >&2; exit 1 ;; esac
ROOT="http://127.0.0.1:$PORT/"
# The plugin check is a local operation: it needs a personal CLI credential, and the profile stays in this run's
# scratch folder.
CONFIG="$TMP/config"
XDG_CONFIG_HOME="$CONFIG" "$BINARY" login --home "$TMP/home" --no-open > "$TMP/cli-link.txt"
XDG_CONFIG_HOME="$CONFIG" "$BINARY" auth login --api-url "$ROOT" < "$TMP/cli-link.txt" >/dev/null
# The wiki's HTTP surface answers only a signed-in reader: exchange the one-time
# link the installed command prints for the session cookie a browser carries.
(umask 077; "$BINARY" login --home "$TMP/home" --no-open > "$TMP/login.txt")
python3 - "$PORT" "$TMP/login.txt" > "$TMP/session.headers" <<'PY'
from contextlib import closing
from http.client import HTTPConnection
from http.cookies import SimpleCookie
import json
from pathlib import Path
import sys
from urllib.parse import parse_qs, urlsplit

port = int(sys.argv[1])
origin = f"http://127.0.0.1:{port}"
lines = Path(sys.argv[2]).read_text(encoding="utf-8").splitlines()
link = next((line.strip() for line in lines if line.strip().startswith(origin + "/login#")), "")
codes = parse_qs(urlsplit(link).fragment).get("code", [])
if len(codes) != 1:
    raise SystemExit("The CLI did not print a sign-in code for the expected listener.")
with closing(HTTPConnection("127.0.0.1", port, timeout=15)) as connection:
    connection.request("POST", "/api/login", json.dumps({"code": codes[0]}),
                       {"Origin": origin, "Content-Type": "application/json"})
    response = connection.getresponse()
    if response.status != 204:
        raise SystemExit(f"The sign-in exchange answered HTTP {response.status}.")
    cookies = SimpleCookie()
    for header in response.headers.get_all("Set-Cookie", []):
        cookies.load(header)
names = ("madarch-session", "madarch-csrf")
if any(name not in cookies or not cookies[name].value for name in names):
    raise SystemExit("The sign-in exchange did not return the session cookies.")
print("Cookie: " + "; ".join(f"{name}={cookies[name].coded_value}" for name in names))
PY
rm "$TMP/login.txt"
owner_request() { curl -fsS --header "@$TMP/session.headers" "$@"; }
n=0
until owner_request -L "${URL}api/status" > "$TMP/status.json" 2>/dev/null && grep -q '"manifest":"not-filled"' "$TMP/status.json"; do
  n=$((n + 1))
  [ "$n" -lt 300 ] || { echo "the product's api/status never answered a manifest that is not-filled at $URL" >&2; cat "$TMP/status.json" 2>/dev/null || true; exit 1; }
  sleep 0.1
done
# The built binary runs under its own embedded interpreter; a plugin the release ships pins that same bun, so the
# conformance check of one shipped plugin proves the binary does not refuse its own plugins with interpreter-pin.
PLUGIN_CHECK="$TMP/plugin-check.json"
if ! XDG_CONFIG_HOME="$CONFIG" run_plugin_smoke plugin check "$REPO/plugins/glossary" --api-url "$ROOT" --json > "$PLUGIN_CHECK"; then
  echo "the built binary refused the shipped plugin plugins/glossary:" >&2
  cat "$PLUGIN_CHECK" >&2 || true
  exit 1
fi
if ! grep -q '"ok":true' "$PLUGIN_CHECK"; then
  echo "the built binary's check of the shipped plugin plugins/glossary did not pass:" >&2
  cat "$PLUGIN_CHECK" >&2 || true
  exit 1
fi
owner_request -L "$ROOT" > "$TMP/root.html"
owner_request -L "$URL" | grep -q '<div id="root"' || { echo "the product page at $URL is not the wiki app's HTML" >&2; exit 1; }
echo "smoke passed: root, $URL""api/status (manifest not-filled), the wiki page and the plugin check answered"

# Upgrade using the installed tree and lock captured from a previous build.
# An actual predecessor binary can supply the old init output in a release rehearsal.
PRODUCT=$(python3 -c 'import json, sys; print(json.loads(sys.stdin.readlines()[-1])["folder"])' < "$TMP/init.txt")
"$BINARY" stop --home "$TMP/home"
mkdir -p "$TMP/expected"
cp -R "$PRODUCT/plugins" "$TMP/expected/plugins"
cp "$PRODUCT/madarch/plugins.lock" "$TMP/expected/plugins.lock"
rm -rf "$PRODUCT/plugins"
if [ -n "${MADARCH_SMOKE_PREVIOUS_BINARY:-}" ]; then
  "$MADARCH_SMOKE_PREVIOUS_BINARY" init --template everything --home "$TMP/previous/home" --port 0 --json --no-open > "$TMP/previous.txt"
  "$MADARCH_SMOKE_PREVIOUS_BINARY" stop --home "$TMP/previous/home"
  PREVIOUS=$(python3 -c 'import json, sys; print(json.loads(sys.stdin.readlines()[-1])["folder"])' < "$TMP/previous.txt")
  cp -R "$PREVIOUS/plugins" "$PRODUCT/plugins"
  cp "$PREVIOUS/madarch/plugins.lock" "$PRODUCT/madarch/plugins.lock"
else
  PREVIOUS="$REPO/test/fixtures/plugin-release-0ce6de757"
  # The release checkout includes history; use the exact historical tree from Git.
  git -C "$REPO" archive 0ce6de757604070966ade0a69276718d3e1ea68c plugins > "$TMP/previous-plugins.tar"
  tar -xf "$TMP/previous-plugins.tar" -C "$PRODUCT"
  cp "$PREVIOUS/plugins.lock" "$PRODUCT/madarch/plugins.lock"
fi
cp "$PRODUCT/madarch/plugins.lock" "$TMP/old.lock"
# This extra declaration belongs to a product, not to init or to this command.
printf '%s\n' '  - { id: local-plugin, version: 1.0.0, closure: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, path: plugins/local-plugin }' > "$TMP/foreign.lock"
cat "$TMP/foreign.lock" >> "$PRODUCT/madarch/plugins.lock"
cat "$TMP/foreign.lock" >> "$TMP/expected/plugins.lock"
git -C "$PRODUCT" add -f -A -- plugins madarch/plugins.lock
git -C "$PRODUCT" commit -qm 'Install the previous plugin bundle and a product-local lock entry'

mkdir -p "$TMP/source/example"
git -C "$TMP/source" init -q
printf '%s\n' '# Sample document' > "$TMP/source/example/README.md"
git -C "$TMP/source" add .
git -C "$TMP/source" commit -qm 'Add a source directory'
git -C "$TMP/source" remote add origin https://example.invalid/sample.git
"$BINARY" repo add sample https://example.invalid/sample.git --source "$TMP/source" --mode link --product "$PRODUCT"

run_plugin_smoke start --home "$TMP/home" --port "$PORT" > "$TMP/start.txt"
fill() { XDG_CONFIG_HOME="$CONFIG" "$BINARY" fill "$@" --api-url "$URL" --json; }
run_directory_fill() {
  fill start --kind code.directory --plugins-only --retries 2 > "$TMP/fill-start.json"
  run=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["runId"])' < "$TMP/fill-start.json")
  # Admission gives out the run ID before the worker publishes its first status.
  n=0
  until fill show "$run" > "$1" 2> "$TMP/fill-show.err" &&
      python3 -c 'import json, sys; sys.exit(not json.load(sys.stdin)["run"]["final"])' < "$1"; do
    n=$((n + 1))
    if [ "$n" -ge 120 ]; then
      echo "Fill $run did not reach a terminal state" >&2
      cat "$TMP/fill-show.err" >&2
      tail -c 4000 "$1" >&2
      exit 1
    fi
    sleep 1
  done
}
run_directory_fill "$TMP/before.json"
python3 - "$TMP/before.json" <<'PY'
import json
import sys

with open(sys.argv[1]) as file:
    run = json.load(file)["run"]
assert run["final"] and run["phase"] == "failed", run["phase"]
outcomes = [outcome for outcome in run["outcomes"] if
            outcome.get("refusal", {}).get("code") in {"needs-approval", "closure-lock", "interpreter-pin"}]
assert outcomes, [(item.get("refusal"), item.get("reason")) for item in run["outcomes"]]
for outcome in outcomes:
    assert "madarch catalogue update" in outcome["reason"], outcome["reason"]
    attempts = [unit["attempts"] for unit in run["units"] if unit["unitId"] == outcome["unitId"]]
    assert attempts == [1], attempts
assert not any(event["type"] == "unit-retried" for event in run["events"])
PY
"$BINARY" stop --home "$TMP/home"
LINKED_HOME="$TMP/linked products home"
ln -s "$TMP/home" "$LINKED_HOME"
"$BINARY" start --home "$LINKED_HOME" --port "$PORT" > "$TMP/start.txt"
if "$BINARY" catalogue update --product "$PRODUCT" > "$TMP/running-update.log" 2>&1; then
  echo 'Plugin update ran while the product was still serving' >&2
  exit 1
fi
grep -F 'stop the product and its Fill' "$TMP/running-update.log"
"$BINARY" stop --home "$LINKED_HOME"

# A local prompt edit prevents only its own bundle entry from being updated.
git clone -q "$PRODUCT" "$TMP/customized"
printf '\nA product-local prompt.\n' >> "$TMP/customized/plugins/agent-fill/prompt.md"
cp "$TMP/customized/plugins/agent-fill/prompt.md" "$TMP/custom-prompt"
"$BINARY" catalogue update --product "$TMP/customized" > "$TMP/custom-update.log"
grep -F 'skipped bundled plugin agent-fill' "$TMP/custom-update.log"
cmp "$TMP/custom-prompt" "$TMP/customized/plugins/agent-fill/prompt.md"
grep 'id: agent-fill' "$TMP/old.lock" > "$TMP/old-agent.lock"
grep 'id: agent-fill' "$TMP/customized/madarch/plugins.lock" | cmp "$TMP/old-agent.lock" -

before=$(git -C "$PRODUCT" rev-parse HEAD)
"$BINARY" catalogue update --product "$PRODUCT"
test "$(git -C "$PRODUCT" rev-list --count "$before..HEAD")" = 1
diff -r "$TMP/expected/plugins" "$PRODUCT/plugins"
cmp "$TMP/expected/plugins.lock" "$PRODUCT/madarch/plugins.lock"
bun "$REPO/scripts/check-upgraded-plugins.ts" "$PRODUCT" "$TMP/dependency-store"
head=$(git -C "$PRODUCT" rev-parse HEAD)
git -C "$PRODUCT" diff --binary > "$TMP/update.diff"
"$BINARY" catalogue update --product "$PRODUCT"
test "$(git -C "$PRODUCT" rev-parse HEAD)" = "$head"
git -C "$PRODUCT" diff --binary | cmp "$TMP/update.diff" -
run_plugin_smoke start --home "$TMP/home" --port "$PORT" > "$TMP/start.txt"
run_directory_fill "$TMP/after.json"
python3 - "$TMP/after.json" <<'PY'
import json
import sys

with open(sys.argv[1]) as file:
    run = json.load(file)["run"]
assert run["phase"] == "succeeded", run["phase"]
assert any(outcome["plugin"] == "disk" and outcome["kind"] == "code.directory" and outcome["produced"] > 0
           for outcome in run["outcomes"]), "the disk plugin did not publish the source directory"
PY
echo 'upgrade smoke passed: previous bundle refused, current sources and locks committed, deterministic Fill published'
