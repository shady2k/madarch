# Keep freshly sealed fill generations visible

Change: madarch-47vw.10
Base: 4b400b5a468b0a3e1ebb174532b782a236b0e4ba
Tasks: madarch-47vw.10
Kind: no-behavior

## Intent

A fresh plugins-only fill can stop while planning a newly created child or
reading its sealed generation. The parent's split and the child's generation
must be visible together to the scheduler.

## Out of scope

Public and historical graph selectors, plugin partition sizing, and database
clock configuration.

## Rationale

The writer assigns `valid_from` from the transaction start and `recorded_at`
from the database wall clock. If the clock moves back, a subsequent statement
can see the assertion in PostgreSQL while both timestamp filters still treat it
as future. Internal fill control reads use transaction visibility and recorded
sequence for the start of an assertion. They continue to apply its validity end
and the context's recorded sequence bounds. Explicit as-of selectors and
ordinary graph reads retain their time predicates.

The same selection covers unit planning and joins, operation admission, the
active run of a chain and progression of the run journal's sequence. It orders
current values from competing sources by recorded sequence. The diagnostics
report the same eligibility checks used to select the value. The graph writer
checks control endpoints of immediate fill links with the same selector. The
active link of a chain is selected in one indexed statement.

## Preserved contracts

- fill-orchestrator/split: the child's exact generation and the parent's checkpoint share one transaction.
- fill-orchestrator/join: the scheduler checks the state of each generation the parent sealed.
- fill-orchestrator/publish: operation admission still requires a running run and unit under the existing fence.

## Coverage

- fill-orchestrator/split: static, test
- fill-orchestrator/join: static, test
- fill-orchestrator/publish: static, test

## Where it is seen

Kind: command
Place: `bun test test/fill-split-blocked.test.ts test/assertion-read-batch.test.ts test/operation-preflight-batch.test.ts test/fill-poll-snapshot.test.ts`

1. Move the PostgreSQL read clock behind a fresh child's creation before recording its plan and sealing it.
2. Record the child's creation and plan with the clock ahead, then seal the child after the write clock returns. Read the exact generation from a fresh snapshot.
3. Check that validity ends, recorded sequence fences and explicit as-of times still govern selection.
4. Seal a generation and publish an operation in later transactions after their control endpoints were written with the clock ahead.
5. Read the active run of a fourteen-run chain within the existing eight-statement budget.
