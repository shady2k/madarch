# madarch-59r08 round 2 — the answer stays, only the statements move

Box `alx3151-t0`, directory `/work/T-appl-r2`, branch `appl-r2` at `18af65101` (round 1 rebased on
`main` = `64cf044e2`), dependencies installed. Report of round 1: `/work/reports/madarch-59r08.md`.

## What the review asked for, and what is in this round

1. **The semantics of a positive observation are back to the previous behaviour.** `assertProducedApplicability`
   (`src/graph/applicability.ts`) no longer takes the subjects the turn accepted: it reads the output kind and
   cites the first existence assertion the producer's own source states for it, whatever pass wrote it — the
   selection the code answered before this change. The `acceptedPrimary` map in `src/fill/plugin-turns.ts` went
   with it: the file is back to the base version, and the diff no longer touches it.
   The whole-kind read of that path stays, deliberately: narrowing it changes which assertion the mark cites,
   and the audit item is about the cost of reads, not about the meaning of marks. If the selection is wrong,
   it is a separate task with the owner's decision (named in "Out of scope" of the change record).
   `test/applicability-marks.test.ts` now pins the preserved answer instead of the removed one: two kinds of
   two and of eight instances, each observed once — both marks cite an existence assertion the kind already
   holds for its source, and both observations cost the same statements.
2. **The change record is `Kind: no-behavior`.** `docs/changes/applicability-marks/change.md`:
   "Changes to requirements" is `None.`, "Preserved contracts" holds only `- capability/requirement: why
   unchanged` lines (`graph-queries/as-of`, `fill-orchestrator/publish`, `compiled-model/presence`), each with
   its coverage line, and the record carries the `## Where it is seen` section (`Kind: internal`).
3. **The budget is untouched.** `fill.applicability.read` is still 6 in `.architecture/sql-budgets.json`, and
   `bun run check:sql-budget` measures 6 on the fixture (three runs `10,10,10` for the whole set, 6 for this
   counter). No entry was raised or lowered.

The statement wins of round 1 stay (they are the subject of the change): one indexed read per boundary,
one `writeAssertions` call per pass of marks, the cascade's derived marks per dependency level, and the
writer's `namedByUid` rule for a reference the caller already holds by uid (the rule `publishBatch`'s
`collect` already followed).

## Document gate

`node .shady2k/documents.mjs check --phase feature --change applicability-marks` — **clean** (run in the
worktree that holds the changes and the tracker: `--target origin/main`, `main` = `fecb3841f`, which carries
the record's `Base: 64cf044e2`). The gate needs the beads database for `Tasks:`, which the box does not hold;
in the box only the `untracked-change: change/taskIds` finding appears, the one input the box cannot supply.

## Numbers

The measured statements of the marks and of the cascade are the ones round 1 recorded, and
`test/applicability-marks.test.ts` still holds them:

| Case | Before (base) | After |
| --- | ---: | ---: |
| batch of M marks + cascade, M = 1 | 122 | 110 |
| batch of M marks + cascade, M = 5 | 274 | 110 |
| cascade, K = 1 dependent | 122 | 109 |
| cascade, K = 6 dependents | 287 | 132 |
| cascade, K = 8 over two levels | – | 132 |

Five more marks in one pass cost no statement at all. A dependent still costs the writer's own admission of
its mark (a vertex publication and one state assertion, about 3 statements), not a read of the sets.

## Checks run in the box (each file alone)

- `bun run check` — green in full: `tsc --noEmit`, `check:architecture` (no new violation), `check:ui`,
  `check:catalog`, `check:workflows`, `check:slow-tests`, `check:quarantine`, `check:tests`,
  `check:sql-budget` (10 pass; `fill.applicability.read` = 6).
- `test/applicability-marks.test.ts` — 4 pass (91.8 s on this loaded box).
- `test/kind-applicability.test.ts` — 2 pass.
- `test/producer-applicability.test.ts` — 10 pass.
- `test/assertion-write-batch.test.ts` — 3 pass.
- `test/fill-state-subject-reads.test.ts` — 3 pass.
- `test/plugin-fill-applicability.test.ts` — 3 pass with `MADARCH_PLUGIN_SANDBOX=off` and their own bounds
  raised (30–74 s a case here against 2 s on a runner); with the committed 60 s bound one case stops at the
  bound under this box's load, the same way it does on the base tree. The positive `applicable` mark the first
  case reads is now the old selection, and it passes.

No full `bun test`, no shards — as instructed.

## Files

`src/graph/applicability.ts`, `src/graph/product-profile.ts`, `src/graph/write.ts`,
`test/applicability-marks.test.ts`, `docs/changes/applicability-marks/change.md`,
`.github/workflows/single-file-timings.json` (the new file's own single-file measurement, 27 860 ms).
`src/fill/plugin-turns.ts` is no longer touched by this change.

READY <commit>
