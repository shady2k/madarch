# Compact graph discovery in agent fills

Change: madarch-mxdca
Base: 84f7ca34b81e207b88d3672a812713b07401b6ee
Tasks: madarch-mxdca
Kind: behavior

## Intent

Let a fill agent find the product's evidence through the tools attached to its session, within bounded pages. Record which source it actually read so a reader can follow the work.

## Out of scope

- Model selection, catalogue definitions and fill dependency policy.
- Rewriting historical exchange records or indexing additional pinned text.

## Changes to requirements

- graph-queries/mcp-read-pagination (new). Compact discovery, relevant search order and complete bounded text pagination.
- graph-queries/mcp-fill-evidence (new). Agent workspace guidance, visible Codex tools and human-readable source records.

Complete proposed capability: `capabilities/graph-queries.md`.

## Preserved contracts

- graph-queries/as-of: each MCP page reads the graph with the caller's visibility and pinned source authority. A stale cursor cannot resume on another view.

## Coverage

- graph-queries/mcp-read-pagination: static, test, mutation, review
- graph-queries/mcp-fill-evidence: static, test, mutation, review
- graph-queries/as-of: test

## Where it is seen

Kind: request
Place: The fill's attached graph MCP server and the detailed run exchange.

1. Initialize a fill session and inspect the working directory and its tool list.
2. Discover kinds and request details for one kind. Search a repository with root documents, nested folders and binary files, and follow the continuation cursor.
3. Read past the file's last line and open the unit's read record in the run detail.

## Blocking questions

None.
