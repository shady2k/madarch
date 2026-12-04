# The database list and documentation pages read as documentation, not as the graph's working record

Change: madarch-47vw.23
Base: 408cec3cd1a0f4f3908fe29389fd19cc25ed72fa
Tasks: madarch-47vw.23
Kind: no-behavior

## Intent

The package approved on 2026-12-04 in ALX-2784 covers Iteration 1's database route (ALX-2609). The Databases list shows each database's name, whole-database table and index totals, and DBMS when a source states it. The database page presents one facts grid, a schema diagram and a linked table list with a sticky header. The table and index pages expose the pinned statement through the Definition section. Each detail page links to the agent journal below its content.

The page contract adds four options that any kind can use in its templates.

- **A page states the sections it does not draw.** A template may name inherited sections by id in `excludeSections`, and the page it composes holds neither them nor their queries. The database, table and index pages use it to leave out `details`, `outgoing` and `backlinks` — the dump of every declared field with each value's opinion, and the raw relation lists that repeat what the page already says in the reader's words.
- **A page says where its journal link stands.** `journal-link: top | bottom | none` places the page's one way into the entity's journal; the top stays the default, so every page that does not ask keeps the link it has, and the database route puts it below its own content while the journal's address itself changes not at all.
- **A facts grid reads its dispute marks below an alias.** When a section reads the entity under a field of its own operation (`entity.name`, `entity.migrations`) the disputed field names arrive at `entity.contested`; `contestedPath` names that place, and the grid marks the same rows it marked before.
- **A table column states an amount of a nested list, a fact no source states, and a header that stays.** A column may total a nested connection (`total` with the field to add up and the list's declared whole count) and states a localised sentence when the row holds nothing (`unspecified`); a section may hold the standard table's header in the view of the region that scrolls the page (`stickyHeader`). A list the page cut draws a dash rather than a smaller total, so no amount is silently short.

The GraphQL `Entity.relationCountAggregate` field counts distinct visible targets reached through two ownership steps. A single
aggregate covers all parents at the same level for each step pair in the request's read-only snapshot. The database list
and database facts use it for indexes along `code.table-database` → `code.index-table`. The existing `related.totalCount`
supplies table totals. The Databases list requests 20 rows per cursor page so the complete operation fits the existing
admission limits at 200 nodes per selected index count and parent.

The «Databases» list is the kind's own catalogue template (`catalogue: [code.database]`), so the catalogue, not the app, says what its listing states: the manifest's `listing` trait and its "plain table of names and places" stand as the requirement states them, and a kind whose template states columns states those, as any template already states the columns of every list it draws.

## Out of scope

- The upstream Archify ERD, the ER sections of the three pages and the index's diagram exclusion (PR A, `madarch-47vw.21`), and the static gates over diagrams, placeholders and section components (PR B, `madarch-47vw.22`).
- A producer for the database management system: no graph kind states one, and PR C owns catalog and presentation, so the row says it is not stated. The producer field is the next task's.
- Existing-product template upgrades. Published pre-A and A templates open with their existing bindings and the established ERD adaptation. A separate Git change and manifest publication will update eligible stock templates.
- The order kinds stand in within a sidebar subgroup: the four storage kinds keep the manifest's order, which is their files' order, and a declared order is a kind-declaration field the manifest reader does not hold yet.
- The stand's rebuild, the PNG acceptance and the owner's visual verdict (stage 13, ALX-2790), and the demo product's own declaration, which states `src` until it is rebuilt.

## Rationale

The owner's screenshots of the accepted stand showed one grid of details split in two with its index count drifting away from the table above it, a migration line that said what no source described, «Журнал агента» above the title of every page, and — under the database's own sections — the graph's record, «Ведёт к» and «Ссылаются» with bare presses beside them. The page's first screen is the reader's, and the record a mechanism keeps for itself is not documentation of the database.

Every mechanic is generic: `excludeSections` names sections, `journal-link` places the page's one link, `contestedPath` and `total` and `unspecified` and `stickyHeader` are parameters of components three other kinds already use, and the listing is a template. Nothing branches on `code.*` in the app, and the graph's storage, keys and addresses are untouched: the same entities, the same ids, the same routes — only what a reader meets on them moved.

## Preserved contracts

- product-wiki/presentation: a kind's declaration still chooses its card, its history page and its place; the engine still names no kind. The named evidence and the definition block keep their sections on all three pages, and the journal stays one press away.
- product-wiki/views: `er: tables` on `code.database` and `er: links` on `code.table` stand as they were; the database and table ER sections are the ones PR A owns, and the index keeps no diagram because an index is a structure over columns.

## Coverage

- product-wiki/presentation: test
- product-wiki/views: test

## Where it is seen

Kind: screen
Place: the «Databases» list of a product's wiki and its database, table and index pages, in English and Russian
Mockup: docs/changes/madarch-47vw.23/readability.html

1. Open the Databases list from the sidebar to see each database's name, table and index totals, and DBMS.
2. Open the database: one grid states the name, the repository, the whole database's tables and indexes; no migration line stands when no source describes them, and the tables list keeps its header in view while the page scrolls.
3. Read the same page to its end: no «Graph record», no «Leads to», no «Linked from», and no untitled press; the «Agent journal» press stands below the content and opens the journal as before.
4. Open a table and then an index: the definition block and the columns, keys and indexes stand as documentation, and the same raw sections are absent.
5. Read the three pages with the chrome in Russian: the same sections, headings and link placements in Russian words.

## Blocking questions

None.

## DONE WHEN

- A template that names inherited sections in `excludeSections` composes without them, a name the inherited page does not hold is refused with its file, and the database, table and index pages leave `details`, `outgoing` and `backlinks` out.
- A template that states `journal-link: bottom` draws the page's journal link after its sections, `top` keeps the default, and `none` draws none.
- The database's page states one facts grid whose index amount is the whole database's, hides a migration state no source described, and keeps its dispute marks while reading the entity below an alias.
- A table column totals a nested list, draws a dash when the list was cut, states a localised sentence when a row holds nothing, and a section holds the header in view.
- The databases list states each database's name and whole-database table and index totals and a localised not-stated DBMS. Its operation is admitted against the published schema. The two-page check returns 20 and 1 rows with one index aggregate and equal numbers of SQL reads per page.
- A composed operation keeps each section's fields separate when its response keys overlap another valid section id. Compatible repeated fields merge their selections and preserve the single-field answer shape.
- A fresh product opens the published database list binding. Products on pre-A and A bindings still open and render ERD, and opening a product preserves custom YAML bytes.
