# The slow tests' timings and required jobs are data, not `.github/workflows/` content

Change: madarch-ci-detach-workflows-u2ag1
Base: e945769334210a21127d29c6a5d3aab9c59465d7
Tasks: madarch-ci-detach-workflows-u2ag1
Kind: no-behavior

## Intent
The account that pushes this repository has no `workflows` permission, and `.github/workflows/`
sits under `CODEOWNERS`. Two data files lived in that folder — the committed single-file
measurements and the shard-balancing timings — and the `slow-files` job's required files were a
static `include` list written into `ci.yml`, so a probe that adds a test, or moves one into the slow
list, stopped at a refused push and a manual approval. After this change both files live beside the
tests they describe and the matrix is generated from `test/slow-files.json`, so adding a test or
moving one into the slow list is a data change the bot account may push.

The move is the one this change makes: `test/single-file-timings.json` and `test/test-timings.json`,
with every reader following them — `scripts/run-tests.ts` (one shared `SINGLE_FILE_TIMINGS`),
`scripts/check-slow-tests.ts`, the shard step and the single-file note of `ci.yml` and
`.shady2k/integration.md` — and the slow list carrying a `cases` count per required file, which the
new `scripts/slow-matrix.ts` prints for the `slow-plan` job and the `slow-files` job reads through
`fromJson`. `expect_cases` is unchanged, the stable `test` status now waits for `slow-plan` too, and
an entry without `cases` runs only in the nightly `slow-tests.yml` or in a named step of its own.

## Rationale
A repository's CI data is not a workflow, but where it stands decides who may change it: a folder the
pushing account cannot write makes every new test a two-person operation. The move keeps one owner
per fact — the list owns which files are slow and how many cases each holds, the workflow owns how
they run — and the gates that guard the list stay in code, where a mistake is refused rather than
reviewed: the reader refuses a `cases` value that is not a positive whole number, and the slow-list
check refuses one on a red entry, so a failing file cannot hold a required job.

The base revision still holds the measurements at the path they were moved from, so the growth check
reads them through the rename (`baseEvidenceAt`): a base from before the move would otherwise state
no rows at all, every row would read as new, and CI's blocking `--growth` step would run every green
slow file alone. On this change's tree the growth set is 0 speed claims with the rename read and 32
without it.

## Out of scope
- The nightly `slow-tests.yml`, the `partition-bootstrap` fixtures and the quarantine job keep their
  named steps: only the `slow-files` matrix becomes data.
- No slow entry's threshold, seconds, owner or repair evidence changes, and no test file enters or
  leaves the list.
- No behaviour of the product, its wiki or its graph changes; `.github/workflows/` loses two data
  files and gains one planning job.

## Changes to requirements
None. This is a no-behavior change: the files, cases, thresholds and required jobs are the same
ones, read from the list instead of written into the workflow.

## Preserved contracts
- fill-orchestrator/host: the required jobs that run the files proving the supervised fill stay exactly as they were — `test/fill-role-service.test.ts` (1 case), `test/status-work.test.ts` (4), `test/source-follows-fill.test.ts` (10), `test/fill-run-recovery.test.ts` (14), `test/product-catalogue-code-boundary.test.ts` (5) — each with the same `expect_cases` proof, now generated from the list's `cases` rather than listed in `ci.yml`; the files, their cases and the role they drive are unchanged.

## Coverage
- fill-orchestrator/host: test

## Where it is seen
Kind: internal
Place: the repository's own checks — `.github/workflows/ci.yml`, the `slow-files` job, `bun run test` and `bun scripts/check-slow-tests.ts`
Reason: nothing a reader, a wiki page or a product command reaches changes. The data a CI run reads moves beside the tests it measures, and the required per-file jobs are printed from the slow list instead of being written into the workflow; the same files run with the same case counts, and the suite's thresholds are untouched.

1. Run `bun scripts/slow-matrix.ts`: it prints the matrix of the `slow-files` job from `test/slow-files.json`, 20 files in list order, each with its `cases`; `--help` prints the one usage line, and an unknown word is refused with exit 2.
2. Add a `cases` count to another entry of `test/slow-files.json` and open a pull request: no file under `.github/workflows/` changes, and the `slow-files` job runs that file afterwards, proving that many cases ran.
3. Run `bun run test --only test/e2e/check-slow-tests.test.ts --timings=test/single-file-timings.json --update-timings`: the runner merges the one row into `test/single-file-timings.json`, beside the tests.

## Blocking questions
None.

