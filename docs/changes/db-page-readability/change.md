# A database page reads as engineering documentation: its proof behind a press, its navigation a trail

Change: db-page-readability
Base: dd646130d668e7de8ea1b2a9a7b81634605445c9
Tasks: madarch-47vw.19
Kind: behavior

## Intent
The wiki's first screen must carry what a reader came for, and the graph's machinery must stand behind a press. This
change builds the shared half of Iteration 1's database route (ALX-2609, flow C of ALX-2610): the page a reader reaches
reads as documentation, and the templates that draw the database, table and index pages hold no placeholder query.

- The header names the page and its kind; where the page's statement comes from stands behind a press as the reader's
  third layer, exactly as the graph stated it — the line names a file or a plugin as readily as a revision, so it is never
  cut to a hash it does not hold. The trail never names one place twice: a stop whose word the page's own title states is
  the title itself, a checkout whose files stand under a folder of its own name reads once, and two ancestors of one word
  are one place — the nearer stop states it, so the database route reads its repository once.
- The details block states each field's value first, and who stated it and where it rests opens on a press.
- A relation list groups by the catalogue's words in the direction they were read: two edges of one meaning are one
  heading, and one entity is one row and one link. A relation the catalogue gave no words is grouped by its own key, so
  two wordless relations never become one heading. The list draws no empty header row, and a pager only when a page stands
  before or after this one. A section that pages through its connection pages through the graph's edges: one row per edge
  and the pager's count is their count, because a page of edges cannot be collapsed by entity without two pages carrying
  the same link — the whole answer is still read as one entity, one row, one link.
- The body is the answer of the address in front: a page that just moved shows its shapes while its answer walks, never
  the page the reader left, unless the server cannot be reached and the frame keeps the last page dimmed. A reload belongs
  to that address, so a change notice that lands mid-navigation never re-asks the page the reader left; a refusal belongs
  to the address it was asked for, and says nothing on the page in front.
- The fifteen `__typename`-only queries of the starter page templates are gone. A section that holds nothing yet states
  the sentence its reader sees (`emptyText`) instead, and the template validator refuses a query that asks only a type
  name — an alias of it too, and an inline fragment wrapping one — while `__typename` beside a real selection stays a
  genuine ask. The query-free form stands only for a component that draws the sentence it was given without an answer;
  a section of any other component that asks nothing is refused instead of standing empty.
- The page-template kind declares `nav: loop`: the sidebar's groups do not list it, and the Catalogue still does.

## Rationale
The owner's decision of 2026-12-03 (Iteration 1, ALX-2609): no patch over the old templates, a reader's page built right
the first time on the one universal mechanism, and no graph debugger on the first screen — proofs, raw dumps and
forty-character revisions belong to a secondary layer behind a click. The parent task names the same invariants: clickable
breadcrumbs without a doubled repository, loaders that keep the old page from flickering, no empty table headers, no
pagination over one or three rows, and the page templates gone from «Как устроено» while the Catalogue keeps them.

## Out of scope
- Binding the database, table and index templates to the extraction and the ER block (flows A and B): their PRs land
  separately, and the integration is a tracked step after both, in ALX-2614.
- The reusable entity-relation block and its layout (flow B) and the foreign-key, DDL and migration facts of `db-schema`
  (flow A). This change touches neither.
- The database, table and index page templates beyond removing their placeholder queries: their sections are rewritten
  where the facts and the ER block are bound.

## Changes to requirements
- product-wiki/views: the starter set declares `nav: loop` on `page.template` too, so the sidebar's groups do not list the
  page templates, and the Catalogue still lists them as the product's kinds.

## Preserved contracts
- product-wiki/shell: the sidebar, the trail and the page's own title are unchanged, and a stop that names a page is still a link; one place reads once — a repeated address, a repeated word, and a stop whose word the title states are read once — and two places of one word keep the nearer stop.
- product-wiki/overview: the home page, its lead and its groups are unchanged.
- product-wiki/reading-typography: the kit's tokens, measure and reading rules are unchanged; the two new presses use the kit's own Disclosure and typography, so no appearance is drawn outside the kit.
- wiki/documents: a product's template files are read the same way and a finding still names its file and line; the reader gains one refusal and one honest form, and no template that reads today is refused.

## Coverage
- product-wiki/views: test
- product-wiki/shell: test
- product-wiki/overview: test
- product-wiki/reading-typography: test
- wiki/documents: test

## Where it is seen

