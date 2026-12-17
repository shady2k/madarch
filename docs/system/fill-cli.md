# Fill CLI

A fill agent uses `madarch graph` for reads and `madarch fill` for the
attempt's submissions. The host supplies `MADARCH_API_URL`,
`MADARCH_RUN_TOKEN`, `MADARCH_RUN_ID` and `MADARCH_UNIT_ID`. The loopback listener authenticates every request
against the live attempt. A retry receives a fresh token. Abort or close
revokes the attempt token.

Run `madarch describe --json` to list the registered operations available
under the current authority. Run `madarch describe graph.search --json`
for one operation's input, output and error contracts. Each graph command
also has `--help` with an example.

```sh
madarch graph schema --kind code.file --json
madarch graph search 'payment schedule' --json
madarch graph show "$entity_uid" --include fields,evidence --json
madarch graph text "$entity_uid" --line-start 1 --line-end 30 --json
```

Graph commands accept `--stdin` for a single structured JSON request.
`graph text` defaults to the pinned source if the entity declares one,
or the first populated text field in code-point order. A refusal exits
nonzero and `--json` keeps its machine-readable code and field path.

A phrase is optional beside a filter: `madarch graph search --mode paths
--path-suffix .md --json` lists pinned file paths and `madarch graph search
--kinds <kind> --json` lists the entities of those kinds, so an agent can
look at the graph without guessing a word. A refusal names the field, the
bound it broke and, for an unknown key, the keys the operation accepts
(`--help` and `madarch describe <operationId> --json` state the same
bounds). Cite a write row with the `evidenceBase` object `graph text`
returns (`target`, `path`, `commit`, `digest`) plus the lines read — never
a bare uid under `evidence.target`.

The same graph commands can run against a product daemon. Start the
daemon with `madarch start` and use the product folder as the working
directory, or pass `--product <name>` or `--product <folder>`. To reach a remote product, pass
a server URL with `--product <name>` (`--api-url http://host:port --product madarch`),
or pass the product URL itself (`--api-url http://host:port/products/madarch`).
A product URL and `--product` must name the same product; a bare server URL
selects the only available product or asks for `--product <name>`. A successful
`madarch auth login` remembers its server as the active one, so later commands
may omit `--api-url` and `MADARCH_API_URL`; an explicit URL, the variable, or a
local daemon named by `--home` takes precedence. When no URL is supplied,
`--home` requires a daemon running for that products home. A saved address
that names the local daemon still uses the current product directory.

## Manage fills

Use the same product address options with the fill commands.

```sh
madarch fill plan --kind doc.term --json
madarch fill start --kind doc.term --wait --json
madarch fill list --json
madarch fill show "$run_id" --json
madarch fill pause "$run_id"
madarch fill resume "$run_id" --add-tokens 1000 --revision "$revision"
madarch fill stop "$run_id" --confirm
madarch fill finish-partial "$run_id"
```

Start returns the single queued run ID. With `--wait`, the CLI reads that
run's status until it ends or pauses. Resume adds to the pause budget for
the selected run revision.

## Submit from a fill attempt

Discover the unit's permitted kinds and paths with `madarch show` and `madarch ls`.
Read the pinned source with `madarch cat --json`, then send one JSON batch with
`madarch submit --stdin`. Run `madarch submit --help` for a batch example
with a new vertex, a correction and a final marker. Run
`madarch describe attempt.submit --json` for the full input, output and error
schemas under the attempt's authority.

The server returns a request ID and a status for every row. Use the returned
`factId` to correct a rejected row in a new batch. An accepted fact includes its
graph UID after commit. Include an end marker in a batch to report coverage.
This example explicitly completes a unit with no facts.

```sh
printf '%s\n' '{"end":{"state":"complete"}}' | madarch submit --stdin
```

The host checks publication scope, evidence and remaining turn budget. Token
and soft-pause notices travel with command results.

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
