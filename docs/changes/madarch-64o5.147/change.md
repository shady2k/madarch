# Development questions over the graph MCP server

Change: madarch-64o5.147
Base: dbe425fc09fdc71d1960779802aacc343575300d
Tasks: madarch-64o5.147
Kind: behavior

## Intent

A developer can ask the product's `madarch mcp` session which areas a change affects,
which modules and components own a file, which declared dependencies lead into or
out of a part, and which entities share a name or synonym. Each answer carries the
selected facts and the timestamps and source identities behind them.

## Out of scope

This change covers reading the published graph. Publishing ownership facts and operating
the product's acceptance stand remain part of the milestone's separate fill and acceptance work.

## Rationale

Published semantic bindings describe the edge kinds and their physical orientation.
The reader consumes those bindings and filters assertions in the same snapshot as the
catalogue revision, so it can follow renamed kinds and edges and refuse stale requests.

## Preserved contracts

- graph-queries/dependencies: The existing graph query path keeps its request and result shape.

## Coverage

- graph-queries/development-mcp: test
- graph-queries/dependencies: test

## Where it is seen

Kind: command
Place: `madarch mcp` over stdio

1. Open the product MCP session and read the catalogue revision in `tools/list`.
2. Give `owner` a file UUID and inspect the closest owners, edge paths and assertion sources.
3. Ask `impact` or `dependencies` at a small depth and inspect the reasons when a bound cuts the walk.
4. Use `search` to distinguish homonyms by their kind labels or to find an entity by its declared synonym.

## Blocking questions

None.
