# A fill run is planned within the press's own unit bound, and zero attempts means one

Change: madarch-huq3.2
Base: 6c44f0b818664d9cefdb94b4cfedd615c8c49553
Tasks: madarch-huq3.2
Kind: behavior

## Intent

The live acceptance of ADR 0042 could not run: `POST /api/fill` took no bound on
the units a run plans and no count of the attempts a generation gets, and the
orchestrator's defaults (two retries, no unit bound) stood for every press. A
run that was meant to read three units with no retry could read the product's
whole plan and repeat a failing generation, so no slice of the ADR could be
accepted with reproducible numbers, and a smaller run could not be told apart
from a whole one.

After this change a person, a script or an acceptance run names the run's own
bounds: `maxUnits` is the most units the run plans across every stage, and
`retries` is the attempts one generation of a unit gets. A plan that stops at
the bound records what it left out and the run ends `completed_partial` with a
reason naming the bound; with zero attempts a failing generation ends the run
instead of meeting the producer again. `madarch fill` takes the same two
options, and `/api/status` and the run's record state the bounds a run applied.
Nothing changes for a press that names neither.

## Out of scope

- The wiki panel's form fields for the two bounds: the API and the CLI take them
  in this change; the panel keeps pressing what it presses today.
- The values of `DEFAULT_ORCHESTRATOR_LIMITS` (`src/fill/orchestrator.ts`): a
  press that names no bound still gets two attempts and no unit bound.
- What one unit does, and how a stage plans its units: this change takes a
  prefix of the plan, it does not change what the plan names.

## Changes to requirements

- fill-orchestrator/bound (new): a press may name the most units the run plans
  every stage together and the attempts one generation gets; the run takes the
  plan's prefix up to the unit bound, records the bound, the planned units and
  the left-out ones, and ends `completed_partial` with a reason naming the bound
  when it left any unit out; a stage's plan past the bound opens no unit and
  reads none of its inputs; absent bounds leave the plan as the stages name it;
  zero attempts gives a failing generation exactly one and ends the run; a value
  the run cannot honour is refused by the field's name. The complete proposed
  capability file is beside this record.

## Preserved contracts

- fill-orchestrator/plan: a run still plans from the declared stages, reuses a published generation whose cache key did not move, and reports a stage that found nothing; with no unit bound it plans every unit the stages name, as before.
- fill-orchestrator/join: a bounded run joins its split children and settles by the same steps; the unit bound only decides which units it plans.
- fill-orchestrator/publish: a bounded run publishes each generation exactly once, as before.
- fill-orchestrator/cancel: a bounded run pauses and stops by the same steps, and its end still says what it published.
- fill-queue/enqueue: the run's job still carries the press from the api role to the fill role; the two bounds ride in that job beside the token cap, and the unit queue's own `retries: 0` and the run job's single claim retry are unchanged.

## Coverage

- fill-orchestrator/bound: test
- fill-orchestrator/plan: test
- fill-orchestrator/join: test
- fill-orchestrator/publish: test
- fill-orchestrator/cancel: test
- fill-queue/enqueue: test

## Where it is seen

Kind: request
Place: `POST /api/fill`, and `madarch fill` with its `--max-units` and `--retries` options

1. An acceptance run presses the fill of a product with `{ "maxUnits": 3, "retries": 0 }`: the run plans no more than three units, its record and `/api/status` state `maxUnits` three and `retries` zero, and a plan of more than three units ends the run partial with a reason naming the bound.
2. A person runs `madarch fill --max-units 3 --retries 0`: the run is the same bounded run, and `madarch fill --max-units 0` is refused before execution, naming the option and what it takes.
3. A person presses the fill without either field: the run plans its stages as before and retries a failing generation as before.

## Blocking questions

None.

## Design and decisions

The bounds are one set of limits and no second list: `OrchestratorLimits` holds
`maxUnits` (absent: no bound) and the `retries` it already held, and a press's
values reach it through `startFill` → the run's job → `runFill` →
`FillRunRequest.limits`, where the service builds the run's orchestrator over
those limits. The plan takes a prefix in the stages' own order: a stage's plan is
still asked, so the units it would have named are counted as left out, and only
the prefix is recorded — inputs, cache keys and settlements are read for the
taken units alone. The bound, the planned count and the left-out count are the
run's own `system.run` assertions, so `/api/status`, a run's page and the run's
end read them from the record rather than from the process that planned. A
settlement reads them under the run's own lock and, when any unit was left out,
advances the run to `completed_partial` with the bound in its reason. A
re-planning of a stage the first planning already counted leaves nothing out a
second time: the record states the run's numbers, never a sum of epochs.

## Acceptance evidence

- `bun run check` green in box `alx3204-bounds` on 2026-12-08: `tsc --noEmit`, the
  architecture gate, the UI, catalogue and
  workflow checks, `check:slow-tests`, `check:quarantine`, `check:tests` and
  `check:sql-budget` (`test/sql-budget.test.ts`, `test/sql-budget-source.test.ts`:
  10 pass, 0 fail — the planning, turn-read, capture, publication and source budgets
  keep their numbers).
- `test/fill-orchestrator.test.ts`: the five cases of the bounds group pass; the file's
  remaining failures are the ones the branch's baseline has (14 of 98 cases, measured on
  the same box with the baseline alone).
- `test/fill-selection.test.ts` (5 new refusal cases) and
  `test/fill-agent-options.test.ts` (12 pass) cover the press and the command line.
- The end-to-end acceptance of ADR 0042 (`ALX-3204`) is the later live run this change
  unblocks; it is not evidence this change itself can produce.

## DONE WHEN

A press of `POST /api/fill` with `{ maxUnits: 2, retries: 0 }` plans two units of
a four-unit plan, records `max_units: 2`, `planned_units: 2`, `left_out_units: 2`
on the run, ends `completed_partial` with a reason naming the bound, and its
status states `limits: { maxUnits: 2, retries: 0 }`; a stage that raises under
`retries: 0` is executed once and the run ends `failed`; a press without either
field behaves as it did before.
