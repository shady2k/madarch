# The entity catalogue read in a master-detail layout: one heading, one sticky panel of filters, and the areas at the left

Change: madarch-47vw.52
Base: 9b9963c8a77fe7e9c963f153a89b41f7f9fab1ce
Tasks: madarch-47vw.52
Kind: behavior

## Intent
Slice 1 gave the entity catalogue every kind the product declares (503 on the stand) and filters that know the product
from the fill. The page still wore the layout it had for 120 kinds: the heading read the product's own name instead of the
page's, a right-hand contents list carried 126 stops over 28 areas and 106 subgroups, and the whole catalogue stood on one
long page of cards whose filter row overlapped that list. This change replaces the layout on the data the first slice
read: one localized heading with the way into the choice on its line, one sticky panel of filters across the width, and
below it the areas at the left with their own counts beside the kinds of the area at the right, as dense rows of name,
one line of description, records and state. «Все области» mounts no row until a search finds one or the reader opens an
area, so a search counts 503 kinds without drawing 503 cards, and the filter slice lives in the page's address, so a Back
or a reload returns to the same filters.

## Rationale
The owner's decision of 07.12.2026 on ALX-3059 and the Architect's verdict of the same day: the catalogue is read down
the page it is navigated by, and 28 areas with 106 subgroups are a list, not a table of contents. The Designer's
specification of the same day fixes the numbers the layout keeps (a 240 px list of areas, a 30 px area row at 13 px, a
40 px kind row, a 32 px panel of controls with an 8 px gap, the split at 1180 px, a phone's search on its own row below
640 px) and the words each control states; the page's heading and trail take the template's own words, because a page that
stands directly in the product is not an entity of it.

## Out of scope
- The catalogue's data, its index, the plan and the fill selection: slice 1 (ALX-3071) read them, and this change only
  lays them out.
- The left menu: `navigation()` and every consumer of it keep the compact list of the kinds the product holds.
- Any other page: the header's action slot renders nothing where no section offers an action, and `productCrumb` is stated
  by the catalogue's template alone.
- A new template language: the layout is a UI Kit component the page passes a panel, a list of groups and its content to.
- The dependency block the page keeps below the catalogue.

## Changes to requirements
- product-wiki/entity-catalogue: add the page's reading — one localized heading taken from the template with the product
  as the trail's first stop and the way into the choice on the heading's line, the absence of a right-hand contents list,
  one sticky panel of filters whose controls state the reader's choices, the master-detail layout of areas and kinds from
  1180 px, its phone form below that width, the counters computed over the matches rather than the rows the page mounts,
  and the filter slice kept in the address beside the selection.

## Preserved contracts
- product-wiki/pages: a header still states the page's title, its trail and its metadata, and a template page still opens at its own name; a page whose header names a field of the graph keeps reading it.
- product-wiki/internationalization: every word the page states comes from the product's declarations or the two message catalogues, and both catalogues carry every key.

## Coverage
- product-wiki/entity-catalogue: test, static, review
- product-wiki/pages: test
- product-wiki/internationalization: test

## Where it is seen

Kind: screen
Place: the entity catalogue page of a served product with the starter catalogue, at `/p/catalogue`, read in Chromium at 1440 and 390 px in both themes
Mockup: docs/prototypes/catalogue-master-detail.html

1. Open `/p/catalogue`: the trail reads the product then «Каталог сущностей», one heading stands, and «Выбрать для заполнения» stands at the end of its line.
2. Read the panel: a search field, «В продукте: Любое», «Заполнение: Любое», «Только с записями», the quiet line «Показано 503 вида из 503 вида · N записей» and «Сбросить», all on one line that wraps, 32 px high, with no label above a control.
3. Read the list at the left: «Все области (503)» and 28 areas with their own counts; press «Требования» and its subgroups and rows stand at the right, each row 40 px with its name, one line of description, its records and its state.
4. Search for a kind while «Все области» stands: the areas that hold a match open with it, and the line counts the matches while the list still counts every area.
5. Press «Только с записями», then «Сбросить»: the filters come back empty and the address carries neither, and a Back from another page returns to the same filters.
6. Narrow the window below 1180 px: the list of areas becomes the «Область» choice in the panel and the rows take the whole width; below 640 px the search takes a row of its own, and nothing scrolls sideways.

