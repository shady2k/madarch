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
TMP=$(mktemp -d)
trap '"$BINARY" stop --home "$TMP/home" >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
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
# The smoke machine has no delegated cgroup, so the one-off check uses the documented operator override: protocol and
# closure checks still apply, and nothing is published.
PLUGIN_CHECK="$TMP/plugin-check.json"
if ! XDG_CONFIG_HOME="$CONFIG" MADARCH_PLUGIN_SANDBOX=off "$BINARY" plugin check "$REPO/plugins/glossary" --api-url "$ROOT" --json > "$PLUGIN_CHECK"; then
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
