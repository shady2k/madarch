# Every declared kind in the entity catalogue, with filters that know the product from the fill

Change: madarch-47vw.51
Base: e6a60768a06ab4f65d0e8667e4ac4acdbc71d687
Tasks: madarch-47vw.51
Kind: behavior

## Intent
The owner opened the entity catalogue on the stand (07.12.2026, ALX-3059) and saw 120 kinds where the product declares
503: the catalogue read the frame's navigation, which keeps only the kinds the product holds, and it read the server's
fill plan as the gate of its own list. This change gives the catalogue its own compact index of the product's published
declarations — every declared kind, including the ones with no records and the ones declared with `template-policy:
none` — read in the page's operation with one batched count, while the left menu keeps the compact list it has. A row
tells whether the product holds the kind (taken, with a policy other than `none`, at any record count) or whether the
kind is available to connect (no page, no activation). The product filter and the fill selection become separate: only
the kinds the product holds reach the plan or the selection, and a plan that fails no longer empties the page.

## Rationale
The owner's decision of 07.12.2026 on ALX-3059 and the Architect's verdict of the same day: the catalogue is data the
product declares, not the frame's menu; `taken` alone does not say a kind is in the product, because a kind the product
takes with `template-policy: none` (it declares a graph contract) is still only available to connect
(`src/graph/manifest-publication.ts:307-320`). The numbers on the page come from the declarations — the starter
catalogue declares 503 kinds, 120 with a policy of `page` or `member` and 383 with `none` — and are never written into
the template.

## Out of scope
- The catalogue page's layout: the master-detail list of areas, the sticky filter bar, the single H1 and the removal of
  the right-hand contents are ALX-3059's second slice, and this change leaves the layout as it stands.
- The left menu: `navigation()` and every consumer of it keep the compact list of the kinds the product holds.
- The existing `allCatalogueEntity` connection, its 200-row pages and the catalogue entity pages: unchanged.
- Any way to activate a kind declared with `template-policy: none` from the catalogue.

## Changes to requirements
- product-wiki/entity-catalogue: add. The catalogue page lists every declared kind from the product's published
  declarations in its own operation, its rows in code point order within each group and its groups in the manifest's
  order, states each row's words, area, subgroup, records and whether the product holds it, tells a kind available to
  connect from a kind in the product, keeps its filters and its fill selection separate, and serves a product whose
  stored template is the previous engine's stock body by adapting that published body on the way out.
- product-wiki/catalog: replace the last paragraph of the requirement and the `catalogue-only-kind` scenario. A kind
  declared with `template-policy: none` still shows no page and no template, and the entity catalogue now lists it as a
  kind a person may connect, where before the catalogue kept only the kinds the wiki showed.

## Preserved contracts
- product-wiki/pages: a kind's catalogue entry remains the page a row links to, and a kind with a policy of `page` or `member` keeps its entry and its templates.
- product-wiki/internationalization: every string a row and the filters state comes from the product's declarations or the two message catalogues, and both catalogues carry every key.

## Coverage
- product-wiki/entity-catalogue: test, static, review
- product-wiki/catalog: test
- product-wiki/pages: test
- product-wiki/internationalization: test

## Where it is seen

Kind: screen
Place: the entity catalogue page of a served product with the starter catalogue, at `/p/catalogue`, read in Chromium at 1440 and 390 px
Mockup: docs/changes/madarch-64o5.124/catalogue-1440-light.png

1. Open `/p/catalogue`: the page states how many kinds stand in view against the whole catalogue, and the rows carry the kinds the product holds and the kinds available to connect, with their counts.
2. Set «В продукте» to «Не в продукте»: the kinds the product does not hold stand there, each saying it is available to connect and opening no page.
3. Enter «Выбрать для заполнения» under the same filter and press «Выбрать всё»: no kind available to connect is chosen, and the count says no kind is chosen.
4. Search for a kind available to connect by its name or its description: the row stands, and the areas and subgroups keep their own counts.
5. Let the fill plan fail (the server answers 500): the rows and the search and area filters still work, and the filter by fill method says its data is unavailable.

## Blocking questions
None.

## Design and decisions
The catalogue section declares its own root selection in `catalog/templates/pages/catalogue.yaml`
(`catalogueIndex(lang: $lang) { groups … kinds { key one many definition group count inProduct templatePolicy entryId } }`),
and the server answers it from the same snapshot: the published `manifest.kind` declarations read once for the page
(with the declarations the dependencies section already reads), one batched `vertexCounts` over the declared kinds, and
the manifest's groups. A kind is in the product when the manifest takes it and its template policy is not `none`; its
entry id is answered only then, so a row links only to a page that exists. The engine's service vertices — a protected
kind the manifest names as a prerequisite without declaring it — are not product data and are left out. The component
reads that answer instead of the frame's navigation; the plan request and the explicit selection carry only the kinds
the product holds, an old address naming others is narrowed to them, and a plan failure leaves the rows and the ordinary
filters standing. A product whose stored catalogue template is the body the previous engine shipped is served through
the same adaptation the diagram bindings already use (`src/graph/stock-catalogue-upgrade.ts`, beside
`stock-erd-upgrade.ts`): the published body gains the `catalogue` section's root selection while it is read, the product's
file and its pinned evidence keep their bytes, and an authored query or an authored placement is left alone.

## Acceptance evidence
- `test/catalogue-starter-kinds.test.ts` reads the index of a starter product with the `everything` template: the keys
  are exactly the declared kinds in code point order (503), neither `system.product` nor `system.problem` stands in it,
  the connected kind with no records is in the product with an entry id, `deployment-environment` (policy `none`, no
  contract) and `screen` (policy `none`, taken with a graph contract) are available to connect with no entry id, and the
  split is 120 in the product and 383 with the policy `none`; the groups are the manifest's, with their labels and parents.
- `test/catalogue-template-upgrade.test.ts` publishes the previous engine's stock `templates/catalogue.yaml` into a demo
  product of four kinds — two the product holds, one declared with the policy `none` and no contract, one the product
  takes with the policy `none` and a graph contract — reads the bootstrap the app composes with, and executes the page
  operation there: the body carries the index, the answer holds every declared kind in code point order, the two kinds the
  product holds carry their entries, the two `none` kinds are available with no entry, the groups are the manifest's in its
  order, and the product's file still holds the authored bytes. The unit cases keep an authored title, comment and query, a
  subject placement, a removed section and another template untouched.
- `wiki/app/src/components/command-pages.test.tsx` reads every declared kind, searches all of them, keeps the product
  filter apart from the selection (no checkbox on a kind available to connect, «Выбрать всё» under «не в продукте»
  chooses nothing), and shows the list and its ordinary filters working while the plan answers 500.
- `bun run check`, `bun run check:architecture` and the wiki app's `bun run check && bun test && bun run build` pass on the
  task's branch.

## DONE WHEN
The catalogue page of a served product lists every kind the product's catalogue declares, with its words, area,
subgroup, records and whether the product holds it; the kinds available to connect are listed without a page or an
activation; the product filter and the fill selection act separately; and a failing fill plan leaves the catalogue
readable.
