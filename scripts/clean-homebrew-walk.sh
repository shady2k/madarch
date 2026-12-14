#!/bin/sh
# Installs the formula against the locally built artifact; no tap or release is touched.
set -eu
BINARY=${1:?usage: clean-homebrew-walk.sh <platform artifact>}
BINARY=$(cd "$(dirname "$BINARY")" && pwd)/$(basename "$BINARY")
TMP=$(mktemp -d)
TAP_NAME="madarch-walk/local-$$"
TAP_CREATED=0
trap 'if [ -n "${PID:-}" ]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi; if [ -n "${MADARCH:-}" ] && [ -n "${HOME:-}" ]; then "$MADARCH" stop --home "$HOME/products" >/dev/null 2>&1 || true; fi; if [ "$TAP_CREATED" -eq 1 ]; then brew uninstall --formula madarch >/dev/null 2>&1 || true; brew untap "$TAP_NAME" >/dev/null 2>&1 || true; fi; if [ -n "${ORIGINAL_PATH:-}" ]; then PATH=$ORIGINAL_PATH; export PATH; fi; rm -rf "$TMP"' EXIT
ORIGINAL_PATH=$PATH
case "$(uname -s)" in
  Linux) SUM=$(sha256sum "$BINARY" | awk '{print $1}') ;;
  Darwin) SUM=$(shasum -a 256 "$BINARY" | awk '{print $1}') ;;
  *) echo "unsupported Homebrew walk OS: $(uname -s)" >&2; exit 2 ;;
esac
case "$(uname -s)" in
  Linux)
    printf '%s  madarch-linux-x64\n' "$SUM" > "$TMP/SHA256SUMS.txt"
    printf '%s  madarch-linux-arm64\n' "$(printf '0%.0s' $(seq 1 64))" >> "$TMP/SHA256SUMS.txt"
    printf '%s  madarch-darwin-x64\n' "$(printf '0%.0s' $(seq 1 64))" >> "$TMP/SHA256SUMS.txt"
    printf '%s  madarch-darwin-arm64\n' "$(printf '0%.0s' $(seq 1 64))" >> "$TMP/SHA256SUMS.txt"
    ;;
  Darwin)
    printf '%s  madarch-linux-x64\n' "$(printf '0%.0s' $(seq 1 64))" > "$TMP/SHA256SUMS.txt"
    printf '%s  madarch-linux-arm64\n' "$(printf '0%.0s' $(seq 1 64))" >> "$TMP/SHA256SUMS.txt"
    printf '%s  madarch-darwin-x64\n' "$(printf '0%.0s' $(seq 1 64))" >> "$TMP/SHA256SUMS.txt"
    printf '%s  madarch-darwin-arm64\n' "$SUM" >> "$TMP/SHA256SUMS.txt"
    ;;
esac
bun scripts/build-formula.ts --version 0.0.1 --sums-file "$TMP/SHA256SUMS.txt" --out "$TMP/formula"
FORMULA="$TMP/formula/Formula/madarch.rb"
python3 - "$FORMULA" "$BINARY" <<'PY'
from pathlib import Path
import sys
formula = Path(sys.argv[1])
binary = Path(sys.argv[2]).resolve()
text = formula.read_text()
lines = text.splitlines()
for index, line in enumerate(lines):
    if line.startswith('  url '):
        lines[index] = f'    url "file://{binary}"'
        break
else:
    raise SystemExit('generated formula has no platform url line')
formula.write_text('\n'.join(lines) + '\n')
PY

