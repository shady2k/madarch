# The pinned-text supersede case names two request moments instead of trusting the clock

Change: pinned-text-supersede-case
Base: 1325dda9274341db99d8933e4bf172ff826ee498
Tasks: madarch-qqeg5
Kind: no-behavior

## Intent
`test/pinned-text-build.test.ts`'s case "a job the graph overtook seals nothing and a superseded revision is dropped"
failed on `main` (CI run 48239224217, job `test shard 3`): it expected `'superseded'` and received `'sealed'`.

The case planned two jobs and relied on their request moments differing. A plan reads its request moment from the clock
in milliseconds (`src/knowledge/pinned-text-read.ts:97`), and the seal writes that same moment as the publication's
`ready_at` (`src/adapters/pinned-text-index.ts:569-571`); "superseded" is the strict comparison `ready_at >
requestedAt` (`:559-563`). Two plans inside one millisecond therefore named one instant, which the neighbouring case
"a revision requested at the same moment as an already ready publication is sealed, not dropped as superseded" already
states as the intended rule: a publication requested at the same instant is not newer.

After this change the case names its two request moments explicitly, one millisecond apart, so it holds the ordering it
is about rather than the clock's resolution. The seal's rule, `sealUnlessSuperseded` and the same-instant case are
unchanged, and nothing a reader sees moves. No requirement text of any capability moves: the supersede comparison and its
fence, and the same-instant rule the neighbouring case asserts, are the ones ADR 0042 already states.

## Out of scope
The supersede rule itself, the precision of a job's request moment, the queue and the storage adapter. No requirement
text and no capability document changes.

## Rationale
A case that depends on two clock readings landing in different milliseconds fails at random on a fast machine and
hides the rule it means to hold. The rule stays in the code and in its own same-instant case; this change makes the
case state the ordering it is about.

## Where it is seen

Kind: internal
Place: `test/pinned-text-build.test.ts`, run against the run's PostgreSQL server by shard 3
Reason: nothing a person reaches changes: the seal's comparison, its fence and the publication a reader resolves are what they were, and only the moments the case names move.

1. Run `bun test test/pinned-text-build.test.ts`: the supersede case passes every time, not once in a while.
2. Search pinned text after a fill: the same revision seals and the same superseded revision is dropped as before.

## Preserved contracts
- graph-queries/as-of: the supersede comparison, its fence and the publication a read resolves are untouched, so every answer for a time on both axes is the one it was.
- graph-queries/rebuild: the cache stays a rebuildable projection and never a fact; only the moments a case names move.

## Coverage
- graph-queries/as-of: test
- graph-queries/rebuild: test

## Blocking questions
None.

## Acceptance evidence
Ten consecutive green runs of `bun test test/pinned-text-build.test.ts` in a box, `bun run check` green, and the diff touching only that test.

## DONE WHEN
The case fails before this change when both jobs share one request moment, and passes deterministically after it.
