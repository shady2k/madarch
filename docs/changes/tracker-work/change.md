# Work items that name their labels and answer by the identity their tracker gave them

Change: tracker-work
Base: 4d8fece58
Tasks: madarch-h8j25.6
Kind: behavior

## Intent

A work item recorded through `madarch work` must carry the labels the product's gates read — its milestone and its
area — and a reader must be able to open it by the identifier its own tracker gave it. Today `madarch work create`
records an item with no labels when none are given, which leaves it outside every milestone and area rule, and the
only way to change labels is a whole authored edit that a product without a permitted fill refuses. The same reader
cannot open an item by the beads id the archive and the old documents use, though the store keeps that id as the
item's external reference.

## Out of scope

Which labels a product treats as milestones and which as areas. The catalogue declares label values; the roles stay
the gate's own lists (`.shady2k/config.json`), so the CLI enforces that labels are present and inherited, not their
role. The reconciliation of the operational export stays with ALX-3541.

## Changes to requirements

Adds capability `tracker-work` (docs/changes/tracker-work/capabilities/tracker-work.md).

## Preserved contracts

None.

## Coverage

- tracker-work/named-labels: test
- tracker-work/tracker-identity: test

## Blocking questions

None.

## Design and decisions

The rule lives in `changeWork` (`src/graph/work-commands.ts`), the one authorized write path every surface uses, so a
second caller cannot record an item the gates cannot place. A parent lends its own labels when the command names none;
an item that would stand without any is refused with the kind's status workflow location (its file and line), which is
the declaration that made the item work.

Labels move through `madarch work label <id> --add … --remove …`, the same transaction as `status`: the action reads
the item's labels field, computes the next list in code-point order and writes it as one authored edit. It is not the
authored `entity update`, which a product without a permitted fill refuses, and it is not a second write path.

A reference that is neither a native work id nor a uid prefix is looked up among the work items' external references
(the list the store already publishes in its details view), and the command then acts on the native uid. The lookup
lives in the CLI boundary (`src/product/work-cli.ts`) because it is a reading of addresses a person has, not a rule of
the graph.

## Where it is seen
Kind: command
Place: `madarch work create`, `madarch work label`, `madarch work show|status|comment|close`

1. Create an item with no labels and no parent: the command refuses, naming the kind's declaration and what to pass.
2. Create an item under a parent: the new item carries the parent's labels.
3. Add and remove a label on an item, then read the item: the labels changed and nothing else did.
4. Show an imported item by the beads id its own tracker gave it, and by its uid: the same card.
