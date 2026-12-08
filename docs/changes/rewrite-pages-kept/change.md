# A refused rewrite of the pages leaves the pages the reader had

Change: rewrite-pages-kept
Base: ad6142806b2c9e0f59a6ff2a7755a053c662dfcf
Tasks: madarch-64o5.219
Kind: no-behavior

## Intent
«Rewrite the pages» removes the pages the agent wrote and then asks for a fill to write them
again. The admission of that fill — an adapter of the chosen agent, a code repository to read, a
catalogue that publishes — was checked only after the pages were gone, so any refusal left the
product without its pages and with nothing writing them again. A reader who pressed the button
once and was refused lost the pages they had.

The change keeps every page a rewrite would remove beside the store until the fill is admitted,
and puts back what is gone when the fill does not start. A refusal then costs the reader nothing:
the files are the same bytes as before the press.

## Out of scope
- `startFresh`: a reset that also empties the store keeps its behaviour — a refused fill there
  leaves the product emptied by design and its answer carries `fillRefused`.
- The fill itself, `/api/fill`, `/api/fill-selected` and the route's address.
- The settings client: it is unchanged and renders the route's refusal in `danger-error`.

## Changes to requirements
None.

## Preserved contracts
- product-wiki/pages: a rewrite that starts still removes the pages the agent wrote and the fill writes them again
- fill-orchestrator/admit: the admission of the fill is unchanged; the route still refuses with `409` and the client's `rewritePages` contract is unchanged

## Rationale
The removal was the first step of the press and the admission the last, so every refusal happened
after the irreversible part. Copying the pages a plan removes is cheap — the plan already names
them — and the copy is a file copy, not a re-render, so the bytes a reader had come back exactly.
Checking admission first would refuse a press that the reset itself may need to make possible (the
plan is computed from the product's own state and the fill reads the product after the reset);
keeping the copy costs one folder beside the store and needs no change to the fill or the client.
`no-behavior`: no requirement moves — a rewrite that starts behaves as before, and a rewrite that
is refused now leaves what it refused to touch.

## Coverage
- product-wiki/pages: test
- fill-orchestrator/admit: test

## Where it is seen

Kind: internal
Place: `test/rewrite-pages.test.ts`, `test/knowledge-reset.test.ts`, and the settings page's «Переписать страницы» answer
Reason: the press is a maintenance action in the product settings; nothing a reader browses changes, only whether a refused press costs them their pages

1. A person presses «Переписать страницы», the fill is not admitted, and the pages they had are still there with the same bytes.

## Blocking questions
None.

## Design and decisions
The pages named by the reset plan are copied into `<store>/rewrite-pages` with `copyFileSync`
before the reset runs, so the copy is the file's own bytes and never re-encoded text. A plan that
names a page outside the product or a file that vanished refuses there, before anything is
removed. The reset then runs as before; when the fill does not start — and equally when the reset
stops part way — only the pages that are gone are put back, so a page a person saved in the
meantime stays theirs, and the copy is dropped. On a started fill the copy is dropped after the
fill begins. The answer reads `nothing was removed: the fill did not start: <reason>`.

## Acceptance evidence
`bun run check` in box `alx3181-rewrite`: exit 0 — tsc, the architecture ratchet, UI, catalogue,
workflows, slow-tests, quarantine, tests and the SQL budgets. `test/rewrite-pages.test.ts` was red
before the fix (2 of 3 cases: the page file was gone after the refusal and the answer said
`the pages were removed`) and green after (3 pass, 12 expectations). `test/knowledge-reset.test.ts`
holds 3 new cases on the kept copy and the restore; its 2 remaining failures fail identically on the
base commit (`question` projection properties) and are untouched by this change.

## DONE WHEN
A rewrite whose fill is refused leaves the product's page set byte for byte as it was, and a
rewrite whose fill starts still replaces the pages.