## Design and decisions
- **The list is one place, the workflow another.** `test/slow-files.json` keeps what it already owned (path, seconds, reason, result, owner, repair evidence) and gains `cases` for a file that holds a required job of its own; `scripts/slow-matrix.ts` prints `{"include":[{file,cases}…]}` in list order and exits 2 on a list that carries no `cases`, because GitHub refuses an empty `include` and a required job that stops existing must be a visible change. The `slow-plan` job prints that JSON as its output, and `slow-files` takes it through `fromJson`; `test` waits for `slow-plan`, so a matrix that could not be read cannot leave the slow files unrun.
- **The gates stay in code.** `readSlowList` refuses a `cases` that is not a positive *safe* integer (with the file and line), because the shell compares the count with `-lt` and `1e21` is a whole number TypeScript accepts and `bash` cannot read; `slowFindings` refuses `cases` on a red entry, so a failing file cannot hold a required job.
- **A required file cannot lose its job by a deleted field.** The shards leave every listed file out, so dropping `cases` from a file that stays in the list would remove its blocking coverage while the matrix, the list and the timings all look unchanged. The list check compares against the merge base's list (`requiredPaths`) and refuses exactly that, naming the entry's line; the way back to the shards stays removing the file from the list, not the field from the entry. On this change's own base the guard is silent, because main's list carries no `cases` yet.
- **The matrix reaches the shell as data.** The `slow-files` step takes `matrix.file` and `matrix.cases` through `env:` (`SLOW_FILE`, `SLOW_CASES`) and reads them as quoted shell variables, so a path — which the list permits a probe to push — cannot end a shell assignment; `expect_cases "$log" "$path" "$SLOW_CASES"` keeps its meaning. `test/e2e/slow-matrix.test.ts` reads the real `ci.yml` through `yaml` and pins the wiring — `fromJson`, the plan step's script, those two `env` values, no `${{ matrix.` left in any `run` text, and `test`'s wait — so a static list coming back, or a matrix value inlined into the shell, fails a test.
- **The evidence is read through its rename.** `baseEvidenceAt(revision)` reads the timings at the path this checkout knows, and when the base has them at none, asks `git diff --find-renames --diff-filter=R --name-status <revision>` for the path a rename brought it from and reads that. The filter is by the new path in code, not a hardcoded old one, so the next move of the file is handled by the same function. The growth set on this tree: 0 speed claims (32 without the rename).
- **The command scripts read their words with `node:util`.** `scripts/slow-matrix.ts` follows the set (ALX-3176): `parseArgs` with `strict: false` and tokens, `--help` prints `usage: bun scripts/slow-matrix.ts` and exits 0, and an unknown word — whole, `--typo=value` — is refused with the script's own path and exit 2. `test/e2e/script-arguments.test.ts` pins that help text and both refusals beside the other ten scripts.

## Acceptance evidence
Static: the reworked change was rebased onto `origin/main` `e94576933` (`309e52909` and `e94576933` both touched the files this change moves) and, after `origin/main` moved on to `90240d2da` without touching them, the patch was applied to a clean tree of `90240d2da` on box `alx3300-l3` (madarch-3 amd64, 2 vCPU, 4 GiB): `bun install --frozen-lockfile`, then `bun run check` exited 0 — `tsc --noEmit`, the architecture check (337 found, 337 listed), the UI check, the catalog check, the workflows check, `check:slow-tests` against a merge base that still holds the timings at `.github/workflows/single-file-timings.json`, the quarantine inventory, the test-layer check and the SQL budgets.

Tests: 119 pass, 0 fail across `test/e2e/slow-matrix.test.ts`, `check-slow-tests.test.ts`, `run-tests.test.ts`, `summarize-slow-tests.test.ts` and `script-arguments.test.ts` (one run, 449 `expect` calls). `bun scripts/check-slow-tests.ts --growth` printed `growth: 0 green speed claims require alone runs` and `slow tests: 72 listed, 610 measured files, no finding`; the same comparison with the base evidence read as none — the state before this change — names 32 files to run alone. `bun scripts/slow-matrix.ts` printed 20 entries.

The review's two majors were run against the change itself. Dropping `cases` from `test/manifest-publication.test.ts` while it stays in the list, with the base set to a tree whose list carries them, makes the list check exit 1 at `test/slow-files.json:737`: `test/manifest-publication.test.ts was a required file of the slow-files matrix at <base> and stays in the slow list without its cases; name them again, or remove the file from the list so the shards run it`; with the field named again the same tree answers `no finding`. The matrix step now reads `SLOW_FILE` and `SLOW_CASES` from its `env`, and `test/e2e/slow-matrix.test.ts` refuses a `${{ matrix.` left in any `run` text.

Single-file measurements: `test/e2e/check-slow-tests.test.ts` 10 055 ms (was 5 883; three new cases with real repositories), `test/e2e/slow-matrix.test.ts` 7 637 ms (its own row, 5 cases); the rows `main` brought — `test/pinned-text-index.test.ts` 16 881, `test/producer-lifecycle.test.ts` 35 765 and `test/e2e/script-arguments.test.ts` 17 676 — stand unchanged beside them.

## DONE WHEN
`test/single-file-timings.json` and `test/test-timings.json` stand in `test/`, no file under `.github/workflows/` outside `ci.yml` and the workflows themselves remains, the `slow-files` matrix is generated from `test/slow-files.json` through `slow-plan` and `fromJson` with `expect_cases` intact, the growth check reads the base measurements through the rename, and `bun run check` passes.
