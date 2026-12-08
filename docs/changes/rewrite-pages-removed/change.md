# Remove the «Rewrite the pages» action and its route

Change: rewrite-pages-removed
Base: ad6142806b2c9e0f59a6ff2a7755a053c662dfcf
Tasks: madarch-64o5.219
Kind: no-behavior

## Intent

«Переписать страницы» promises to remove the pages the agent wrote and have the agent write them
again. The removal is real; the write-back is not. The fill that follows addresses the graph's
producers, and a page whose producer left the manifest is skipped while the run still succeeds, so
the file stays gone. A refusal of the fill also happened only after the pages were removed. Two
rounds of review of a copy-and-restore fix found the copy's life bounded by the API process and by
a run status that does not promise the page was written again (stop-line card ALX-3216), and the
owner chose on 2026-12-08 to remove the action instead of building a second write path for
Markdown (ALX-3219, variant 1).

The settings page keeps the two actions that work: «Обновить» (refresh the graph and the pages its
producers write) and «Начать с нуля» (a reset of the pages, the graph and a fresh fill).

## Out of scope

- The fill, `/api/fill`, `/api/fill-selected` and the reset behind «Начать с нуля».
- The old `src/writer` layer: this change removes the last address that named it, not the layer.
- Force-regenerating a graph page when its inputs did not change: that is a separate capability with
  its own producers and partial-result rules.

## Rationale

The action was the only place where a reader's Markdown could be removed on the promise that the
agent writes it again, and no mechanism in this repository writes Markdown pages from the graph.
Keeping a copy of the removed files inside the API process could not outlive a restart, and keying
it on the run's completion could not tell «the page was written again» from «the page's producer was
skipped». The routes that do work — refresh and start from scratch — already cover the useful
intents, so deleting the surface removes a data-loss path rather than a capability.

Owner decision ALX-3219, variant 1, explicitly withdraws the rewrite action previously required by
`docs/changes/madarch-m38l.11/capabilities/product-settings.md` (dangerous actions and
`rewrite-pages-only`) and `docs/changes/madarch-64o5.136/capabilities/product-wiki.md`
(settings dangerous actions). These historical proposals remain intact; neither requirement is in
the current capability baseline. The requirements behind refresh and start from scratch are unchanged.

`no-behavior` describes the delta against the current capability baseline, not the absence of a
user-visible change.

## Preserved contracts

- product-wiki/pages: product documents remain readable as wiki pages; removing the rewrite command does not change page reading

## Coverage

- product-wiki/pages: static, test

## Where it is seen

Kind: command
Place: the settings page's «Опасное действие» section and the product server's `POST /api/rewrite-pages`

1. The settings page offers «Начать с нуля» with its confirmation, and no «Переписать страницы» action or confirmation is shown.
2. `POST /api/rewrite-pages` on a product's server answers 404, and the route table of the server carries no such address.

## Blocking questions

None.

## Design and decisions

Every part of the surface goes in one commit: the address in `src/knowledge/addresses.ts`, the
route in `src/server/http.ts`, the handler and its name in the surface type of
`src/server/knowledge.ts`, `KnowledgeProduct.rewritePages()` and the client command in
`wiki/app/src/components/command.ts`. The settings page's `DangerAction` keeps the plan preview and
the confirmation panel and loses its two variants; the `settings.danger.rewrite.*` keys leave both
locales. The route's exception leaves the routes section 8 keeps
(`scripts/check/architecture/read-surfaces.ts`), so a new `/api/rewrite-pages` route fails
`graphql-only-reads`; the address leaves `ADDRESSES`, so `no-dead-http-routes` has nothing to
register; and the address joins the list `test/removed-routes.test.ts` proves answers 404.

## Acceptance evidence

`bun run check` in box `alx3181-rewrite` on the branch: exit 0 — tsc, the architecture ratchet,
`graphql-only-reads` and `no-dead-http-routes` green without the exception, UI architecture,
catalogue, workflows, slow tests and the SQL budgets. `bun test test/removed-routes.test.ts`
answers 404 for `/api/rewrite-pages` with the new entry. The wiki app's own `bun run check`,
`bun test` and `bun run build` run in `wiki/app`, with the settings test asserting the action is
gone.

## DONE WHEN
The settings page shows one dangerous action, «Начать с нуля», and the product's server answers no
`/api/rewrite-pages`.
