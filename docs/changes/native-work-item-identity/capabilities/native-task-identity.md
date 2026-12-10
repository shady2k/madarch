# Native task identity

Capability: native-task-identity

## Purpose

Allow independent creation of native tasks and durable references to them.

## Requirement: birth — A native task receives its identity at creation

Creation assigns an opaque value drawn from 128 random bits and admits it with
the first assertions and provenance in one transaction. An occupied full UID
cannot update or revive an item. The writer retries allocation within a bound.

### Scenario: independent-creators

- Given: two authors use the same title at the same clock instant
- When: both create a native task
- Then: both tasks exist and have distinct full UIDs

### Scenario: exhausted-allocation

- Given: all allocation attempts name an occupied UID
- When: an author tries to create a native task
- Then: the writer refuses creation and preserves the existing item and provenance

## Requirement: rename — A new title preserves the task identity

An authorized title assertion keeps the task's UID, links and creating
operation. The words recorded on that operation are immutable. An invalid
or stale change publishes no assertions.

### Scenario: same-title

- Given: a native task has original words, a parent and a dependency
- When: its author gives it a title already used by another task
- Then: both tasks keep their identities and the renamed task keeps its links and original words
