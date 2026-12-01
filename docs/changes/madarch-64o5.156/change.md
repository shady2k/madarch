# Complete deterministic Git history fills within the existing unit limits

Change: madarch-64o5.156
Base: 87a620e83854d91c770b714842332b6a5a1b37a3
Tasks: madarch-64o5.156
Kind: no-behavior

## Intent

A plugins-only fill of a real Git repository should publish the Git history and
the deterministic kinds that depend on it. On a repository with 4,918 commits,
the file-history unit exceeded the 60-second unit deadline or missed its
five-second heartbeat. The fill then skipped the remaining deterministic units.

## Out of scope

Changes to sandbox policy, unit limits, or the starter catalogue's authored glossary terms.

## Rationale

Git constructs the selected vertices, fields and edge pairs and yields during
history traversal. Commit partition planning indexes facts and measures the
unique support facts shared by each group. Reconciliation indexes the revisions
and covered keys once per read, so each batch can use the same revision evidence
without rebuilding the index.

The host indexes selected snapshot assertions by vertex before handing Git the
disk file list. On the real fill, scanning all selected assertions for each
file blocked the host's own event loop while the plugin waited for that list.
Git also partitions its file output by key so a unit writes fewer operations.
The two file identities in a rename stay in the same partition, including when
one name only exists in history.

The deterministic source readers prefetch blob identities in bounded groups.
The host records concurrent graph reads together and replays them with the same
keys, fields and snapshots. Source contents still come from the confined reader.

Glossary definitions publish in the term unit. Usage edges publish in file
partitions, with the repository retained in each file identity. Each leaf reads
definitions and the files it owns. Both producers check file paths and blob
identities against the pinned revisions and reuse standing file opinions for
unchanged entries. An extracted glossary catalogue enables the
usage relation alongside the term's definition, synonyms and code bindings.

Imports publishes a merged inventory of packages from all pinned repositories.
The file leaves publish relative, alias and package links. Each leaf keeps the
repository's path and configuration index and reads source text for its own
paths. Immutable disk blobs supply the evidence. A selective or incomplete
read leaves the package inventory's standing opinions in place.

An edge-only unit names the endpoint that owns the partition. File vertex production and dependencies keep their existing producers. A single store
read finds previously published file keys, including files that have since
been deleted, so clean fills can reconcile their edges. The writer's existing
revision preconditions and finalization barrier still apply.

Test quarantine waits for Git commits and packs a new quarantine with its
required introducing-commit edge. A test case, repair task or latest result is
linked when present in the graph. A missing introducing commit is reported at
the marker.

## Preserved contracts

- fill-history/ancestry: the pinned history still supplies each commit's identity, ancestry and dates.
- fill-history/gaps: shallow boundaries and unreadable history still report their coverage with the facts they can read.
- fill-history/incremental: reconciliation retains revision preconditions, canonical ordering and the existing retry behavior.

## Coverage

- fill-history/ancestry: static, test, review
- fill-history/gaps: static, test, review
- fill-history/incremental: static, test, review

## Where it is seen

Kind: request
Place: POST /api/fill-selected and GET /api/fill-runs?run=RUN_ID

1. Select the deterministic catalogue kinds and start a plugins-only fill.
2. Open the new run and check that Git and its dependent producers completed.

## DONE WHEN

A confined, plugins-only fill of the real repository succeeds with zero failed
or skipped units and zero model usage. Focused regressions check selected
output, shared commit evidence and progress on a history of thousands of commits.
