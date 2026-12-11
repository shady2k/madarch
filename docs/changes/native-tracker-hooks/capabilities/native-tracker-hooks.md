# Repository gates use the product's work tracker

Capability: native-tracker-hooks

## Purpose

Keep commit links, backlog rules and work evidence tied to the product's live tracker.

## Requirement: task-links — A native task can authorize a commit

A task carries its milestone and area labels. Commit links and the repository
gates read current work from the product. Until M2, an unresolved legacy
trailer can be resolved through the existing beads export with a warning.

### Scenario: commit-with-native-task

- Given: the connected product holds an open task with the required labels
- When: a contributor commits documentation with that task's short identifier
- Then: the backlog and commit-link gates accept it using the product store

## Requirement: claim — A claim verifies each prerequisite

Ordinary claims require satisfied prerequisites. The repository adapter may
name an open prerequisite after it verifies the integration and the accepted
stage when necessary. The reservation remains exclusive, and all other
prerequisites still apply.

### Scenario: allow-a-verified-prerequisite

- Given: a task depends on work the adapter verified at a revision in the checkout
- When: the adapter requests the task and names the verified prerequisite
- Then: the store reserves the task exclusively and keeps the prerequisite link
