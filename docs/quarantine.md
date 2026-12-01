# Quarantined root tests

Quarantine keeps known flaky cases out of the blocking root suite while keeping
repair feedback visible. It does not delete tests or make the quarantine job a
required dependency of the stable `test` status.

Mark a case with `quarantined('madarch-<id>', test, 'slow', '<introducing commit hash>')(literalName, body, timeout)`
using the helper from `test/quarantine.ts`. A `describe` can be marked in the same
way when its shared setup fails. The task must be a literal tracker id; dotted
ids such as `madarch-64o5.14` are valid, and each marker names its own repair
task. The reason is one of `slow`, `flaky`, or `broken`; `since` is the full
commit hash that introduced the case the marker holds back — the commit whose
test is quarantined, not the commit that added the marker and not the latest fill
revision. The markers that exist name such a case-introducing commit:
`aa1a7b8e4a30cb399b9a2e2d5fd2834f654d881e` for the `test/status-work.test.ts`
case and `105a9f5973a225cf5767dafe45899fef92bc21bb` for the diagram budget case,
which that commit still ran unconditionally.
The `test-quarantine` plugin reads these literal facts from graph-hosted test
files into `code.test-quarantine`; it does not inspect the checkout directly.
The knowledge-documents marker covers the whole describe because its
`beforeAll` setup is part of the failure, not just the leaf assertion.

- Ordinary `bun test test/` registers marked cases/scopes as skipped. Names are
  unchanged. Tests outside those markers still run normally.
- `bun run check:quarantine` validates markers and prints every quarantined leaf
  case, including descendants of a marked describe. It is part of `bun run check`.
  Parent describe names and quarantined case names must be string literals.
  This is a static TypeScript AST inventory using the existing SWC parser; it
  never queries the tracker or depends on tracker connectivity. Tracker task
  state is checked by the tracker gate, not by CI: CI checks marker syntax only.
- `bun run test:quarantine` runs one subprocess per listed leaf, using an escaped,
  anchored full-name pattern and `MADARCH_QUARANTINE=1`. It does not enable the
  entire suite. Each process has a 900-second wall-clock limit, including setup
  and cleanup hooks. A timeout kills its process group. Exit/hook failures count
  as failures; a successful exit also requires exactly one non-skipped JUnit case.
  Results include the repair task, file, full case name and pass/fail status in
  logs and, in CI, the job's step summary. The command fails if any case fails.
- The separate CI `quarantine` job has `continue-on-error: true` and is not in
  `test.needs`. Its failures are visible but never block the normal test status.

## Catalogue and CI evidence

The starter/everything catalogue includes `code.test-quarantine`, with a page per
quarantined leaf. The deterministic plugin waits for Git history and writes the
entry and its introducing-commit link together. The entry holds the test name,
reason and source location. If the graph already holds the test case or the
repair task, the fill links those entities as well. The marker in the source
evidence carries the repair task ID from the first fill. Removing a marker
removes its entity on the next complete fill.

CI exports `quarantine-results.json` as an artifact. Locally, set
`MADARCH_QUARANTINE_REPORT=/path/to/quarantine-results.json` to export it.
To make results available to the graph, commit that file into an ingested code
repository. The plugin reads it only through host graph file/content requests;
it does not fetch CI artifacts. Report entries use
`{file,name,task,since,result,commit,runUrl?,finishedAt?}`, under a `cases` array.
The plugin chooses the latest matching repository/file/name/task/since result.
Without matching graph evidence, `latest_result` stays absent, never invented.

Practice sources: [GitLab quarantining tests](https://docs.gitlab.com/development/testing_guide/quarantining_tests/)
and [Google flaky tests](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html).

After the repair is verified, remove the wrapper call (and any unused helper
import). The unchanged test name then returns to the ordinary blocking suite.
Setting `MADARCH_QUARANTINE=1` manually enables all wrappers in a selected file;
use `test:quarantine` rather than enabling it for the full root test suite.

## Restoration criteria

A marker names its repair task, its reason and the commit that introduced the case. What restores the case is
recorded here, because that is the fact a reader of the marker needs and the marker's four fields have no room for it.

- `test/status-work.test.ts`, *a manifest edited and committed beside the product shows after the fill, and the wiki
  never reads the file itself* — `flaky`, repair `madarch-stm0.13`. Restored when the case passes inside the sixty
  seconds it inherits from the file's `setDefaultTimeout` on the required runner. The fill this case drives reached
  that limit on `main` before and after madarch-stm0.12's change, and the status request after the fill was never
  asked; the third case therefore runs in the allowed-to-fail `quarantine` job, and the required `slow file`
  job runs the two cases that remain. Restoring it means removing the wrapper and its import, and setting the
  `test/status-work.test.ts` row of the `slow-files` matrix in `.github/workflows/ci.yml` back to three cases.
- `test/diagram-budget.test.ts`, *the fold and layout of a folder of 1 324 children fit the 5 ms and 400 ms budget* —
  `flaky`, repair `madarch-h9x5`. Restored when both bounds have a stated source and the case passes them on the
  required runner: the fold of the 1 324-child fixture under 5 ms, and that fold plus the warm layout under 400 ms,
  over the same intervals and with the same strict comparisons the case asserts. Neither bound has a source today —
  both arrived in `105a9f597` with none — and the hosted ubuntu-24.04 runner measured 403.56 ms against the 400 ms
  bound in run 46076856429 with the fixture and the layout code unchanged; the case therefore runs in the
  allowed-to-fail `quarantine` job, and what the same fixture folds to stays required in
  `test/diagram-budget.test.ts` beside it. Restoring it means removing the wrapper and its import.