## Blocking questions
None.

## Design and decisions
The layout is `wiki/app/src/components/ui/master-detail.tsx`: it takes a line the page states above its filters, the panel,
the groups with their counts, the chosen group and its press, and the content the page draws. It knows no kind, address or
fill, and its own markup names none. The panel is the kit's `FilterBar` in a sticky wrapper of the page's scrolling area,
and the groups' measured height — wraps included — is what the sticky list stands under, measured by a `ResizeObserver`
into `--master-detail-panel`. The catalogue's own rows are the kit's `Table`; the areas of «Все области» are the kit's
`Disclosure`, whose rows are mounted only while it is open. A section offers a control for its page's heading line through
`wiki/app/src/components/ui/page-actions.tsx`: the header draws the slot only while an action is offered, and the section
draws the control into it (a portal), so the catalogue's button is the catalogue's own state and no page without an action
grows an empty part beside its title. The filter slice is written in the address by one writer
(`catalogueAddress` in `wiki/app/src/address.ts`), which keeps the selection mode and its kinds beside the filters; a
filter's press never edits the reader's own list of kinds. The stock body the previous engine shipped is adapted while it
is read (`upgradeLegacyCatalogueHeader`), so a product made before this change reads its own heading without its file being
rewritten; the starter template carries the same heading for a product made now.

## Acceptance evidence
- `wiki/app/src/components/command-pages.test.tsx` reads the page of a header and a catalogue section: one `h1` in the
  template's words, a trail of the product (linked to `/`) then the page, the choice at the end of the heading's line and
  never in the panel; the filter slice in the address beside `select` and `kinds`, «Сбросить» clearing it and keeping the
  chosen kinds, and a reload opening the page on the same filters; the areas and the kind rows walked with the arrow keys;
  «Все области» mounting no row while the line counts every match, and a search opening the areas that hold one; the kind
  rows in their areas with their state and fill; the absence of the right-hand contents. `wiki/app/src/components/ui/master-detail.test.tsx`
  reads the layout with groups that are not kinds and finds no kind, address or fill in its own markup.
  `wiki/app/src/styles/catalogue-layout.test.ts` holds the measured values: the sticky panel with its 8 px gap and 32 px
  controls, the 240 px list beside `minmax(0, 1fr)` 20 px apart at 1180 px, the 30 px/13 px area rows, the 40 px kind rows
  with their one-line description, and the phone's search on its own row below 640 px.
- `test/catalogue-template-upgrade.test.ts` reads the published starter template: its header states the page's own
  heading, asks the graph nothing and starts the trail at the product; the previous engine's body gains that header once,
  and a header its author changed keeps its query and its fields. The legacy product's page composes without the `home`
  read and answers its index read.
- `test/graphql-executor.test.ts` composes the starter catalogue page: no `s_header` root field stands in its operation,
  and the catalogue's kinds come from its own index read.
- `bun run check` (tsc, the architecture check, the UI check, the catalogue, workflow, quarantine and test checks) and the
  wiki app's `bun run check && bun test` pass on the task's branch.

## DONE WHEN
The entity catalogue of a served product opens with one localized heading, the product as its trail's first stop and the
way into the fill choice on that line; its filters stand in one sticky panel across the width with the reader's counters
beside them; the areas of the catalogue stand at the left from 1180 px and at the panel's own choice below it; the kinds
of an area are dense rows and «Все области» mounts none until a search or a press opens them; the filter slice returns
with a Back; and nothing of the page scrolls sideways at any width.
