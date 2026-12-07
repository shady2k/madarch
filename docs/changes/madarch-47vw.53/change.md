# The trigger page has its own template, the table links to it, and archify's control bar clears the tables at 390 px

Change: madarch-47vw.53
Base: fc77f7195659f0ab1f15b9636ed847334b32292f
Tasks: madarch-47vw.53
Kind: no-behavior

## Intent

The owner's browser acceptance of the database slice (2026-12-07) found two presentation defects that the
triggers change (`madarch-47vw.49`) and the ER diagram left behind:

- The «Триггеры» section of a table page writes a trigger's name as plain text, so a reader cannot follow the
  declaration that the section quotes; and the trigger's own page is drawn by the generic entity template, whose
  details name the trigger's fields in English (`Timing`, `Function name`, `Body unavailable`) and show no source.
- Inside the ER diagram's frame the archify control bar wraps into two or three rows at 390 px and covers the bottom
  row of table cards there.

The table's trigger row now links to the trigger's page, the trigger has its own page template with both locales'
labels and the source statement it stands on, and the frame docks the control bar under the drawing on a narrow
screen, so the bar covers nothing. A row that carries its own address costs two fields more than a plain one, and
the table page stands at the operation budget, so the «Триггеры» list pages at five rows — as the table's other
relation lists do.

## Rationale

A section that quotes a declaration is the place a reader decides to read that declaration: a name that is not a
link hides the page that already exists for it. A kind's page reads in the reader's language, and its definition is
the statement the extractor pinned, so the page draws the same sections a table and an index draw rather than the
fallback list of field names. Archify reserves room for its bar only above 720 px, and the frame asked for a bar
that wraps: a phone cannot keep the bar in one row, so a bar left in the picture's own box grows upward over the
cards. The frame therefore puts the bar after the picture in the drawing's own column below that width — the
picture takes the height the bar leaves, and the bar stands whole inside the frame.

## Out of scope

- Reading a trigger's function body: `body_unavailable` still tells why the body cannot be stated.
- Filling, the graph and `db-schema`: the trigger facts, their source and their edges are unchanged.
- The desktop and full-screen look of the ER diagram, and every other diagram view.

## Preserved contracts

- product-wiki/views: the page still chooses what it draws from the entity's kind; the trigger template is bound through the catalogue's `records`, and the table's trigger section keeps its columns, its honest empty state and its source link.
- product-wiki/internationalization: every new label arrives in both message catalogues and in the template's own `en`/`ru` text, and a missing label still falls back rather than printing a key.
- product-wiki/catalog: the catalogue still declares the trigger kind and its fields; no kind or field is added.

## Coverage

- product-wiki/views: test, static
- product-wiki/internationalization: test
- product-wiki/catalog: static

## Where it is seen

Kind: screen
Place: the «Триггеры» section of a database table page, the trigger's own page, and the ER diagram frame at 390 px.
Mockup: docs/prototypes/madarch-47vw.53/trigger-page.md

1. Open a table that carries a trigger; read the «Триггеры» section and press the trigger's name: its page opens.
2. Read the trigger page in both languages: the table it stands on, when it fires, its events, its function with
   the reason a body is unavailable, and the definition's source statement.
3. Open a trigger whose source cannot be read: the definition says so instead of showing an empty card.
4. Narrow the window to 390×844 in both schemes and open the database's ER diagram: the control bar stands under
   the picture, inside the frame, and covers no table card.

## Blocking questions

None.
