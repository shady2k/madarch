# 0045. One madarch CLI built with Commander

Status: superseded by 0046
Date: 2026-12-11

## Context and problem

ADR 0042 exposed task-oriented graph reads and writes through MCP. The same
engine is used by people, code agents, the work tracker and the internal fill
agent. The owner decided to give all of them one command line to learn and
maintain (ALX-3533, ALX-3554).

## Decision

Remove MCP from madarch. Use the `madarch` CLI as the engine's command interface
and use Commander to declare and parse commands. People and code agents use
`madarch graph` for the following reads.

| MCP read | CLI command |
| --- | --- |
| `graph_overview` (schema) | `madarch graph schema [--kind <kind>]` |
| `search_entities` | `madarch graph search <query>` |
| `get_entity` / `get_entities` | `madarch graph show <uid>` |
| `read_text` | `madarch graph text <uid> [--field <selector>]` |

Graph reads continue to use the shared read model and the published source-text
index. Each command offers compact output and `--json` for the shared response.

## Consequences

C1 adds the CLI commands. C2 removes the MCP program and SDK and has the
internal fill agent call the same binary from a native OS sandbox
(`bwrap` on Linux, `sandbox-exec` on macOS). Fill commands accept JSON on
standard input and use the run token and API URL provided to that process.
