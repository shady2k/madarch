# One diagram shell for every diagram, and the ERD drawn as Mermaid

Change: madarch-47vw.37
Base: c4ffe172974e3e664f965120e7de27cfbca44561
Tasks: madarch-47vw.37
Kind: behavior

## Intent

A reader of the wiki gets the same diagram frame on every page that draws one: the renderer choice, «На весь экран» and
the loading, empty and failed states are one shell (`wiki/app/src/components/diagram-shell.tsx`), so a diagram kind
added later cannot lose them. The database and table pages draw their ERD through that shell with the two engines their
projection supports — archify's own page, and Mermaid's `erDiagram` text the server writes from the same
`erdOf(...)` projection — and a press on a Mermaid table box walks to that table's page. The embedded archify page keeps
one geometry while its viewer chrome probes the stage rail, so the height message it posts no longer starts the
`602px ↔ 608px` loop that made the ER diagram shake on `1320×750`.

## Out of scope

The real stand is verified by the coordinator after the merge; this change is checked on the box fixture product, not on
a real filled store. LikeC4 is not offered for an ERD: the server has no LikeC4 projection of one section's relation
list, and the shell's engine list is where it will join. No custom SVG renderer is introduced and no live agent fill is
run.

## Rationale

The renderer choice, the full-screen dialog and the three states were copied into each diagram component, and the
previous ERD work kept a second copy of the frame beside the neighbourhood picture's. One component now holds them:
`DiagramShell` takes the engines a view can draw, keeps the reader's choice in `localStorage` and falls back to the
view's first engine when the saved one is not in that view's list — so choosing LikeC4 for a neighbourhood picture no
longer decides how an ERD is drawn, and the choice is not lost either.

The server answers `format=mermaid` for a projected section with the same `erdOf(...)` projection the archify page
draws: the tables, their columns with types and PK/FK/UK keys, one relationship per foreign key with the cardinals the
projection knows, and the page of every table as the box's own token, which is how Mermaid's `erDiagram` (which has no
`click` statement) can still open a table. Text the ER grammar cannot hold — a quoted label, a type with spaces — is
written in the grammar's own form, with the exact words kept beside the row.

The shaking came from the embed page measuring its own `.container` bottom and handing that height to the wiki. Archify's
viewer chrome toggles `data-nav-stage-rail` while it probes, and the compact spacing that rule applies changed that
bottom by six pixels; the wiki's answer resized the frame, which made the frame probe again. The embed page now fixes
`body` and `.cards` geometry independently of the rail inside the same compact viewport query, so a probe cannot move the
number it measures, and the full-screen dialog draws the page at its own height instead of the compact fixed height.

## Preserved contracts

- product-wiki/views: test — the ER view still reads its entities from the kind's declaration, draws the same tables, columns and foreign keys from the same projection, and the empty ERD still states that the graph holds no table there.
- product-wiki/architecture: test — the Architecture diagrams keep LikeC4, Mermaid, archify and «На весь экран» through the same shell, and a press on a node still walks to the element's page.

## Coverage

- product-wiki/diagram-shell: test
- product-wiki/views: test
- product-wiki/architecture: test

## Where it is seen

Kind: screen
Place: the diagram section of a database and a table page, and the Architecture views' diagram on an element page
Mockup: docs/prototypes/madarch-47vw.37/diagram-shell.md

1. Open the Databases page and then a table page. The diagram's frame shows the renderer control and «На весь экран».
2. Switch the diagram between archify and Mermaid; a Mermaid table box opens the table's page.
3. Press «На весь экран», read the picture, and press Escape to return.
4. Leave the ER diagram open at 1320×750: the frame stops changing height and no error appears.
5. Open a model element's page: its diagram still offers LikeC4, Mermaid and archify.

## Blocking questions

None.

## DONE WHEN

- Both the neighbourhood diagram and the projected ERD draw the renderer control and «На весь экран» from one shell
  component, and a test proves both kinds render them.
- A saved engine choice that a view does not support falls back to that view's first engine without discarding the
  reader's choice.
- `GET /render/diagram?format=mermaid&section=…` answers the projected ERD as Mermaid `erDiagram` text with the same
  columns, keys, foreign-key cardinals and constraints as the archify page, an empty projection answers the empty state,
  and the table pages link from the boxes.
- The ERD's loading, empty and failed states, including «Повторить», are the shell's, and a refusal is stated as a
  failure rather than as an empty picture.
- In Chromium on the fixture product at 1320×750 and 1440×900, the ER diagram settles within four seconds with no
  further `style` mutation on `.diagram-container` and no repeated height message, and it switches between archify and
  Mermaid.