brew tap-new --no-git "$TAP_NAME"
TAP_CREATED=1
TAP=$(brew --repo "$TAP_NAME")
cp "$FORMULA" "$TAP/Formula/madarch.rb"
brew install "$TAP_NAME/madarch"
PREFIX=$(brew --prefix madarch)
MADARCH="$PREFIX/bin/madarch"
[ -x "$MADARCH" ] || { echo "Homebrew did not link an executable at $MADARCH" >&2; exit 1; }
"$MADARCH" version
madarch() { "$MADARCH" "$@"; }
export GIT_AUTHOR_NAME='Madarch Homebrew Walk' GIT_AUTHOR_EMAIL='walk@example.invalid' GIT_COMMITTER_NAME='Madarch Homebrew Walk' GIT_COMMITTER_EMAIL='walk@example.invalid'
export HOME="$TMP/home"; mkdir -p "$HOME"
# init returns at once: the products home's background server serves the draft,
# so the walk reads the address the command printed instead of waiting on a
# foreground that no longer exists.
PORT=$(($(od -An -N2 -tu2 /dev/urandom) % 20000 + 20000))
sign_in() {
  (
    umask 077
    madarch login --home "$HOME/products" --no-open > "$TMP/login.txt"
    # This runner has no checkout dependencies. Exchange the CLI link directly with its loopback listener.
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
  )
}
owner_request() { curl -fsS --header "@$TMP/session.headers" "$@"; }
cd "$TMP"
madarch init --json --template everything --home "$HOME/products" --port "$PORT" --no-open > "$TMP/init.txt" 2>&1
cat "$TMP/init.txt"
URL=$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read().splitlines()[-1])["url"])' < "$TMP/init.txt")
PRODUCT=$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read().splitlines()[-1])["folder"])' < "$TMP/init.txt")
case "$URL" in *":$PORT/"*) ;; *) echo "Homebrew madarch init served at $URL, not on the port $PORT it was given" >&2; exit 1 ;; esac
sign_in
# The draft's manifest stands in its repository and no fill has read it: the wiki reads `not-filled`, and nothing is
# written before a person presses Fill. The walk presses nothing.
SERVED=0
for n in $(seq 1 200); do
  STATUS=$(owner_request "${URL}api/status" 2>/dev/null || true)
  case "$STATUS" in *'"manifest":"not-filled"'*) SERVED=1; break ;; esac
  sleep .1
done
[ "$SERVED" -eq 1 ] || { cat "$TMP/init.txt"; echo "Homebrew madarch init did not serve the product in its not-filled state at $URL: ${STATUS:-no answer}" >&2; tail -40 "$HOME/products/.madarch-daemon.log" >&2 2>/dev/null || true; exit 1; }
# A Windows shell would join the path with backslashes, escaped in the JSON: the file's two names are what the walk
# reads, whichever separator the folder uses.
case "$STATUS" in *'"manifestFile":"'*'madarch'*'catalog.yaml"'*) ;; *) echo "Homebrew madarch init: the status names no madarch/catalog.yaml: $STATUS" >&2; tail -40 "$HOME/products/.madarch-daemon.log" >&2 2>/dev/null || true; exit 1 ;; esac
owner_request "http://127.0.0.1:$PORT/" >/dev/null || { echo "Homebrew madarch init: the root of the server did not answer" >&2; exit 1; }
owner_request "$URL" | grep -q '<div id="root"' || { echo "Homebrew madarch init: $URL is not the wiki app's page" >&2; exit 1; }
# The one server stays up until it is stopped: the walk stops it, then starts it again on the same port and reads the
# product at the address the home serves it at (ALX-3153: there is no separate single-product server any more).
madarch stop --home "$HOME/products"
(umask 077; madarch start --home "$HOME/products" --port "$PORT" --no-open > "$TMP/start.txt")
grep '^started: ' "$TMP/start.txt" || { echo "Homebrew madarch start did not start the home's server on the port $PORT" >&2; exit 1; }
rm "$TMP/start.txt"
sign_in
ADDRESS="$URL"
SERVED=0
for n in $(seq 1 200); do if owner_request "${ADDRESS}api/status" 2>/dev/null | grep -q '"manifest":"not-filled"'; then SERVED=1; break; fi; sleep .1; done
[ "$SERVED" -eq 1 ] || { echo "Homebrew madarch start did not reopen the product in its not-filled state at $ADDRESS" >&2; tail -40 "$HOME/products/.madarch-daemon.log" >&2 2>/dev/null || true; exit 1; }
printf 'Homebrew walk passed: brew install local release formula, madarch init (served by the background server on the port it chose), madarch stop, then madarch start; graph-backed product API answered.\n'
