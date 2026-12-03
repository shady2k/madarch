# The database pages keep the graph's own record behind a press of its own, after the page says what it shows

Change: madarch-47vw.20
Base: 6d7f549cdeb7a9658248641721bf5a15d465f597
Tasks: madarch-47vw.20
Kind: no-behavior

## Intent

ALX-2609, Iteration 1's database route (madarch-47vw.19, .20): the three reference pages of the route — database, table and index — read as engineering documentation on their first screen and keep the graph's own record one press away, under a label of its own, after what the page says first. The page contract learns only how a page is composed; no requirement the wiki already states moves.

- **A template may change how an inherited section is drawn instead of restating it.** A template that extends another may name a section by its `id` alone — no `component`, no `query`, no `params` — to change `title`, `roles` or `collapsed`. The engine copies the inherited query and nothing else, so a page that states a field cleanly does not drift from the query that reads it, and the change names no kind of its own (decision 0036, amended 2026-12-03).
- **The database, table and index pages put the graph's dump behind that press.** `details`, `outgoing` and `backlinks` — the inherited dump with every declared field, each value's opinion, and the raw relation lists — state `collapsed: true` and stand after the page's own sections: the database's field summary and its schema picture before it, the table's columns, keys and indexes before it, the index's definition before it. The dump carries a visible label of its own — «Graph record» in English, «Запись графа» in Russian — never the summary's `Details`.
- **A press is a title.** A section that states `collapsed: true` without a `title` is refused with its file and line, and so is the change that collapses it: the app drew such a section open, so the press would have been the only thing hiding it.
- **A root template cannot change a section it does not hold.** A template without `extends` that states `- { id: details, collapsed: true }` used to parse, and the resolver silently skipped the record because it walks only the chain below the first template: the section disappeared and the template check passed. The record is now refused with its file and line.
- **The template check asks by the sections a template resolves, not by its own.** An intermediate template that only collapses an inherited section no longer needs to be a page of its own: whether the tied kind reaches a page of its own is decided by the sections it resolves after inheritance, so a chain of three templates publishes without a missing-ID error.
- **A section keeps the file and line its query was written in.** After a template changes how a section is drawn, a refusal that names a field the inherited query reads points at the template that writes the query, never at the descendant's file with the base's line.
- **A relation list whose constraint names no relation no longer puts a heading over rows that name none.** The list's own title stands; a named group keeps its term.

Everything the reader could reach before is reachable still: nothing is deleted from a page, and the dump's fields, opinions and relations open on one press. The pages keep the ER views, the listings, the breadcrumbs and the addresses they had.

## Out of scope

The graph reads that fill these pages (`madarch-47vw.17`, `.18`), the ER block itself (`madarch-47vw.12`, `.13`), the page-contract requirement text in `docs/system/capabilities/product-wiki.md` (no requirement moves here), the stand's deployment, and the owner's browser acceptance of the iteration.

## Rationale

Iteration 1's decision (ALX-2609, 2026-12-03) asks for three layers on the database route: what the page says in the reader's words, the evidence behind a press, and the raw dump below it — and forbids a first screen where a 40-character SHA or a second `Details` stands over the page. Before this change the three pages drew the inherited `details` beside their own summary and repeated the table, column and index lists the page already draws, so the reader met the same thing twice and could not tell the page from its evidence.

The change is a composition: the page contract gains one way of stating an inherited section, and the three templates use it. Every requirement the wiki states about pages, presentation and views still holds — a kind's declaration still chooses its card, its history shape, its views, its listing and its place, and the engine still names no kind. What moves is where the graph's own record stands and what its press is called: the page's first screen, the reader's first layer, is the page's own account, and the record opens from one title of its own.

`collapsed` is read by the app as the page's second layer for every reader and every role; the resolver, the schema and the template check keep what they promised for a template that extends another (decision 0036: one page mechanism over GraphQL, sections stated once).

## Preserved contracts

- product-wiki/presentation: a kind's declaration still chooses its card and its history page, and the engine still names no kind; the change recomposes three shipped templates and the contract's schema, and the page still states the entity's fields in the reader's words before the graph's record.
- product-wiki/views: the views, the listing and the places a kind gets still follow its declaration, including `er: tables` on `code.database` and `er: links` on `code.table`; the ER blocks of the three pages are untouched.

## Coverage

- product-wiki/presentation: test
- product-wiki/views: test

## Where it is seen

Kind: screen
Place: the database, table and index pages of a product's wiki — `code.database`, `code.table` and `code.index` pages, in English and Russian
Mockup: docs/changes/madarch-47vw.20/layers.html

1. Open a database page: the field summary and the schema picture with every table's columns come first, then the clickable table list and the migrations line.
2. Below them stands a closed press titled «Graph record» (Russian: «Запись графа»), not `Details`; press it and the graph's own record opens — every declared field, each value's opinion and the raw relation lists.
3. Open a table page: the field summary, the local ER picture, the columns and index tables and the keys stand first, and the graph's own record follows under its one press.
4. Open an index page: its definition — the table it serves, its ordered columns, uniqueness and condition — comes first, and the graph's record press stands below it, not above.
5. Read the same three pages with the chrome in Russian: the press reads «Запись графа» and the page's own headings keep their Russian words.

## Blocking questions

None.

## DONE WHEN

- A template that extends another may change `title`, `roles` or `collapsed` of an inherited section by naming its `id` alone, and the page draws the inherited query unchanged.
- The database, table and index pages state their own sections first and the graph's record, with its relation lists, behind one press labelled «Graph record»/«Запись графа» after them.
- A `collapsed: true` section or section change without a title is refused with its file and line, and a root template that changes a section it does not hold is refused with its file and line.
- A chain of three templates whose intermediate one only collapses an inherited section publishes without a missing-ID error, and a refusal about an inherited query names the file and line that write the query.
- The focused suites of the page contract, the database page binding, the server templates and the app's page read the three pages in both languages, see one heading where the dump stands and read its fields after the press opens.
