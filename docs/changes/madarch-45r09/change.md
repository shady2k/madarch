# Reconcile the static database schema when source files change

Change: madarch-45r09
Base: 640f429cbbf02762e21a1555a682277ab20e7874
Tasks: madarch-45r09
Kind: no-behavior

## Intent

A database page describes static declarations in source code. SQL whose object key is assembled at runtime
falls outside that inventory. Once all pinned files and their static declarations have been read, the next
fill can retire facts about removed objects and complete deferred file retirements.

## Rationale

The architect's contract in ALX-3141 uses the parser's object keys and substitution locations to determine
coverage. If a substitution hides a field or relation of a static object, or the inventory or read is
incomplete, the result still reports partial coverage. A complete answer uses the existing reconciliation
and file-retirement barrier. The database page states its scope beside the schema diagram.

## Out of scope

The fix works within the existing fill protocol, store schema and retirement rules.

## Preserved contracts

- fill-orchestrator/attempt: incomplete coverage continues to record its cause and preserve prior facts where the current read cannot prove absence.
- fill-orchestrator/publish: complete coverage continues to reconcile within the producer's scope, and the existing retirement barrier checks dependencies before replaying confirmed groups.

## Coverage

- fill-orchestrator/attempt: test
- fill-orchestrator/publish: test

## Acceptance evidence

The schema path and unread-source tests exercise coverage and incremental retirement. The pin-rename
partial test exercises the barrier's protection for deferred groups. The database page binding test
checks the scope note, and the catalogue check validates its template.

## Where it is seen

Kind: request
Place: the database page and fill run history

1. Remove a static table declaration while keeping a runtime DDL template, then run a fill. The database
   page lists the remaining static tables, and the run history records completed schema coverage.
2. Open the database page. The scope note explains which declarations the schema covers.

## DONE WHEN

An incremental fill with runtime DDL templates retires removed static facts and finishes a confirmed
deferred file retirement. A repeated fill leaves the live facts in place. An incomplete inventory or read
preserves prior facts and reports its cause.
