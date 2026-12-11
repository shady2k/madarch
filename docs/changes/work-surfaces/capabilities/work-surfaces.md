# Work tracker surfaces

Capability: work-surfaces

## Purpose

Let people and agents read and advance a product's work through the same graph.

## Requirement: commands — The CLI operates on product work

A command accepts a full work identity or an unambiguous prefix. Creation
records the original request verbatim and attaches the requested work links
atomically. Status changes and reservations obey the graph's work rules.

### Scenario: advance-a-dependency

- Given: a work item has a prerequisite in the product's graph
- When: a person claims and closes the prerequisite
- Then: the dependent item becomes ready and its request stays unchanged

### Scenario: refuse-ambiguous-reference

- Given: more than one retained identity shares a prefix
- When: a command is given the shared prefix
- Then: the command refuses the request and names the candidates

## Requirement: pages — The wiki shows product work

The kind's catalogue page lists its work with the status and the priority
written as the value set's own words. The item page shows the original request
verbatim, the declared fields, the links and the comments. Neither page writes.

### Scenario: read-work

- Given: a work item has a request, a prerequisite and a comment
- When: a reader opens its item page
- Then: the page shows the words the person wrote, the fields read from them, the links and the comments
