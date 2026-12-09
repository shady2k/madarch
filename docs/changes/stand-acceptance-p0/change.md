# The stand's three acceptance defects: a records table filters a label the field-less kind lacks, the wiki search answers the engine's own records, and the settings read leaves an AbortError

Change: stand-acceptance-p0
Base: dce1e6a5243a24811da241f3f07623630e04ccfb
Tasks: madarch-stand-acceptance-p0-pptqz
Kind: no-behavior

## Intent

The personal browser acceptance of the stand `madarch-dc1cdf780` (ALX-3426, ALX-3151) found three defects that stop
the stand's handover.

1. **A kind's records table searches a field the kind does not declare.** On «Файлы» (`code.file`) typing `product.ts`
   into «Поиск по записям», and on «Папки» (`code.directory`) typing `src`, `POST /products/madarch/graphql`
   answered 400 — `/where/label: expected field of code.file, got "label"` — and the page showed the refusal in red
   where the table stood. The catalogue pages name `label` in `searchField` and `filterFields`, and a kind's
   `Where` holds its declared fields alone: `label` is what the entity answers to, and `code.file` declares
   `path`. A table therefore could not search the column it draws as the record's name whenever the kind names that
   column something else.

2. **The wiki search answered the engine's own records.** Typing `product-pinned-source` into the header's
   «Поиск по вики» filled the visible dropdown with `SYSTEM.OPERATION · 134` (a UUID and the operation's raw escaped
   JSON) and `SYSTEM.UNIT · 33` (the unit's `{"path":"…"}`), and the file the reader typed was pushed below them. The
   groups are the engine's execution bookkeeping — its operations, units, assertions — whose values are machine
   words, and the search read every published kind rather than the kinds the product declares.

3. **A read the settings page abandoned left an uncaught rejection.** Walking quickly from «Настройки продукта» to
   «Каталог сущностей», «Файлы» and a file's page, the console recorded twice
   `Uncaught (in promise) AbortError: signal is aborted without reason`. The verdicts section of the settings page
   read its rows page inside a `then` **fulfillment** handler: the handler's own promise was nobody's, so the abort of
   the second read had no handler at all. The previous change of the same walk (ALX-3394) quenched the aborts of the
   page's requests; this one is the abort thrown out of a handler that was itself meant to catch.

A fourth, smaller finding of the same walk is fixed with them: an answer containing one long word (a path, a payload
with no space to break at) scrolled the dropdown sideways. The answer now scrolls down and its text wraps inside it.

## Out of scope

The engine's published manifest (the system kinds stay published, and the graph MCP's `search_entities` still reads
the whole graph an agent was given), the typed per-kind `Where` inputs (they name the kind's declared fields, as before),
the settings page's own layout at 1425 px (`ALX-3404`, its own change), and the search's ranking, excerpt and latency
(ALX-3394).

## Rationale

Kind `no-behavior`: every surface already owes what it now does. The catalogue's tables shall search and sort the values
their records state, the shell's search shall answer the product's entities, a page a reader leaves shall write nothing
to the console, and the shell's answers shall sit inside their own box — this change makes the engine and the page do
that instead of refusing the filter, answering the engine's own records, throwing an abort out of a handler, or
widening the box.

The three defects are one class: a universal mechanism was missing and each surface worked around it.

- The label is an entity's own name — the field the manifest's `title:` names, then the key's text fields, or the
  field the manifest's `naming:` states (`labelOf`, which now has one SQL counterpart `labelExpr`). A template that
  draws a kind's records must be able to search and sort the name it draws without naming a field of that kind; the
  alternative is a per-kind template column, which is the hardcoding the page contract exists to prevent
  (`madarch-64o5.128`). `catalogue-code-file` still names `path`, because the page does draw that field.
- The wiki's search covers the kinds the product declares, exactly as the catalogue index already did ("the engine's
  service vertices … are left out", `catalogueIndex`). The rule is one predicate, not a list of names, so a product
  that extends a system kind keeps it in its search.
- A read whose second half follows the first must not hand a promise to nobody. `readVerdicts` answers a
  cancellation and a failure as outcomes, so no rejection escapes it whatever the page does while it runs.

## Preserved contracts

- product-wiki/entity-catalogue: a kind's records table searches and sorts the values its records state, and the column a reader reads as a record's name is searchable whatever the kind calls that field.
- product-wiki/shell: the search answers the product's entities, and leaving a page never writes to the console.

## Coverage

- product-wiki/entity-catalogue: test
- product-wiki/shell: test

## Where it is seen

Kind: screen
Place: the wiki of a served product (`/p/code-file`, `/p/code-directory`, the header's search, `/p/settings`)
Mockup: docs/prototypes/frame-page-slot.md

1. A person opens «Файлы», types `product.ts` into «Поиск по записям» and presses «Найти»: the table answers `200`
   and shows the files whose path holds the words.
2. The same person opens «Папки» and searches `src` the same way: the table filters.
3. The same person types `product-pinned-source` into the header's search: files, pages and the product's entities
   stand first, no `SYSTEM.OPERATION`/`SYSTEM.UNIT` group appears, and the dropdown scrolls down only.
4. The same person walks from «Настройки продукта» to «Каталог сущностей», «Файлы» and a file's page without pausing:
   the browser console stays empty.

## Blocking questions

None.

## DONE WHEN

- `instances(where: { label: … })` and `instances(orderBy: [{ field: "label" }])` answer a kind that declares no
  field called `label`, and a kind with no text name refuses the filter by name.
- `searchGroups` and `search` answer no group for a kind the product does not declare, while the graph MCP's
  `search_entities` still reads every published kind.
- The settings verdicts read answers a cancellation as an outcome; no page of the walk leaves an unhandled rejection.
- The button-less checks pass: `bun run check`, the app's `bun run check`, and the tests that name these cases.