Kind: screen
Place: a served product's wiki, at a database's page, a table's page, an index's page and any entity page
Mockup: docs/prototypes/readable-database-page.html

1. A reader opens a table's page: the trail walks the kind, the repository and the folders as links, with a repository
   the folders repeat named once, and the title stands alone under it; a database named after its repository reads that
   word once, and the table's two same-named ancestors read once, the nearer one linked.
2. Under the title, a press reads «Откуда это известно» and opens the provenance line as the graph stated it; nothing
   forty characters long stands in the page's face, and no word of the line is cut into a hash it does not hold.
3. The details block lists each field's value first; a press on «Откуда это известно» beside a value opens who stated it
   and the file and line it rests on.
4. The relations below the page are grouped by one heading per relation and direction, each entity linked once, with no
   empty header cell above them, and no pager while the list fits one page.
5. A reader presses a relation and, while the next page's answer walks, the column shows the page's shapes instead of the
   page they left; pressing back while the server cannot be reached keeps the last page, dimmed and dated.
6. In a starter product, the sidebar's groups list no «Шаблоны страниц», and the Catalogue's page lists them still.

## Blocking questions
None.

## Design and decisions
The page's presentation stays the app's, not a template's: `header`, `details` and `relations` are the components the page
contract already names, and each keeps drawing only what its section answered. A proof line is a `Disclosure` of the kit
(the third layer the owner asked for), and it holds the answer's own text: `origin` is any proven entity's label, and cutting
hexadecimal-looking runs of it turned a migration's name into a shorter, wrong one (ALX-2621, finding 7).

The trail is built where it was built — `crumbsOf` from the template's `chainPath`, `trail` and the kind — and gains one
rule: one word is one stop, read from the page's title towards the kind, so the nearer stop states the place a reader can
tell from the next. A database is named after its repository and a table's chain names both, so the database's page reads
the word once with its repository linked in the page's summary, and the table's page keeps the database it walks up to.
The middle stop a code page joins out of the repository and its folders drops a folder that repeats the directory's name.

The relation list groups by the answer's own words and direction, which is what a reader reads, and dedupes the entity at
the other end by its id: two edges of one meaning are one heading with one link per entity. A relation whose words the
catalogue does not carry is grouped by its own key, because an empty heading is no heading to group by. When the section
pages through its connection, the page it holds is a page of edges: the rows are those edges and the pager counts them, so
no link stands on two pages while its count is edges.

The app draws the loaded page only when its answer stands for the address in front (`loaded.address === path`), so a
press shows the page's shapes while its own operation walks; a lost connection is the frame's calm state and keeps the
last page dimmed. The request counter already dropped late answers, and stays.

The template reader accepts a section that states no query only for a component that draws the `emptyText` it was given
without an answer (`text` and `file-text`, each declared beside its own parameters) — a relation list of no rows is no
relation, so that form is refused rather than left standing empty. The validator reports a query that asks only
`__typename` — an alias, a nested selection of it, an inline fragment wrapping it — read as a selection set the composer
would wrap in an operation, and a product's starter templates are held to the same rule from the query's AST.

## Acceptance evidence
Green in the box `alx2609-ui` (mac-mini, 2 vCPU / 4 GiB, bun 1.4.2) on this change, and re-read here at its commit:
`bun run check` (tsc, the architecture check with 494 findings all listed, the UI-kit check 0, the catalogue, the
workflows, the test rules, `check:quarantine` and `check:slow-tests`: 68 listed, 575 measured files, no finding — its
single-file evidence for `test/template-placeholder-query.test.ts` stands in `.github/workflows/single-file-timings.json`);
the wiki app's own `bun run check` (0 violations) and `bun test` (305 cases in 46 files); `test/page-contract.test.ts` (21
cases), `test/template-placeholder-query.test.ts` (6), `test/restored-record-templates.test.ts` (6) and the database
template, schema-path, catalogue-diagram and kind-fact files (16 cases together). `test/server-templates.test.ts` keeps one
failure, `a reduced manifest keeps query failures on their page and in Problems`, which fails at this change's base
`aa092b91b` too and is not this change's.

## DONE WHEN
A reader of a served product's page sees the page's title, facts and relations first, the provenance and each value's
proof behind a press with no forty-character revision in the page's face, one link per entity under one heading per
relation, no empty header cell or lone-page pager, the page's shapes instead of the page they left while an answer walks,
and no «Шаблоны страниц» among the sidebar's kinds though the Catalogue still lists them. The starter templates hold no
`__typename`-only query, and the template validator refuses one.
