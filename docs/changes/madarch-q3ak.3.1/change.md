# Shared task-oriented graph reads in MCP

Change: madarch-q3ak.3.1
Base: f5487003e2a51de711e35aded3a9fdbbb7b6d766
Tasks: madarch-q3ak.3.1
Kind: behavior

## Intent

Implement the R1/R2 slice of decision 0042 and the shared reads in
the historical graph transport contract. The shared fill and external profiles
answer four graph reads from one registry. Clients can discover the catalogue,
find an entity, inspect its facts and read a bounded text range.

## Rationale

The shared profile gives clients a compact catalogue and targeted graph reads.
Both transports use the published graph's existing selection rules in one
snapshot per operation. The external profile supports explicit selection during
migration and uses the existing kind-aware validation for authored inputs.

## Out of scope

Pinned text indexing, immutable evidence admission and citation bases are R3.
The fill prompt and command cutover belong to W1/W2/Q1. External profile
retirement is a separate acceptance step.

## Changes to requirements

- graph-queries/mcp-shared-reads (new). Implement the R1/R2 shared profile in decision 0042.

Complete proposed capability: `capabilities/graph-queries.md`.

## Preserved contracts

- graph-queries/as-of: each graph answer reads one snapshot and applies the visibility of that view.

## Coverage

- graph-queries/mcp-shared-reads: static, test, mutation, review
- graph-queries/as-of: test

## Where it is seen

Kind: request
Place: Madarch's SDK-backed HTTP fill profile and the standard-input and standard-output external profile.

1. Initialize each shared profile and measure the tool list and instructions on a sparse catalogue and the built everything catalogue.
2. Use the four tools against the same published graph over both transports. Read active and missing targets, paginate long text, and reject a stale or foreign cursor.
3. Start the external command with its shipped flags for compatibility and select `--read-profile advanced` when a shared-profile client needs GraphQL.

## Blocking questions

None.
