# A tracker export's declared mapping

Change: tracker-import
Base: 1541d91f1
Tasks: madarch-h8j25.6
Kind: behavior

## Intent

Moving a tracker's export into the product graph needs the catalogue to say how a source record becomes an entity:
which work kind it becomes, which external reference keeps its source identity, what each source status and priority is
called in the graph, which fields the record fills and which edges its links become. Declared once in the manifest, the
import reads it; written as constants, a second tracker would need code. This change lands that declaration and the
reader that refuses a key it does not know, so the import itself has one place to read its mapping from.

## Out of scope

The `madarch work import-beads` command and its reconciliation report, and the test that walks a copy of a real export:
they are the remaining part of madarch-h8j25.6 and land in a following commit of this change.

## Changes to requirements

Adds capability `tracker-import` (docs/changes/tracker-import/capabilities/tracker-import.md).

## Preserved contracts

None.

## Coverage

- tracker-import/declared-mapping: test
- tracker-import/source-statuses: test
- tracker-import/source-identity: test

## Blocking questions

None.

## Design and decisions

The mapping is read by `src/product/manifest/kinds.ts` with the file and line of every finding, as the semantic bindings
are; no mapping constant lives in the engine (tracker decision Q1.17). The external reference is keyed by the source
system and its identifier, so a repeat run names the same entity and no second table of correspondence exists.

The implementation brief in ALX-3658 supersedes the proposal's tombstone and test-data scenarios. Both tombstone
and deferred work stay outside the ready queue and neither satisfies a prerequisite. The import command reconciles
committed graph records against the file, and the repository test uses a synthetic export. The ALX-3541 cutover owns
the reconciliation of the operational export.

## Where it is seen

Kind: internal
Place: madarch/catalog.yaml, the manifest the product reads
Reason: the change declares a manifest block and the reader that refuses an unknown key; a person reaches it through
  the import command that the following commit of this change lands.

1. Declare a mapping key the catalogue does not know and read the product's manifest: the read refuses it with its file and line.
