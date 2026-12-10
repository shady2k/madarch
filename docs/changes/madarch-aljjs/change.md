# A repeat fill inherits what its cache key did not move

Change: madarch-aljjs
Base: fc0cc37277e9d877e398be58e60840c3331e1008
Tasks: madarch-aljjs
Kind: no-behavior

## Intent

A repeat fill over a repository whose commit had not moved re-read every file: run `fill-20261207T211503081Z` on the
stand replaced all five deterministic `disk`/`git` units and the disk plugin enumerated and extracted all 3 889 files
again (445 s+ before the requested `doc.term` view started), while the run screen summed them as written facts.

The run's own progress journal names two causes, and both are the same defect in different places: a unit was replaced
although nothing it reads had moved.

- The inheritance gate asked for the recording run's barrier (`finalized`) and not for the generation's confirmed
  deferred set, so one partial run — an agent root failed and its finalizing barrier was skipped — made every plugin
  unit stale on the next fill, although those publications had confirmed no deferred group at all.
- A plugin turn's named inputs were the digest of every pin of the run, the product's own checkout included, so a
  commit to the product's own `madarch/plugins.lock` and `plugins/agent-fill/prompt.md` moved the key of plugins that
  never read them.

A plugin turn now names the run's code repositories, its own plugin's lock and closure, and the product's own
declarations that shape its request (the kind's exclusions, class rules, document patterns and declared fields, the graph
contract's kinds, key-edge roles and edge kinds, and the product's home kind — one `declarations` digest), an agent turn
keeps standing on every pin because it may read the product's own files, and the inheritance gate asks the confirmed
deferred set alone. The plugin stage's version moves to 19 because the input contract of every unit changed.

The declarations are the second half of the same key: without them a fill that added `docs/private/**` to a kind's
`exclude` and committed only that declaration inherited the published generation and never applied the exclusion,
because the code repository, the plugin's lock, the stage version and the unit's name all stood still.

Measured on the fill's own end-to-end fixture (`test/plugin-fill-scenario-fixture.ts`, mode `partitioned-repository`: a
product, one linked repository, three files → three partitions; box `alx3150-a`, 2026-12-10):

| run | before | after |
|---|---|---|
| first fill | 3 partitions, 3 entities created, 8.9 s | 3 partitions, 3 entities created, 9.9 s |
| repeat, product commit moved, linked repository unchanged (the owner's case) | root replaced (`its named inputs moved`), 4 root starts, 6 partition starts, 6.4 s | root inherited, 0 root starts, 0 partition starts, 2.5 s |
| repeat, no commit at all | inherited | inherited |
| linked repository commit moved, one page added to the linked repository | root replaced, 3 partitions of a tree read from a list captured beside the plugin | root replaced, 4 partition starts: the producer reads the pinned tree through the git tool its turn declares, so the added page is enumerated |

## Out of scope

Inheriting a **partition inside a split** is not part of this change and is not attempted: a child's unit id names its
run (`src/fill/plugin-turns.ts`), the join reads only this run's children, and a partition key needs a per-producer
rule from its key to the bytes it reads. That is decision 0027's split/join contract and is a question with the
architect (ALX-3452, parent ALX-3150). Until it is answered, a commit to any file of a linked repository still re-runs
every partition of that producer.

The run screen's counter is not weakened here: an inherited run writes nothing, and `readRunEntityCounts` reports 0
created and 0 updated because nothing was written, not because a count was filtered.

## Preserved contracts

- fill-orchestrator/plan: a unit carries a stable id that never contains a run id and the digest of the named inputs its facts stand on, and a unit whose identity and inputs digest are unchanged and whose generation is already published is reused rather than planned again. A plugin turn's named inputs now name exactly what it reads — the run's code repositories, its own plugin's lock and closure, and the product's declarations that shape its request (`declarations`) — and an agent turn keeps standing on every pin because it may read the product's own files. A page, a label, a view or another plugin's prompt shapes no request and moves none of them.
- fill-orchestrator/staleness: a published generation whose recorded read moved, or whose named inputs no longer hash the same, is still marked stale and its replacement opened under the new digest; nothing is preserved by widening the key, only by naming it truthfully.
- fill-orchestrator/completion: a run that failed an unrelated root still ends partially with the publications it settled standing; a generation that confirmed no deferred group owes no replay, so a later run inherits it instead of replacing it for the earlier run's skipped barrier.

## Coverage

- fill-orchestrator/plan: test
- fill-orchestrator/staleness: test
- fill-orchestrator/completion: test

## Where it is seen

Kind: internal
Place: a run's own progress journal, and the fill's trace.
Reason: nothing a person reaches changes its shape; what changes is that a repeat fill records `unit-inherited` instead of replacing units and re-publishing what already stood.

1. A person presses Fill twice with no commit in between: the second run's journal has no `unit-stale` for the deterministic plugins, the run reports 0 created and 0 updated, and the plugin phase does not run.
2. An engineer reads the run's trace: the plugin phase of the repeat run is absent, and the stage version 19 that this change records is the only reason the first fill after it re-plans the plugin units once.

## Rationale

The key is the contract: a unit may only be inherited when nothing it reads moved, and the key must name what it reads, no more and no less. Asking the recording run's barrier in place of the generation's confirmed deferred set made one unrelated failure replace every plugin unit, and naming every pin of the run made a commit to the product's own lock replace plugins that never read it. Both replaced work whose inputs were byte-identical, which is why neither is a cache-key widening: the two halves now answer the questions they were meant to answer, and the moved cases still invalidate.

## Blocking questions

None.

## Design and decisions

The gate asks the generation's confirmed deferred set (`settled.open.length > 0`); `finalized` stays the barrier-readiness answer it was, so a publication that owes no replay is not replaced by a run whose own barrier never ran. A plugin turn's named inputs are `repositories` (`codeRepositoryPins` — the repositories the plugins are handed), `plugin` (the unit's own lock and closure) and `declarations` (a digest of the product's declarations the request is built from, `requestDeclarationsDigest` in `src/product/fill-stages.ts`), with agent turns keeping every pin. The stage version moves with the contract change, as version 12 recorded the same once.

## DONE WHEN

A repeat fill over an unchanged repository starts no plugin unit, records the units as inherited and reports 0 created and 0 updated; the moved-commit case still invalidates and its partitions follow the tree it moved to; a declaration that shapes a request (`exclude`) invalidates where an unrelated product edit does not; `bun run check` is green and the touched test files pass.
