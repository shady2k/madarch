# 0043. Separate fill ordering from required graph parents

Status: accepted for implementation
Date: 2026-12-10
Task: madarch-cwu3w (ALX-3470 design; ALX-3471 implementation; ALX-3472 question presentation)

## Context and problem

In ALX-3465 a live producer abstained, opened a question, and produced no parent vertices. Its dependent turn did not run, and the run card did not link to the question. Inspection confirmed that the live declaration actually makes the parent part of the dependent vertex's identity. Making the dependent run without a parent is not an engine fix. A separate engine defect is that the same refusal can stop a turn whose only dependency is conceptual ordering.

The planner in `src/plugin/fill-declarations.ts` currently mixes `derives-from`, `keyParents` and declared producer inputs when calculating prerequisites. Its selection and unavailable-input propagation also use that union. `src/fill/plugin-turns.ts` maps those predecessors to `after`; `afterSettled` already exists for refreshes. `src/fill/orchestrator.ts` distinguishes success-gated and settled dependencies, but `producerSucceeded` deliberately counts `empty` and `inapplicable` as successful work, not proof of a vertex. The graph writer in `src/graph/write.ts` checks the exact active parent of each vertex. The run reader in `src/knowledge/fill-runs.ts` already projects `wait` from `src/fill/wait-cause.ts`; the graph's agent journal already associates questions with the attempt that opened them.

## Decision drivers

- A conceptual predecessor's silence must not suppress otherwise valid work.
- A required key-edge role must still point to an actual active parent; opening a question does not supply one.
- The reader must be able to distinguish missing data, an actionable open question, and a failed turn without interpreting agent prose.
- Use the existing plan, graph writer, run projection and question surface. No catalogue change or special case for a catalogue kind.

## Considered options

- **One fail-fast prerequisite list:** simple but silently suppresses ordering-only dependents, and a successful empty producer still does not prove a parent.
- **Treat all predecessors as settled:** permits useful work, but would enqueue turns certain to fail when required parents are absent and would weaken explicit producer-read gates.
- **Order-only dependencies plus a graph-backed admission precondition for required parents:** reuses the two scheduler channels and retains the writer as the authority on exact identity. This costs a bounded existence check at admission, not a new planner or store.
- **Let the dependent invent a provisional parent in its own batch:** rejected by the owner; this bypasses producer ownership and fabricates an identity to satisfy a key.

## Decision

### Plan by dependency reason

- A `derives-from` declaration alone orders the predecessor before the dependent via `afterSettled`. Keep existing selective-fill expansion for configured conceptual predecessors and the existing topology/cycle check. If no producer is planned for a conceptual predecessor, there is nothing to wait for. A no-producer diagnostic can still describe that kind's own problem but must not refuse a valid dependent solely because of `derives-from`. Remove that success/availability propagation from the existing planner, not just from the final scheduling arrays.
- Required `keyParents` remain hard `after` dependencies. Carry the required-parent reason and target kind through the existing typed plan into admission, rather than reconstructing it from unit IDs. Retain `keyParents` selection and admission metadata even for graph-backed inputs that have no unit to wait for; do not invent a producer. This does not relax current manifest validation for a declared but misconfigured producer.
- Leave required and version-pinned plugin reads, optional plugin reads, refinement, and finalizing barriers on their existing contracts. A producer can have more than one reason to precede a dependent: the hard reason wins over order-only, and the key-parent availability check does not waive a separate success or version requirement. Preserve both edge classes in the existing dependency topology, but do not feed the order-only edges back into the hard scheduler list.

### Admit against the graph, not the publication count

