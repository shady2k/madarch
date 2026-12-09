# Graph fill MCP

Capability: graph-fill-mcp

## Purpose

A fill agent discovers graph inputs, publishes supported facts and reports the
coverage reached within the authority of one attempt.

## Requirement: publication — A fill publishes cited facts through bounded commands

A fill shall discover only the commands granted to its unit. Entity rows shall
cite exact immutable content and may include non-key relations with a minimum
of at least one on the entity's side when those relations are granted by the
plan. The entity and its required relations shall publish in the same
transaction with the graph's declared cardinality enforced. Ordinary
relations shall use the relation command. Stage retractions within the
attempt and apply them only on effective complete coverage.

### Scenario: required-relations
- Given: a new entity with mandatory relations on its outgoing and incoming sides, existing other endpoints and an admitted immutable citation
- When: the agent publishes the entity with both granted relations
- Then: the graph commits all three facts in one operation and the row acknowledges publication after commit

### Scenario: wrong-digest
- Given: a pinned source read with an admitted evidence base
- When: the agent replaces its digest in the submitted citation
- Then: the row is rejected and the agent can correct the citation for the same entity

### Scenario: interrupted-reconcile
- Given: a reconcile attempt holding a retraction against its own retained fact
- When: the attempt ends partial or loses authority
- Then: the retained fact survives and any published facts remain readable

## Requirement: questions — A fill can ask a concrete question on a visible entity

The authorized question command shall accept plain text of 1–1024 UTF-8 bytes
for a visible active entity, deduplicate by canonical target and normalized
text, preserve a standing human answer and admit at most ten new questions
per attempt.

### Scenario: repeated-question
- Given: a human answered a question about a visible entity
- When: a fill asks the same question with normalized whitespace
- Then: the command returns the standing question identity and preserves the human answer

## Requirement: acceptance-bounds — A fill applies its operator's unit and retry bounds

The CLI and queued fill shall use the same orchestrator settings for the unit
bound and number of retries. A fill that hits its unit bound shall report the
remaining work, and a failing unit with zero retries shall have one attempt.

### Scenario: bounded-run
- Given: a fill with several planned units and a bound of one
- When: the operator runs the fill with zero retries
- Then: the fill plans at most one unit and any failure of that unit has one attempt
