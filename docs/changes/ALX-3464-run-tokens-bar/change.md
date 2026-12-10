# The run's token spend is a compact segmented bar, not a dry sentence

Change: ALX-3464-run-tokens-bar
Base: 84f7ca34b81e207b88d3672a812713b07401b6ee
Tasks: madarch-segmented-token-bar-i8k6i, madarch-run-token-segmented-bar-o2d72
Kind: no-behavior

## Intent
The owner read the run screen on the stand on 10.12.2026 and found the token spend as one dry sentence:
`Токены: 232 вход · 0 выход · 0 запись кэша · 0 чтение кэша · 232 всего · оценка`, and after the run
`Токены: 74304 вход · 2302 выход · 0 запись кэша · 1064832 чтение кэша · 1141438 всего`. A reader cannot see
where the money went at a glance, the numbers are unformatted, and the same raw line stood again inside
«Что получил и вернул агент». After this change the run page states the spend as the kit's compact segmented
bar — the four categories as one thin bar, a compact total, the badges the figure carries, and a legend with
numbers a person reads (`74,3 тыс.`, `1,14 млн`) — in both themes and at a phone's width.

## Out of scope
- What madarch records about a run's tokens: the store, the run view and the exchange record are untouched.
- The rest of the run page — its status badge, its per-kind result rows, its journal, its controls and its
  notices (ALX-3148, ALX-3448) — keeps the shape those changes landed.
- Any other page's numbers: the kit's figures (`ChartStackedBar`, `FactChart`) and the catalogue's counts stay
  as they are.
- The stand's own walk: the live display of the bar on `vm-agents` belongs to the stage, not to this change.

## Rationale
The kit had no primitive for one quantity split into a few categories in a summary card: `Progress` is a
monochrome share of one whole, and `ChartStackedBar` is a 240 px figure with axes, too much for a card. The
Designer's verdict (ALX-3464, comment `01a25eb3-b122-7bd2-ac71-a1bafdfa7898`) settles a new kit primitive,
`SegmentedBar`, drawn from flex and the design tokens alone — no SVG and no figure library, so the app draws
no picture of its own — coloured from the `--chart-cat-*` steps the owner chose for categories, with a
category worth zero keeping its legend row and leaving the bar so the legend does not jump when the first
tokens arrive. The parts are as wide as the four reported categories are to each other, never as the figure's
own total: some providers send a total that is not the sum of its parts (the agent exchange fixture records
`300 / 40 / 25 / 75` beside a total of `340`), and a bar normalised on that total would misstate the spend.

## Changes to requirements
None. The capability already requires the run page to state the agent's own usage report (`product-wiki/logs`)
and the pages to read on the shared design tokens (`product-wiki/reading-typography`); this change states the
same figures in the kit's own form.

## Preserved contracts
- product-wiki/logs: the run page states the input, output, cache-write and cache-read tokens the agent reported, says plainly that tokens were not reported when no turn did, keeps the badges «оценка» and «часть ходов без данных», and still names the context window beside the exchange
- product-wiki/reading-typography: the figure takes its colours, type and spacing from the design tokens, reads in the light and the dark theme, wraps at a phone's width, and a number too small to scan stays readable in the tooltip the kit draws over it — opened by a mouse resting on the row and by a keyboard reader focusing it

## Coverage
- product-wiki/logs: test
- product-wiki/reading-typography: test

## Where it is seen

Kind: screen
Place: a served product's wiki — «Запуск заполнения», its summary card and its «Что получил и вернул агент» card
Mockup: docs/prototypes/segmented-token-bar.md

1. A reader opens the page of a run whose agent reported `74 304` input, `2 302` output, `0` cache write and
   `1 064 832` cache read: «Токены» stands above one bar, the total reads `1,14 млн`, and the legend reads
   `● Вход 74,3 тыс. · ● Выход 2,3 тыс. · ○ Запись кэша 0 · ● Чтение кэша 1,06 млн`. Resting anywhere on a row —
   its dot, its word or its number — opens the kit's tooltip with the full number and its share
   (`2 302 · 0,2%`), and the other parts step back; the same tooltip opens when the row takes keyboard focus, which
   Tab reaches, and the total is a Tab stop too, its tooltip reading `Всего: 1 141 438 токенов`. The parts of the bar
   itself are no Tab stops, so a keyboard reader is not walked through them. The same figure reads in the dark theme.
2. A reader opens a run that has just started and spent `232` input tokens: the total reads `232`, the badge
   `оценка` stands beside it, the bar holds one softer part, and the other three rows are quiet.
3. A reader opens a run whose agent reported nothing: one quiet line reads «Токены: не сообщены», with no
   empty bar and no legend.
4. A reader opens «Что получил и вернул агент» on a finished run: the same bar states that unit's tokens, the
   context window stands below it, and no raw token sentence is left on the page.

## Blocking questions
None.

## Design and decisions
`wiki/app/src/components/ui/segmented-bar.tsx` adds the kit's primitive: a label with the compact total and
its badges, a track whose parts are as wide as their values (flex-grow on a zero basis, at least 4 px each so a
small part stays visible), a legend that keeps every category in the caller's order, and the kit's own `Tooltip`
over the total, every part and every row — the full number and the part's share, which is the one thing a share
of a bar cannot state. The total and each legend row are focusable triggers, as `ui/offline-action.tsx` makes a
disabled control one, so the exact numbers are no mouse-only answer; the parts of the bar are not, because a
narrow strip is no target and the legend states the same numbers. It publishes no `className` or `style`, as
`ui/card.tsx` does, so a page cannot restyle a figure. The kit's review surface `/p/kit` shows its four states and
the figure at a phone's width.

`wiki/app/src/components/format.ts` adds `formatCompactNumber` and `formatExactNumber` on `Intl`, so the units
and the digit groups are the reader's own language rather than words the app writes; `formatShare` writes a
part's share of the parts' sum (`6,5%`, and `< 0,1%` for a part too small to print).

`run.tsx` builds the figure from the four reported categories and the figure's own total, and uses it for both
places the run page states tokens — the summary card and the agent exchange — with the exchange's context
window left as its own quiet line.

## Acceptance evidence
The change's tests: `wiki/app` — `bun run check` (TypeScript and the app's UI architecture), `bun test` (60
files, 465 cases) and `bun run build` in box `alx3463`; at the repository root `bun run check` (TypeScript, the
architecture check of decision 0033 and its SQL budgets) in the same box. The live display on the stand is the
stage's, not this change's.

## DONE WHEN
On a served product's run page the token spend is the kit's segmented bar in both themes — four categories with
compact numbers, the whole as a compact total, the badges the figure carries and a quiet line where no turn
reported tokens — in the summary card and in the agent's exchange card alike, and no dry token sentence is left
on either.
