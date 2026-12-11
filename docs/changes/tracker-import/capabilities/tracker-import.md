# A tracker export's declared mapping

Capability: tracker-import

## Purpose

Let a product state, in its own manifest, how a source tracker's export becomes entities of its graph, so the import
holds no mapping of its own and a second tracker needs a declaration rather than code.

## Requirement: declared-mapping — The manifest declares how a source export becomes entities

When the product's manifest declares a mapping, the manifest reader shall read its work kind, its external reference,
the source values of each field it fills and the edges its links become. If the declaration holds a key the reader does
not know, or names a kind, edge or field the manifest does not declare, then the read shall refuse it with the file and
the line. While a product declares only some kinds, the starter shall keep only the mappings whose kinds and edges it
holds.

### Scenario: read-declared-mapping

- Given: a product made from the starter catalogue
- When: its manifest is read
- Then: the beads mapping names kind native-task, the external reference with its system and identifier fields, the status, priority and issue-type values, and the four link types

### Scenario: refuse-unknown-mapping-key

- Given: a product whose beads mapping carries a key the reader does not know
- When: its manifest is read
- Then: the read refuses it with the manifest's file and the line of that key, and no smaller mapping stands in its place

### Scenario: partial-product-keeps-only-its-mapping

- Given: a product that declares no native task kind
- When: its manifest is written from the starter
- Then: it holds no mapping that would name a kind it does not declare

## Requirement: source-statuses — The work kind holds the source statuses and fields

The native work kind shall declare the deferred and tombstone statuses with their transitions; a tombstone shall count
as finished work and a deferral shall not, and the ready queue shall stay the open status. It shall declare the fields a
source record fills: description, labels, issue type, the closing instant and reason, the deferral instant and the
deletion instant and reason.

### Scenario: deferred-stays-out-of-the-queue

- Given: a work item in the deferred status
- When: the ready queue is read
- Then: the item is not in it

### Scenario: tombstone-satisfies

- Given: a work item in the tombstone status
- When: the declared workflow is read
- Then: tombstone is one of the statuses that satisfy the item, and deferred is not

## Requirement: source-identity — An external reference keeps the source identity

The external reference kind shall declare the source system, its identifier and the address, and be keyed by the system
and the identifier. The work kinds and the comment kind shall link to it through one declared edge, so a repeat import
finds the same entity by the same pair without a second table of correspondence.

### Scenario: reference-keyed-by-system-and-identifier

- Given: a work item imported from a source system
- When: its external reference is read
- Then: the reference is found by the source system and its identifier, and the work item and its comments link to it

## Quality requirements

- Performance: reading the mapping costs the manifest read the product's pages already make.
- Data: the reference's key is the two strings the source states; no second identifier is minted for it.

## Context

Tracker decision Q1.17 in `docs/vision/tracker-decisions-2026-11-08.md`; ADR 0044 for the work item's own identity.

## Coverage limits

The import command, its idempotency and its reconciliation are not covered here; they land in the following commit of
this change.
