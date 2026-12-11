# Work that names its labels and answers by its tracker identity

Capability: tracker-work

## Purpose

Let every work item recorded through the product tracker stand in the milestone and area its gates read, and let a
reader open it by the identifier its own tracker gave it, so a migrated backlog and the work recorded after it behave
the same.

## Requirement: named-labels — A recorded item carries the labels its gates read

When a work item is recorded, the tracker shall refuse an item that would carry no labels and would name no parent,
and shall lend the labels of the parent the item names. The refusal shall name the kind's declaration — its file and
the line of the status workflow that makes the item work. The labels of an item shall change through the tracker's own
label command, which adds and removes named labels in one write and leaves every other field as it stands.

### Scenario: refuse-an-unlabelled-root

- Given: a product whose work kind declares a labels field
- When: `madarch work create` is asked for an item with no labels and no parent
- Then: the command refuses with the kind's file and line and says which labels the item needs, and no item is recorded

### Scenario: inherit-the-parents-labels

- Given: an open work item that carries the labels of its milestone and its area
- When: a child item is recorded under it without labels
- Then: the child carries the same labels

### Scenario: change-labels-through-the-tracker

- Given: an open work item carrying two labels
- When: `madarch work label` adds one and removes another
- Then: the item carries exactly the remaining labels and the added one, in code-point order, and no other field changed

## Requirement: tracker-identity — A work item opens by the identity its own tracker gave it

Where the store holds a work item's external reference, a command that names one work item shall accept the external
identifier as it accepts the item's native id or a uid prefix, and shall act on the same item. An identifier that names
no item, or more than one, shall be refused as before.

### Scenario: open-an-imported-item-by-its-tracker-id

- Given: an item imported with an external reference naming `system: beads` and an identifier
- When: a reader shows the item by that identifier
- Then: the same card answers as for the item's uid

### Scenario: refuse-an-unknown-identity

- Given: a work item and an identifier the store does not hold
- When: a reader shows the item by that identifier
- Then: the command refuses it with the reason it gave before the external identifiers were read
