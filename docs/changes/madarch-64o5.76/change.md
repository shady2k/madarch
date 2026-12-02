# Agent instructions from the product graph

Change: madarch-64o5.76
Base: 9c1fb05944573eb126abfc961dd385fd93affd1e
Tasks: madarch-64o5.76
Kind: behavior

## Intent

Product agents see changes to the rules in force after the team edits the
constitution, its links or its rules in the product graph.

## Out of scope

Changing the draft skeleton or adding kinds to the starter catalogue.

## Rationale

The starter catalogue binds `constitution-product` as the parent edge
and `linksTo` as the rule edge. Product catalogues can bind their own names.
Products seeded before this change can add the semantic bindings to
`madarch/catalog.yaml` and use their existing graph entities and links.
The maintained markers bound the generated text and the Claude import gives
both agents the same rules.

## Preserved contracts

- product-repository/draft: The initial skeleton and maintained-part markers remain byte for byte as specified.

## Coverage

- product-repository/draft: test
- product-repository/graph-agent-instructions: test

## Where it is seen

Kind: command
Place: the product repository's `AGENTS.md` and `CLAUDE.md`

1. Link a practice, a convention and a principle to the product's constitution.
2. Name them in `precedence` and confirm the file presents them in that order.
3. Edit a linked practice and confirm that both agents see its revised rule.
4. Retire the practice and confirm that both agents stop seeing its rule.
