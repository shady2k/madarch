# A plugin turn runs only where the kind leaves it a field, and a refused answer is not retried

Change: glossary-doc-term-claim
Base: fc77f7195659f0ab1f15b9636ed847334b32292f
Tasks: madarch-glossary-doc-term-undeclared-field-i9n0a
Kind: no-behavior

## Intent
The first live fill of a draft product stopped on `glossary:doc.term` with `operation refused: … the kind "doc.term"
declares no field "definition"; its fields are name`, and the orchestrator ran the same deterministic refusal four
times, 54 seconds of retries on a wall no attempt can pass. The cause is a contract disagreement, not a transient
failure: the starter catalogue's `doc.term` binds every field of the kind to the agent (a person authors the terms),
while the bundled glossary plugin claims the kind with `fields: "*"`. The seed installs every bundled plugin's files,
so the glossary stands beside a kind whose fields are never its own; the fill planned its turn anyway, the host narrowed
the turn's allowed fields to the kind's key alone, and the plugin wrote the `definition` its own contract declares.

This change keeps the requirements and repairs the two behaviours that let the wall stand: the fill plans no turn for a
deterministic claim that names no field of a kind that declares fields, and a refusal a declaration makes of an answer
(an undeclared kind, field, edge end or key, a duplicate, a malformed answer) fails the unit at once, with the refusal's
own code, instead of spending the run's retries. A transient raise keeps spending a retry, exactly as the attempt
requirement says; the refusal is a different cause with its own name.

## Rationale
The engine already holds the rule the seed did not apply: a field the manifest binds to the agent is the agent's alone,
and `planManifestFill` takes those fields out of a plugin's blanket claim — which for `doc.term` leaves the claim with no
field at all. The planner then completed the claim with the kind's natural key, so the turn ran with one field the plugin
never writes and every answer was refused. No retry can change a declaration, so the retry budget was spent on nothing; the
fill's own bound-prevention rule (a bound is not retried) is the precedent this change follows for a contract refusal.

## Out of scope
- Changing which plugins a starter product installs. The bundled glossary's files stand in every starter product, and this
  change leaves that as it is; the extracted-glossary template keeps its bound `doc.term` and its glossary turn.
- The starter catalogue's `doc.term` itself: its fields stay the agent's, so a person's glossary terms remain
  agent-authored in the plain starter.
- Any refusal raised outside a plugin's declaration — a graph write the store refuses, a lost lease, a bound — and the
  retry policy for each.

## Preserved contracts
- fill-orchestrator/attempt: test, mutation
- fill-orchestrator/plan: test, mutation
- product-repository/contract: test

## Coverage
- fill-orchestrator/attempt: test, mutation
- fill-orchestrator/plan: test, mutation
- product-repository/contract: test

## Where it is seen

Kind: internal
Place: a fill run's journal on its own page
Reason: the plan and the retry decision are the engine's; nothing a person opens changes, the fill simply finishes
  instead of repeating a turn its declaration refuses.
1. A person presses Fill on the starter product whose `doc.term` the agent authors, and the product's journal names no
   `glossary:doc.term` turn at all: the kind's fields are the agent's.
2. On a product whose glossary does claim the kind, the journal shows one failed turn naming the refusal's code, never the
   same turn repeated four times.

## Blocking questions
None.

## Design and decisions
- `src/plugin/fill-declarations.ts`: an expanded output records the fields its declaration itself claims. A deterministic
  claim on a kind that declares fields, whose claim names none of them, is no turn: it is dropped before units, coverage
  and reads are derived. An edge-only output whose companion vertex turn is dropped goes with it, so no unit names a
  dependency the plan does not hold. The same rule governs the claim's reads: a walled claim reads nothing, so its inputs
  are no prerequisites of the fill. `planManifestFill` counts such a claim as covering no kind, so a plugins-only press
  leaves the kind out instead of refusing it as unnamed.
- `src/plugin/results.ts`: `CONTRACT_REFUSAL_CODES` names the refusal codes a declaration makes of an answer,
  `ContractRefusal` carries one as its `cause`, and `contractRefusalOf` decides the refusal a failed turn ends with: the
  host's own cause when the host stated it (`malformed-result`), the kept code beside a flattened `extract-failed`, and
  nothing for any other ending — a process that exited keeps its own code and its retry.
- `src/fill/plugin-turns.ts`: the turn keeps the code of a refusal its own declaration made of an operation the plugin
  applied; the plugin's answer comes back flattened as `extract-failed`, and the kept code ends the turn with a
  `ContractRefusal`. The plugin SDK is not edited, so no closure hash and no release approval moves.
- `src/fill/orchestrator.ts` and `src/fill/fsm.ts`: a `contract` throw fails the generation at once under the new
  `contract-refused` cause, written to the journal with the refusal's code, and no retry is spent.

## Acceptance evidence
`bun run check` in a box (tsc, the architecture check, the UI check, the catalog, workflow and quarantine checks) is clean;
`bun test test/starter-plugin-fields.test.ts test/plugin-protocol.test.ts` is green, and the new orchestrator case (one
attempt, no `unit-retried` event, the refusal's code in the journal) passes in `test/fill-orchestrator.test.ts`. The
suites a box cannot run to the end (real plugin processes, git-driven drafts, the served wiki) report the same failures
on the unmodified base commit as on this change, measured side by side in the same box.

## DONE WHEN
A starter product whose `doc.term` binds every field to the agent plans no glossary turn for it, the extracted-glossary
template still plans its glossary turn, and a unit whose declaration refuses its answer fails once with that refusal's
code instead of being retried.