1. Wait for the planned hard predecessors to settle before deciding that a required parent is missing. An order-only predecessor releases its dependent after settling, regardless of outcome, subject to independent gates and run cancellation.
2. For a required key-parent gate, use current active vertices of the declared parent kind in the same product and graph view available to that turn; ignore retired, foreign and out-of-scope vertices. Use the existing graph read path inside admission, as a bounded existence lookup per distinct required parent kind, not a per-vertex scan or a count from the producer's outcome. A `completed` producer (even with a positive published count) does not substitute for that lookup; a partial or unchanged result that leaves active parents can satisfy it.
3. A settled `abstained` or empty producer with an eligible parent already present does **not** block this key-parent gate. It makes no difference whether the parent was published in this generation, carried from a previous fill, or entered by a person. With no eligible parent, do not enqueue the dependent, even if a parent producer completed. A genuine failure/cancellation of a hard predecessor keeps the existing failure gate; do not relabel it as an unanswered question. Where several producers can supply the same kind, do not infer absence from one abstention before the others have settled; eligible output from another producer can satisfy the parent gate, but not an independent hard read of the abstaining producer.
4. Admission proves only availability by kind, not that every proposed child names the right parent. `REQUIRED_PARENT` still validates the exact active parent for each role at publication. A parent retired between admission and writing can therefore cause a publication refusal, not an invalid vertex. No new lock or freshness protocol is required for that window.

### Report the stop on the existing run surface

Keep the existing blocked transition (no job enqueued) and its diagnostic `blockedBecause`. Extend the existing wait-cause codec and `wait` projection for a missing required parent: carry a machine-readable reason, the declared parent kind, and the evaluated producer unit/generation when known, with its original outcome when available. Preserve existing causes and historical readers' fallback; do not backfill runs or change the global meaning of `producerSucceeded`.

Resolve links from the existing graph journal/question projection in ALX-3472. Associate a question by the causal producer's recorded run, unit and generation/attempt, not by the kind of the entity the question is about or by the latest run. If several abstaining producers are causal, only surface questions from those matched attempts. Do not invent a producer or question link when the evidence is unavailable. Use the existing question entity address and current question state. A still-open matched question allows the localized "waiting for your answer" message and direct link. Otherwise say the required parent is missing (or show the actual failure where that is the cause). An answered question does not rewrite the recorded stop or automatically restart the fill. Agent free text is displayed as authored, labeled as the agent's words.

## Consequences

The live schema still requires a parent for the dependent vertex. With no active parent, the improvement for that case is an honest stop and an actionable link, not parentless output. Changing that identity, introducing historical reconstruction, or changing the catalogue is outside this decision. The engine change can be reverted independently of the question listing; it requires no schema migration and creates no second run, journal, or graph writer. Existing historical records continue to show the evidence they actually contain.

## Constraints and acceptance checks

Self-reviewed against the live incident evidence and the current planner, admission, graph writer and run projection; no independent model review or runtime verification was performed for this ADR. Verify the implementation in the project box and at acceptance on the built product with a real input and deterministic outcomes, without a paid agent fill.

| Constraint | Executable check |
| --- | --- |
| C1. Conceptual ordering never becomes a success gate. | A selected predecessor settles first; the dependent runs after `abstained`, empty and failed outcomes. An absent producer has no ordering wait and does not make the dependent unproducible. Mixed-edge cycles stay rejected. |
| C2. Required parents are real active vertices; the graph writer is sole authority on identity. | With no eligible parent, the dependent is not enqueued after abstention or a successful empty result. Seed an active parent in an earlier fill or as a human fact; the same abstention now admits the dependent. A retired/out-of-scope parent does not. If both relations name the same kind, the required parent still gates. Submit an invalid exact parent and assert `REQUIRED_PARENT`. |
| C3. Existing input and failure semantics stay intact. | An independent required or version-pinned plugin read still blocks on its existing contract; a genuine hard predecessor failure remains distinguishable from missing parent data; a second eligible parent producer can satisfy the parent-only availability check. |
| C4. A stopped dependent identifies the question a reader can actually answer. | A run API and card fixture include the causal open question, another question from a different producer generation, and an answered question. Only the unresolved causal question is offered as the action. No match yields a localized missing-parent reason with no dead link. |
| C5. The engine rules come from the manifest, not the catalogue's entity names. | Exercise the same planner/admission cases under renamed fixture kinds with the same roles and outcomes. At review confirm zero catalogue changes, catalogue-kind literals in the new dependency logic, new writers, or parallel cause/question stores. |
