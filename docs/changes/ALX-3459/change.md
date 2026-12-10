# The owner's path names the fill's own refusal, and its closed-sandbox measurement is on the record

Change: ALX-3459
Base: 84f7ca34b81e207b88d3672a812713b07401b6ee
Tasks: madarch-64o5.223
Kind: no-behavior

## Intent
`test/owner-fill-path.test.ts` was the file that reported the CI failure this task was opened for, and its failure dump
read the run's units and journal alone. A run that fails before it plans a unit has neither: a machine that cannot
confine a plugin, and a machine whose `bun` differs from the interpreter the product's plugins pin, both left
`the run failed: no unit published` with no cause anywhere in the failure. The case now reads the product's own fill
state, which states the end the run wrote — the words the engine raised, with the file and the line — so a failure of
that class names its cause instead of its consequence.

The slow-files entry keeps its green result and records what the closed sandbox does to this file, measured on a box:
the sandbox boundary is not what made it red. Those are box numbers beside the committed runner timing, and the entry
keeps the runner measurement it compares with `test/single-file-timings.json`.

## Rationale
The reported failure named a consequence and not a cause, and a reader of the CI log could only guess at the cause: the
case's dump had units to print only when the run planned one. The product already knows why a run like that ended — its
end carries the engine's words — so the case asks for them.

## Out of scope
- The product's isolation itself. `MADARCH_PLUGIN_SANDBOX=off` is not a fix for anything here, and no sandbox boundary
  is widened: the case must keep proving that a fill reads the product's linked repository inside the confinement.
- The CI workflows and the bun version they pin.
- The run-detail endpoint's answer and the run page; this change touches the case's failure words and the entry alone.

## Changes to requirements
None.

## Preserved contracts
- fill-orchestrator/completion: why unchanged — a run still ends where it ended and publishes what it published: this change reads the end the product already writes and states it in a failing case's own words, so no run, unit or publication moves.

## Coverage
- fill-orchestrator/completion: test

## Where it is seen
Kind: internal
Place: the failure output of `test/owner-fill-path.test.ts`, read by whoever triages it on a CI runner
Reason: nothing a person reaches changes; the case's assertions, the pages it reads and the slow list's green result stay as they are
1. A run of `scripts/plugin-sandbox-cgroup.sh bun test test/owner-fill-path.test.ts` on a machine that cannot confine a plugin now states `--- the product's own fill state ---` with `plugins cannot be isolated on this machine (…)` and the file and line the engine raised, where it said only `the run failed: no unit published`.
2. A green run of the same command states nothing new: the section is built only on the failure path.

## Blocking questions
None.

## Design and decisions
The product already writes the run's end — `end_message` on the run's vertex, read by `readFillEnd` and stated by
`/api/status` as `fill.message` and `fill.error` — and people pressing Fill read it there. The case's own failure text
read the run's detail endpoint instead, which carries a unit's refusal through `wait.completion` but nothing for a run
that planned no unit. Reading the product's status in the failure path costs one request on a path only a failing case
takes, adds no product code and changes no page.

The entry keeps `green-slow` with `cases: 1` and its committed runner timing 82.0 s, which the slow-list check holds
against `test/single-file-timings.json` (82 000 ms) within 100 ms.

## Acceptance evidence
- Reproduction of the reported state, under the CI's own confinement: `scripts/plugin-sandbox-cgroup.sh bun test
  test/owner-fill-path.test.ts` on box `alx3331-sandbox` (agent-linux-02, 4 vCPU, 8 GiB, bun 1.4.2) at 84f7ca34b —
  1 pass, 0 fail, four times: 171 s, 180 s, 186 s and 196 s of wall time, case times 158.8 s, 169.3 s, 174.2 s and
  182.7 s. The fill published `code.repository 1`, `code.directory 2`, `code.file 3` out of the linked repository.
- The red face of the same run, and its cause: with bun 1.4.5 (not the plugins' 1.4.2 pin) the first unit refuses with
  `the plugin is pinned to bun 1.4.2, and this madarch runs bun 1.4.5: build the plugin again for this interpreter, or
  run it under the madarch release that pins the one it names`, and the plan skips the rest — `disk:code.repository
  generation 1 failed`, `git:code.repository is skipped`, `the run failed: no unit published`, `code.repository counts 0`.
  With AppArmor restricting the private user namespaces the probe refuses before planning, and the run ends `failed`
  with no unit at all.
- `bun run check` in the box at the committed tree: exit 0 (tsc, architecture gates, slow-tests, quarantine; the SQL
  budget cases ran 10 pass, 0 fail).
- `bun run check:slow-tests` after the entry's edit: `71 listed, 614 measured files, no finding`.

## DONE WHEN
A failing `test/owner-fill-path.test.ts` states the product's own fill error with the words the engine raised, and the
slow-files entry carries the closed-sandbox measurement that shows the sandbox boundary is not what makes the case red.
