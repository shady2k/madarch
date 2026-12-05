# A generated source past one message keeps its file facts

Change: madarch-47vw.28
Base: 6494aa1ca1cbd0a70f75c38ccd77b9ea231a5791
Tasks: madarch-47vw.28
Kind: no-behavior

## Intent

A product's generated source can outweigh the one message a plugin request may take, and the disk producer's file
stage then lost the whole file instead of publishing it (ALX-2871, ALX-2914 finding 1).

The file stage stopped on such a file: the producer published a file's whole text as one immutable snapshot, that
fact travelled inside one atomic group the host never splits, and a 1 512 337-byte generated file made a request past
the host's 1 048 576-byte limit, so the unit failed after its retries and every dependent kind stayed `skipped`. A file
whose own facts outgrow the group bound the producer partitions by now stands on its own Git tree row — the same
immutable support a binary blob already stands on — and its text stays readable by blob id (decision 0037). The row
answers for that file and nothing else, so it stays put when only a sibling moves: a repository inventory, which
answers for the whole tree, never becomes an unchanged file's evidence, and a second fill that changes one sibling
leaves the large file's evidence where it was, republished with the edge that keeps it current.

## Out of scope

The reader's handling of a source whose snapshot is not retained, the fill's read outcomes and `UnitResult.problems`
(the diagnostics work owns them), any change to the host's 1 048 576-byte message limit or to the atomic group bound,
repository-specific exclusions, and reading source text anywhere but the pinned blob by its id.

## Rationale

A fact is never split and a message is never written over the host's limit, so a text past that bound cannot travel
whole — no grouping, retry or packing change makes it fit. The alternative was to drop the file and let the unit fail,
which is what stopped the fill: the consumer of those facts is the file catalogue and the database documentation, and
one generated file must not decide whether a product has a database at all. Standing on the pinned blob keeps exactly
what the reader needs — which file, which exact bytes — while the text itself is read from git, which is the one
mechanism decision 0037 names. Retaining a text past the bound, or citing a tree-wide inventory for a single file's
bytes, would either fail the request or stale an unchanged file's evidence on every fill.

## Preserved contracts

- fill-orchestrator/publish: a unit's fact set is still applied in one publication of its generation, and only what a file snapshot may carry changed; facts, keys, edges and the atomic groups they travel in are the same.
- graph-queries/as-of: a file's evidence still stands on the pinned commit and the exact bytes it was read at, named by their SHA-256 digest, and a reader asks for a range of that text as before.

## Coverage

- fill-orchestrator/publish: test
- graph-queries/as-of: test

## Where it is seen

Kind: internal
Place: a stock fill of a product whose repository holds a generated source past one plugin message
Reason: no page or command changes its shape. The file keeps its vertex and its exact bytes read from the pinned blob, and every other page, fill and command answers as before.

1. A person runs a stock fill on a repository holding a 1 512 337-byte generated file: the run finishes, the file
   catalogue lists that file beside its siblings, and the file's own text is read from its pinned blob.
