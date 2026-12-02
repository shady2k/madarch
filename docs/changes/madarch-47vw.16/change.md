# Reduce read latency on the populated wiki

Change: madarch-47vw.16
Base: 24326bcb82e867fac3edc86eb34440b83b1bb85a
Tasks: madarch-47vw.16
Kind: no-behavior

## Intent

Keep the populated wiki responsive when opening Home and Files, showing the Problems count or fill history, and opening an Archify diagram full screen.

## Out of scope

New page sections, diagram controls and graph write behavior.

## Rationale

GraphQL aggregates over the same kind, filter and language share the filtered rows in one read snapshot. Plain service queries leave the graph workers available for pages and diagrams. Diagram reads reuse the resolved root and retrieve the labels and relations needed to draw the picture.

A records page resolves the catalogue declaration and fields of its own kind. Connections, facets and counts share small membership sets inside the same read snapshot. Typed existence values and indexed retractions supply the candidates for active membership. The same temporal and source selection applies.

The run history bounds configuration, unit and completion reads to recorded candidates. A historical completion key is only a candidate. Current assertion selection still checks that the completion stands before the unit contributes to the count.

## Preserved contracts

- product-wiki/app: Home shows the same counts, charts and rankings, and the diagram keeps its node links.
- product-wiki/architecture: The diagram fits its full-screen frame in both color schemes.

## Coverage

- product-wiki/app: test
- product-wiki/architecture: test

## Where it is seen

Kind: request
Place: the wiki product's GraphQL and diagram endpoints

1. Open Home on a populated wiki and measure the `Page` GraphQL response.
2. Open Archify full screen on a populated directory and measure the diagram response, transfer size and overflow.
