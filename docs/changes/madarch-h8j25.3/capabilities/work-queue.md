# Work queue

Capability: work-queue

## Purpose

Let a responsible person take eligible work in priority order and hold its
subtree exclusively while it is underway.

## Requirement: priority — Ready work follows its effective priority

A feature sets the baseline priority for its descendants. A blocker inherits
urgency transitively from unfinished work it blocks. Ready work is ordered by
effective priority, then queue position. Equal priority permits parallel work.

### Scenario: inherited-urgency

- Given: a low-priority task blocks a task in a high-priority feature
- When: a person reads the queue
- Then: the blocker appears at the feature's priority and the blocked task is absent

## Requirement: reservation — A take and a release are atomic

A take rechecks readiness under the graph write lock and has one holder for the
whole subtree. A release uses the reservation's identity. It frees the recorded
members and returns work still in progress to open through the workflow.

### Scenario: concurrent-take

- Given: two PostgreSQL connections and one ready task with a child
- When: both connections try to take the task
- Then: one takes the subtree and the other receives a reservation conflict

## Requirement: override — The product owner can record an exception to queue order

The server refuses lower-priority work while suitable higher-priority work is
free. Only a product owner with a stated reason can waive that order.

### Scenario: owner-exception

- Given: two ready tasks with different priorities
- When: the product owner takes the lower-priority task with a reason
- Then: the reservation records the holder, the root, and the reason
