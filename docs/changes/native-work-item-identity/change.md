# Native work item identity

Change: native-work-item-identity
Base: d6c81d00be0f8e4f586f370b3d7d8ad036f9954b
Tasks: madarch-h8j25.2
Kind: behavior

## Intent

Complete the native work item identity defined by ADR 0044. Native tasks
receive a full random UID on creation and keep their identity, links and
original request when their title changes.

## Out of scope

Task-specific CLI, MCP and wiki features, queue and import, changes to
existing identities, and changes to the parent or dependency rules.

## Preserved contracts

None.

## Coverage

- native-task-identity/birth: test
- native-task-identity/rename: test

## Where it is seen

Kind: request
Place: Existing graph authoring request for a native task

1. Create two native tasks with the same title and inspect their UIDs.
2. Link one task to a parent and a dependency and change its title.
3. Read the renamed task by its original UID and inspect its links and request.
