# Facts and the links between them are one generic picture

Change: madarch-47vw.18
Base: dd646130d668e7de8ea1b2a9a7b81634605445c9
Tasks: madarch-47vw.18
Kind: behavior

## Intent

A database's tables, a table's neighbours by foreign key and the pages that will draw them all need the same picture: entities with their own rows inside them and directed links between those rows and boxes. Today the app draws a picture only from the server's LikeC4, Mermaid and archify answers, which show no rows inside an entity and carry no link to a row. This change adds one generic section to the page mechanism — `entity-relations` — that the product's own templates bind like any other: the template names the paths to the entities, to their rows and to the links, and the app lays the picture out and draws it. Nothing about tables, columns, foreign keys or SQL is written into the section.

## Out of scope

The database, table and index page templates and their YAML bindings (madarch-47vw.19 and the integration after it); the facts the extractor publishes (madarch-47vw.17); the server's own diagram formats and the `/render/diagram` route; measuring text with a browser; drawing cardinalities, which the graph does not state; a second read mechanism or a raised query budget.

## Rationale

Decision 0036 (sections 6, 7 and 9) makes a page one GraphQL operation composed from the product's templates and drawn by generic components that take their section's data and parameters. `er: tables` and `er: links` are already accepted by the manifest but draw nothing: their meaning arrives by binding a section in a template, not by a second mechanism and not by a condition on a kind inside the engine. The block therefore reads only what the template asked, joins rows by their identity in one pass, and draws. ELK takes the layout and is loaded when a picture is first laid out, so the page's first load does not carry it; the app's own fit and zoom arithmetic (`diagram-zoom.ts`) is reused, and the picture fits both axes in one viewport with no inner scroll. The block states what it could not draw — a cut list, a row without an identity, a link whose end the answer does not hold — because a picture that silently shows less than the graph holds is a false page.

## Changes to requirements

- product-wiki/entity-relations (add): one generic section draws the entities a template names with the rows they hold and the directed links between them, states loading, empty and failed distinctly, counts what it could not draw, walks with the keyboard, and costs the same read at ten times the size; the entities' links keep their own identities, so an entity's loop and two constraints between the same ends are drawn. The complete requirement and its five scenarios are proposed in `capabilities/product-wiki.md`; the baseline holds no such requirement.

## Preserved contracts

- product-wiki/pages: a page is still one GraphQL operation composed from the product's templates, and no page carries data of its own (test)
- product-wiki/app: the app still names no product kind (test)
- product-wiki/internationalization: every reader-facing line stands in English and Russian (test)

## Coverage

- product-wiki/entity-relations: static, test, review
- product-wiki/pages: test
- product-wiki/app: test
- product-wiki/internationalization: test

## Where it is seen

Kind: internal
Place: the page mechanism's section registry (`src/page-contract/schema.ts`) and the wiki app's components
Reason: no page binds the block yet; the database, table and index templates that draw it land with madarch-47vw.19 and the integration after it, so nothing a reader reaches changes in this change.

1. A template of the neutral fixture names the section, and the page it opens draws the boxes, their rows and the links between them.

## Blocking questions

None.

## Design and decisions

The section's parameters are paths, because the block holds no vocabulary: `nodesPath` and `nodePath` reach the boxes' entities, `fieldsPath`, `fieldPath` and `fieldMarksPath` reach the rows inside a box, `edgesPath`, `nodeEdgesPath`, `fieldEdgesPath`, `edgeFromPath`, `edgeToPath`, `edgeLabelPath` and `edgeIdPath` reach the links (both ends may be a box or a row), and `morePath` names the page info beside each list. A link's ends are joined by identity, so a foreign key between two columns is drawn between those two rows of their tables once the template asks for the columns. A link row that names its edge (`edgeId`, which `related` answers) is one link: two constraints between the same two rows are two arrows, and the same link answered under both of its ends is one. A box's size follows its rows and its label's estimated width; ELK's layered left-to-right layout places the boxes; a link from a box to itself is a loop beside the row it starts at, returning to that very row, and links that would share a curve are drawn apart. The picture measures the arcs, their words and the arrowheads it draws, so the fit shows the loop beside the last box and never cuts it. The layout library is imported when a picture is first laid out, and the frame is the app's own viewport: the whole picture fitted on both axes, a drag that pans it, and buttons that scale it. A box's title and each row are links of their own carrying the entity's address, so one press opens one page and the address can be copied or opened in a tab.

What the read costs was measured on the neutral fixture: `related` states every entity's question once for the whole level, and the graph answers a connection under every box with one statement of that level, so a picture of twelve boxes costs the statements of a picture of two — the section's cases compare the two counts and refuse a read that grows with the picture. The block itself asks nothing and joins the answer by identity in one pass.

A page of `related` names the link it ends at, not only the entity it reaches: two constraints between one pair of entities are two rows to the same entity, so a cursor of the entity alone would place the second row before it and the next page would skip it. The cursor therefore carries the link's own id beside the order key and the node id, and the statement's order ends with that id too, so a reader of one row at a time is handed every link of the graph exactly once, in both directions and under every `orderBy`. Every page — the page past the last link included — states the connection's whole count, because the count is taken before the page is cut. A cursor written before the link was named holds the order key and the node id alone and pages on by the node id, so a reader part-way through a list is not refused at an upgrade; no other connection accepts the link's key in its cursor.

The app's own cases hand the section a placement of one row of boxes. ELK's bundled worker is not available under the test host (it is exported only where the loader gives it a CommonJS scope and no document), so the library's own placement is proven in the browser pass of madarch-47vw.19, not in `bun test`; what the app's cases hold is the drawing, the three states, what the picture counts and the keyboard.

## Acceptance evidence

Recorded at acceptance, against the named commit: `bun run check`, the wiki app's own `check` and `test`, the neutral-template case (`test/entity-relations-template.test.ts`) and the pages that bind the block (madarch-47vw.19).

## DONE WHEN

A template naming `entity-relations` composes one operation, the app draws the entities, their rows and their links from it, the three states are told apart, what the answer cannot draw is counted under the picture, the keyboard walks it, and a picture ten times larger draws every box it asked for at the read cost of the smaller one.
