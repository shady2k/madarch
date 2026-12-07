# One type scale and one alignment for the data screens

Change: madarch-47vw.48
Base: cc12725611e06d9e3c5a2067a127f818f5b8fee7
Tasks: madarch-47vw.48
Kind: no-behavior

## Intent

The database route read as a pile of sizes rather than as engineering documentation: an 18px cell stood beside a 12px
badge, a 26px section sentence beside a 14px one, and each control of a row took its own height. The screens now share
one scale, one row height and one baseline, as the designer's specification of ALX-3053 asks.

## Rationale

A data dictionary is read by scanning columns, keys and values; the eye needs one body size, one head size and one
rhythm per row. The specification was written against the rendered screens and is the accepted wording of this task.

## Out of scope

Data, the graph and the catalogue templates: the catalogues, the chips and the flat foreign keys belong to
`madarch-47vw.47`. No new section or field is drawn here.

## Preserved contracts

- product-wiki/views: every page keeps its sections, addresses and controls; only sizes, spacing and alignment change.
- product-wiki/internationalization: the file card's new words come from both locales.
- product-wiki/accessibility: a segmented choice keeps its accessible name; «Во весь экран» keeps `title` and
  `aria-label`.

## Coverage

- product-wiki/views: `wiki/app` unit tests, `bun run check` (type check and the UI-kit boundary), the wiki build.
- product-wiki/views: the browser walk of `test/database-page-binding.test.ts` with `MADARCH_WIKI_E2E=1` — the
  catalogue, database, table, column and index pages at 1320×750 and 390×844 in both schemes, with the measured sizes
  recorded in the task's report.

## Where it is seen

Kind: request
Place: the database route of the wiki, and every table and file card of the wiki.

1. Open a database page: the title is 26px, its section heads 17px, the diagram row one 32px height, «Во весь экран»
   an icon in the picture's corner.
2. Open a table: cells are 14px, the head 12.5px, each cell's text starts at its row's top on a 6px/10px rhythm.
3. Open a file: its text is a card with a 40px header, «Без переноса» only in the source view.

## Blocking questions

None.
