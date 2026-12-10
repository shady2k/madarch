# Work rules

Capability: work-rules

## Purpose

Let a product define the states and relationships of its work kinds and apply
them consistently to graph writes.

## Requirement: status-transitions — A kind declares which status changes are allowed

A status detail declares a text field, its permitted values and the directed
transitions between them. An item with a status can keep that value or follow a
declared transition. The writer refuses other changes before committing and
reports the declaration file and line, kind, requested transition and reason.
The graph's authenticated permissions, scope and revision checks apply.

### Scenario: transition-and-refusal

- Given: a work kind declared with a transition from draft to ready
- When: an author tries to move a draft directly to archived
- Then: the write is refused and the item remains in draft
### Scenario: allowed-transition

- Given: a draft and a declared transition to ready
- When: the author moves the draft to ready
- Then: the item is recorded in ready

## Requirement: work-links — Work links admit only valid structures

The manifest declares the kind at each end of a work link, its cardinality and
any shared behaviour. A hierarchy link permits one outgoing parent and
forbids cycles. A link with the acyclic behaviour forbids cycles. The writer
checks the standing links and the proposed links together.

### Scenario: second-parent-and-cycles

- Given: A already has B as its parent
- When: a write gives A a second parent or makes B a child of A
- Then: the change is refused and A retains its original parent
### Scenario: cyclic-batch

- Given: a manifest that declares an acyclic work relation
- When: a batch proposes a cycle in that relation
- Then: the batch is refused as a whole

## Requirement: refused-manifest — Invalid rules prevent manifest admission

The engine refuses a manifest that names an unknown optional transition
guard, effect or link behaviour. A finding names the declaration involved,
its source file and line, and the unknown name.

### Scenario: unknown-transition-hook

- Given: a manifest whose draft-to-ready transition names an unknown guard
- When: the catalogue is read for admission
- Then: the manifest is refused with the guard, kind, transition and location
