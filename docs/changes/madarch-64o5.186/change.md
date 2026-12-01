# Keep Problems and repository pages responsive on a populated graph

Change: madarch-64o5.186
Base: 87a620e83854d91c770b714842332b6a5a1b37a3
Tasks: madarch-64o5.186, madarch-64o5.210
Kind: no-behavior

## Intent

The Problems list and its count must answer on a partially filled repository. An entity deep link gives readers
visible loading feedback until the wiki can draw its content from the graph.

## Rationale

Each assertion already holds its evidence attachments. The wiki reads those attachments directly. The code rules
read the file fields they use. Repository targets are sought by each distinct subject, so PostgreSQL does not compare
every repository edge to every assertion row. The evidence listing checks target availability and support in one
graph snapshot and reads assertion history when the target can produce a finding. The listing computes task fingerprints
when a stored task requires them. A reader can start a new walk if all previous readers abandoned the old one.
A disconnected client is recorded as a cancellation. A failure from the graph still reports its own cause.
The repository page uses the wiki's loading status while the frame and the entity operation are pending.

## Out of scope

- Changes to the Problems rules and the repository page template.

## Preserved contracts

- product-wiki/pages: the wiki keeps its problem rules, evidence, counts, and task links. Repository content uses its existing entity template and GraphQL operation.

## Coverage

- product-wiki/pages: test

## Where it is seen

Kind: request
Place: `GET /api/problems`, `GET /api/problems?count=1`, and a repository entity link

1. Open the repository deep link and wait for the repository title, facts, and file list.
2. Open Runs and Problems on the same graph. Compare the sidebar count with the full listing.
3. Request a graph page while Problems loads and confirm that the graph page can answer.
