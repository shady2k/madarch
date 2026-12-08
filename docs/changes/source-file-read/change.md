# One file's read asks the store for that path and its parent, not for the whole file kind

Change: source-file-read
Base: 94c104c219cc5f6c32ce085630588ebdfdcf208e
Tasks: madarch-8x7nc
Kind: no-behavior

## Intent
The source view's read of one file (`KnowledgeProduct.graphFileBlob`) answered a one-file question by reading
every assertion of the product's file kind, every assertion of the kind's parent edge and the repository node,
then filtering in TypeScript. The answers were right; their cost grew with the catalogue rather than with the
answer.

This change is the same answer as a targeted read, and nothing else:

- `readFileBlobIn` (`src/graph/records.ts`) reads a file by the kind's declared identity, its path value and the
  declared parent edge — narrowed by the kinds that edge names on its parent side (decision 0039) and by the
  parent's own key — in the caller's snapshot.
- `graphFileBlobIn` (`src/knowledge/product.ts`) builds that selection from the product's manifest, with the
  starter catalogue as the fallback for a manifest that declares no file kind (decision 0037).
- `fileText` keeps its snapshot transaction, its pinned-commit fallback and its refusals: two files of one path
  in one repository and a link or submodule are refused exactly as before.

## Rationale
Audit P1, item 4 of ALX-3156: one file lookup hydrated the entire file kind and its entire parent edge set
and filtered in the process, so a one-file response grew with the catalogue. Measured once on the same fixture
by replaying the removed sequence in one snapshot, the read sent 11 statements and received 1412 rows for a
repository of 201 files; after the change it sends 10 statements and receives 13 rows, the same as for a
repository of one file. On one file of one repository the two are 11 and 10 statements, 12 and 13 rows.

`no-behavior`: every answer, refusal and fallback is unchanged; only the statements and rows that produce it move.

## Out of scope
- Other readers of the file kind (the fill's inventory) — they read a product's files, not one file.

## Changes to requirements
None. The read answers what it answered; the snapshot, the pinned fallback and both refusals stay.

## Preserved contracts
- graph-queries/as-of: the read still runs in the caller's snapshot transaction, and the published-then-pinned order of the answer is unchanged
- wiki/pages: a page's source view still reads the same file, with the same refusal for a link and for two files of one path

## Coverage
- graph-queries/as-of: test
- wiki/pages: test

## Where it is seen

Kind: internal
Place: the source view's read behind a page, and the fill's source consumer
Reason: nothing a person reads changes; the same file, the same refusals, fewer statements and rows behind them.

1. A person opens a file's page and the source section shows the same file as before; the store sends the read of that path alone.

## Blocking questions
None.

## Design and decisions
`readFileBlobIn` expresses the read as one record request: the file kind's fields, the path as a value selector,
and the parent edge narrowed to the kinds it declares and the parent key value. `graphFileBlobIn` composes that
request from the manifest (kind, roles, parent edge, direction), so the engine still holds no field name of its
own. The product's `fileText` keeps the transaction and the pinned fallback and calls the composition.

## Acceptance evidence
`bun run check` clean in box `alx3151-t0`, its `check:sql-budget` included (10 pass, 0 fail);
`MADARCH_SKIP_PERF=1 bun test --timeout 60000` over the affected files: 18 pass, 0 fail;
`test/file-text-bound.test.ts` 4 pass with the plugin sandbox off (the box delegates no cgroup controller, which
GitHub CI does). The new `test/file-text-blob.test.ts` holds the cost assertion: the
same read of one file, in a repository of one file and in a repository of 201 files, sends the same statements
and is answered with the same rows, and the file the answer names is the same. It also pins the answers beside
it: one path in two repositories answers each repository its own file and is no ambiguity, two files of one path
in one repository are refused, a link and a submodule are refused, and a file the graph does not hold answers
nothing. The before/after numbers above come from a one-off replay of the removed sequence in the same store,
not from the committed test.

The SQL budgets hold this read too. The entry `source.read.one-file` is lowered from the pre-fix 11 to the
measured 10, and two row entries are added: `source.read.one-file.rows@1` and `source.read.one-file.rows@200`
are both 13, so the same path in a repository of one file and in one of two hundred answers with the same
volume. A statement count stays flat under a returned whole-kind hydration; the rows are what it raises first
(ALX-3186, item 5).

Per the owner's acceptance rule of 2026-12-08 no full suite and no shard run was made in a box: CI runs both on
the pull request.

## DONE WHEN
One file's read sends one bounded query shaped by the declared identity, path and parent instead of hydrating the
whole kind, its refusals and pinned fallback are unchanged, its statement count no longer grows with the
catalogue, and CI is green on the pushed revision.
