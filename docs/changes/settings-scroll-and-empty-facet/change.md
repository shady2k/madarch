# A page scrolls nowhere for a control that can wrap, and a facet whose value is empty says so

Change: settings-scroll-and-empty-facet
Base: 0ef5e5b0ffbedbcb2d71c915d7240fcd501d290d
Tasks: madarch-vjfhi
Kind: behavior

## Intent

Two findings of the browser walk on the demo stand (`madarch-11bd49bf8`, `http://192.168.0.25:7823/`,
ALX-3394), split out of the P0 so they do not hold it (ALX-3404).

The product settings page scrolled sideways at a 1425 px window in Russian: the reader-role control holds
eleven role names on one row that could not wrap, so the row was 1176 px wide inside a 1018 px box, the
page's `main` reported `scrollWidth 1194` against `clientWidth 1054`, and the work area's own scrollport
reported `1242` against `1150` — a horizontal scrollbar though nothing was cut off. The control now wraps
its segments onto as many rows as the width needs, and the group's height grows to hold them, so the page
fits its column at every width and every segment stays readable.

An empty facet in «Файлы → Язык / Класс» was drawn as «(1 380)» — a count with nothing before it. The
language of a file and its class are not known for those 1 380 records, and the reader could not tell that
from the line. The empty value now carries a label of its own in both catalogues: «значение не указано
(1 380)» and «value not stated (1,380)».

## Out of scope

- Every other panel, table and control of the settings page: the change touches the one control that
  overflowed and the segmented choice's own rules, not the page's sections.
- The facet counts, their order and what a press of a facet asks the graph: only the words printed before a
  count change, and an empty value is still the `_eq: null` the graph already accepted.
- The segmented choices elsewhere — a diagram's toolbar, a file's head, the problems filter and the kit page —
  take the new wrapping rule as it stands: their own control heights still come through `--dg-seg-control`, and
  no template, query or declaration changes.

## Changes to requirements

- `product-wiki/reading-typography` gains one sentence — a control that offers a closed set of choices stands in
  one row where the row holds its choices and in further rows where it does not, each row at the group's own
  control height, so a page never widens for a control that can wrap — and its scenario
  `control-wraps-instead-of-widening-the-page`. The requirement already forbade an element overflowing the text
  area; the sentence says what that means for a control that can wrap, which the requirement did not name.
- `product-wiki/internationalization` gains one sentence — a line with an absent value to name, a facet's group
  whose value the graph does not hold, says so in the reader's language through the catalogue, never standing
  empty beside its count — and its scenario `an-empty-value-says-so`. The catalogue already owned every
  app-owned string; the facet's absent value stood outside what the requirement named.

Both sentences stand in this change's `capabilities/product-wiki.md`, and `## Coverage` names a check for each.

## Preserved contracts

- product-wiki/presentation: a facet still states each value the graph grouped by and how many records it would leave, and a press still narrows the where by that value — the empty group's press still asks for `_eq: null`.
- product-wiki/shell: the navigation, the trail, the top bar and the work area stay as they are; only the control that overflowed its card wraps, and the page's padding and measure do not move.

## Coverage

- product-wiki/reading-typography: test
- product-wiki/internationalization: test
- product-wiki/presentation: test
- product-wiki/shell: test

## Blocking questions

None.

## Design and decisions

The segmented choice is the kit's one control for a closed set of choices, and it lives in exactly one place
(`wiki/app/src/components/ui/segmented-choice.tsx`); the page naming eleven roles is a caller. The fix is
therefore in the control's own rules and not in the settings page: `.dg-seg-options` wraps instead of
holding one row, and its control height became a custom property (`--dg-seg-control`) so the two toolbars
that name a height of their own — a diagram's toolbar at `--control-page` and a file's head at
`--control-compact` — keep it. A segment's `min-height` is that height less the group's own padding and
border, so one row and three rows read the same.

The empty facet is named where the facet is drawn, not in the template: a template states a field and a
path, and what to call a missing value is a word of the interface. `formatValue` keeps returning nothing for
an absent value, because a table cell that holds no value must stay blank; the facet's own label is the one
place that has to say what the absence means.

## Where it is seen

Kind: screen
Place: The product settings page and the records table under «Файлы → Язык / Класс»
Mockup: docs/prototypes/madarch-vjfhi/settings-scroll-and-empty-facet.md

1. Open «Настройки продукта» in a 1425 px window in Russian: the page scrolls nowhere, and the reader-role control stands in two rows with every role readable.
2. Open «Файлы» and read its facets: the empty language group states «значение не указано (1 380)», in English «value not stated (1,380)».

## Acceptance evidence

Measured in headless Chromium on this machine against the demo stand `http://192.168.0.25:7823/`
(`madarch-11bd49bf8`) and against the build of this change served in front of the stand's API, a 1425 px
window in Russian: the settings page's `main` went from `scrollWidth 1194 / clientWidth 1054` to
`1054 / 1054`, its scrollport from `1242 / 1150` to `1150 / 1150`, and the reader-role control from one
row of 1176 px inside 1018 px to two rows of 56 px; at 1150, 900 and 390 px the page reports
`scrollWidth === clientWidth` too. The Files facets print «значение не указано (1 380)» in Russian and
«value not stated (1,380)» in English. `bun run check` is green, and
`bun test src/page.test.tsx src/styles/segmented-choice.test.ts src/i18n.test.ts` passes 76 cases in
`wiki/app`.

The review of ALX-3429 then found three things, fixed in the same branch (ALX-3428): a group whose key the answer
omits is no longer drawn as a pressed filter (`table.tsx`, `active !== undefined && active._eq === value`), the
label takes the shape the bars already use (`formatValue(...) || t('knowledge.tableFacetEmpty')`), and the
leftover `height: 100%` on a segment is gone — `auto` in the two toolbars that name a fixed `.ui-button` height,
which computed to the same height before and keeps a wrapped row from stretching a segment. Those three do not
move what the two measurements above read: the present words of the label and the group's height are unchanged.

Mutation on that branch: StrykerJS 9 over `table.tsx:400-411` against `bun test src/page.test.tsx` killed 17 of
22 mutants (77.27 %), 13 of the 14 on the change's own lines; the survivors are three cases of the facet press
that this change did not touch (filed as `madarch-wiki-facet-press-untested-2qqzm`) and one equivalent mutant
(`formatValue`'s kind argument, which no value reads differently). A bounded manual mutation of the eleven rules
of `index.css` this change writes or deletes was killed ten times; the survivor is restoring the deleted
narrow-width override, which the base rule already makes no difference for.

## DONE WHEN

At 1425 px the settings page's `main` reports `scrollWidth === clientWidth` (and its scrollport too) with
the role control wrapped and each segment at its control height, and the empty facet reads its label in
Russian and in English; `bun run check` and the touched `wiki/app` test files are green.
