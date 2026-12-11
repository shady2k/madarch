# Fill commands

A fill agent uses `madarch graph` for scoped reads and `madarch fill` to submit
facts. The host starts a loopback listener for each live attempt. It gives the
agent the address in `MADARCH_API_URL` and a fresh credential in
`MADARCH_RUN_TOKEN`. The credential works for multiple requests to that attempt.
Every later attempt receives a fresh credential. The listener revokes authority
on abort or close.

Run `madarch graph describe --json` and `madarch fill describe --json` in the
agent session to read the input schemas. Other commands accept one JSON value on
standard input and write JSON to standard output. A refused request exits with a
nonzero status. The graph commands `schema`, `search`, `show`, and `text`
use the same names inside and outside a run. In a run their JSON requests
are named `graph_overview`, `search_entities`, `get_entities`, and `read_text`.
For example, an agent finishes a unit it covered completely with:

```sh
madarch fill finish --json <<'JSON'
{"status":"complete"}
JSON
```

The host checks the input, publication scope, evidence and remaining turn
budget. Token and soft-pause notices travel with command results.

## Process confinement

Linux requires a system or madarch-installed `bwrap` and support for unprivileged
user namespaces. macOS requires `sandbox-exec`. The agent can write in its
empty scratch directory and in a separate private home for the adapter. It gets
Bash, madarch, the selected adapter and their runtime files. A separately
installed Bun runtime serves adapters with a Bun shebang. On Linux the sandbox
shares networking for the loopback listener, DNS and the model provider.

Madarch supplies the selected adapter's allowlisted provider settings, TLS and
proxy settings. The private home exposes the adapter's designated files
read-only. Prime-agent can reach the configured Unix socket. Omp can read its
configured extension file or directory and opens a private snapshot of its
local SQLite state. Changes to the snapshot last for the agent process.

`MADARCH_FILL_SANDBOX=off` explicitly permits the fill agent to use the host
filesystem and network with its configured environment and home. Madarch warns
once per process and records this choice as run progress. Leave it unset for OS
confinement.
