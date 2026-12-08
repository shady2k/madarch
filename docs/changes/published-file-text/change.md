# File readers use the published file-text declaration

Change: published-file-text
Base: 373d0e51458df48147d8472c24850a520c00d542
Tasks: madarch-e0xy3
Kind: no-behavior

## Intent

Keep the file visibility contract from decision 0037. A product that declares its own file kind, fields and repository edge can read a visible file from the pinned revision. Its exclusions also apply to the same path in the agent, GraphQL, fill inventory and problems. A catalogue that predates the file-text declaration can still read its files.

The wiki source request obtains the file identity from the source resolver. The catalogue declares its verdict predicates as data. The architecture check parses GraphQL documents in engine and app source so that hard-coded catalogue identifiers are reported at the place where they are written.

## Rationale

The pinned and agent readers resolved exclusions against the starter file kind even when the published declaration selected a different kind. This made the active manifest's exclusion ineffective. The change restores the existing contract that source text respects the product's own declaration.

## Out of scope

Repository pin selection, file extraction, and verdict policy changes.

## Changes to requirements

None. This change enforces the published catalogue and keeps the pinned source contract.

## Preserved contracts

- graph-queries/as-of: the graph resolves the file and its identity in the operation's own snapshot
- wiki/pages: the source page uses the same pinned blob and links to the file by the identity the graph supplied

## Coverage

- graph-queries/as-of: test
- wiki/pages: test

## Where it is seen

Kind: request
Place: the GraphQL source query and pinned file read for a product with a custom file-text declaration.

1. Publish a manifest with a renamed file kind and repository relation and an exclusion for `local-only/**`.
2. Read a visible file and a file under `local-only/`. The visible file returns pinned bytes and the declared file identity. The excluded file is absent from source reads and fill inventory.

## Blocking questions

None.

## DONE WHEN

The renamed and legacy fixtures pass, the GraphQL gate rejects literal catalogue names at their sites, and the architecture debt list shrinks.
