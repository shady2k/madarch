# The database page fixture answers the reader's role card, and its refusal stands until the page states it

Change: madarch-47vw.25
Base: 408cec3cd1a0f4f3908fe29389fd19cc25ed72fa
Tasks: madarch-47vw.25
Kind: no-behavior

## Intent

The tracked Chromium failure under `madarch-47vw.25`: the fault-injection case of
`test/database-page-binding.test.ts` timed out after pressing Retry, on both the preceding ERD revision and the
correction, and on the database-page delta.

The retry was not lost by the application. The reader's first-visit role card opens over the page once `/api/settings`
answers, and a modal dialog makes the page behind it inert — Radix marks `#root` `aria-hidden` with
`pointer-events: none`. The fixture looked for the card once, immediately after `domcontentloaded`, which finds neither
the card (not drawn yet) nor its absence, so it never answered it; the card then opened over a page the test was already
pressing and the press on Retry landed on the card's overlay. A press dispatched to the button itself reopens the valid
section, and so does a real mouse press once the card is answered: the application keeps the retry.

The same test's refusal also spent itself on one request. A re-render replaces the diagram frame and asks for the picture
again; when the refused request was the one the replaced frame issued, the page drew a picture the test never refused and
no error was ever shown. The refusal now stands until the page states the error, and the retry is the first render allowed
through.

Both are fixture defects. No requirement changes.

## Out of scope

- The application's own behavior on the first visit, its role card, or the modal behavior that makes the page inert while
  a dialog is open.
- The retry control of the neighbourhood diagram (`NeighbourhoodDiagram`), which the tracked case does not exercise.
- The `code.index` page's stray `/render/diagram` request, which answers 404 and is drawn by no section.
- The memory bound of the box the file is run in: `earlyoom` kills `chrome` and `bun` during a full-file Chromium run on
  this 4 GB box, which is why the full-file run is not a reliable gate here and GitHub CI carries it.

## Rationale

Waiting for the answer that decides whether the card is drawn at all is the only deterministic signal: the card is drawn
from that answer, so a fixed wait is either a slow test or a race, and the check "is it on screen yet" is the race that
failed. Waiting for the card's own disappearance keeps a press from landing on its overlay while the save is in flight.

The refusal is a state, not a single request: which of the page's render asks survives a re-render is not the fixture's to
know, so every ask while the page has not yet stated the error is refused. The retry then asks again after the refusal is
lifted, which is exactly the case the test names.

## Preserved contracts

- server/serves-wiki: the database, table and index pages keep every section, every raw field and relation list, and a refused render keeps its 404 and its error page.
- wiki/pages: a page draws the same first screen, asks Archify once, and a refused render is drawn as an error with a retry.

## Coverage

- server/serves-wiki: test
- wiki/pages: test

## Where it is seen

Kind: internal
Place: nowhere a person reaches: a Chromium fixture of the database pages.
Reason: the change answers the reader's role card in a fixture and keeps its refusal standing until the page states it.

1. A person opens a product's database page, answers the role card, sees a diagram fail and presses Try again: the diagram
   comes back, exactly as it did before this change.

## Acceptance evidence

In box `alx2609-r-wiki` (arm64, 2 vCPU / 4 GB), on `408cec3cd` plus this change:

- `MADARCH_WIKI_E2E=1 bun test test/database-page-binding.test.ts -t "first screen"` — 1 pass, 0 fail, 17 expect calls;
  red before the change at `test/database-page-binding.test.ts:585` (the pane never showed after Retry).
- Eight injected rounds in one browser, each refusing the page's render until the error stood and then pressing Retry:
  8 of 8 rounds reached the picture; an earlier six-round run did the same.
- `bun test test/database-page-binding.test.ts` without `MADARCH_WIKI_E2E=1` — 8 pass, 2 skip, 0 fail.
- `bunx tsc --noEmit` and `bun run check:tests` — clean.
- The full-file Chromium run passes when the box has the memory and dies when it does not: 21 `earlyoom` SIGTERMs to
  `chrome` and `bun` were recorded on this box in four hours, and a killed run surfaces as a wedged page (`page.$` and
  `page.evaluate` never answer) or as the 30 s selector timeout. The untouched file fails on this box in the same way, so
  the run belongs to CI.

## DONE WHEN

`MADARCH_WIKI_E2E=1 bun test test/database-page-binding.test.ts` passes in CI: the injected refusal shows on the page, one
press on Retry reopens the valid section, and the run needs no second attempt.
