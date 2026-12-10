# The run states its token spend as one compact bar

Prototype: ALX-3464-run-tokens-bar
Screen: a served product's wiki — «Запуск заполнения», its summary card and its «Что получил и вернул агент» card.
Measure: the summary card's content width, capped at 672 px; the same figure at 318 px inside a phone's card.

## A finished run with a large cache

```
Токены                                                            1,14 млн
▓▓▓▓▒░▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▓▓▓▓
● Вход 74,3 тыс.   ● Выход 2,3 тыс.   ○ Запись кэша 0   ● Чтение кэша 1,06 млн
```

- The bar's parts are as wide as `74 304 : 2 302 : 1 064 832` are to each other; «Запись кэша», worth `0`, leaves
  the bar and keeps its row in the legend, its dot and its number quiet.
- A part holding 0,2 % of the spend is still drawn: every part is at least 4 px wide, so «Выход» is visible and
  hoverable beside the cache reads.
- Resting anywhere on a row (its dot, its word or its number) opens the kit's tooltip with the full number and the
  share (`74 304 · 6,5%`); Tab reaches the total and each row and opens the same tooltip, so the exact numbers need no
  mouse. The total's tooltip reads `Всего: 1 141 438 токенов`, and the strips themselves are not Tab stops.
- The colours are the kit's categorical steps: `--chart-cat-1` input, `-2` output, `-3` cache write, `-4` cache read,
  light and dark.

## A run under way, on an estimate

```
Токены                                                        232  [оценка]
▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓
● Вход 232        ○ Выход 0        ○ Запись кэша 0        ○ Чтение кэша 0
```

- The badge `оценка` stands beside the total, and `часть ходов без данных` joins it when turns are missing one.
- The whole bar is the one part that holds something, drawn a touch softer than a reported figure
  (`opacity-85` against `opacity-100`), so an estimate reads as an estimate and not as a thinner run.

## A run that has spent nothing

```
Токены                                                                    0
░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
○ Вход 0          ○ Выход 0        ○ Запись кэша 0        ○ Чтение кэша 0
```

- The track stands empty and the legend keeps its four rows, dimmed: the figure does not change height or order
  when the first tokens arrive.

## A run whose turns reported no tokens

```
Токены: не сообщены
```

- One quiet line, no empty track and no legend: a figure with nothing to draw does not draw a frame.

## Before and after

- Before: `Токены: 74304 вход · 2302 выход · 0 запись кэша · 1064832 чтение кэша · 1141438 всего` — one sentence,
  no shape, numbers a person counts the digits of, and the same sentence again inside «Что получил и вернул агент».
- After: the bar above in the summary card, and the same bar for the agent's own exchange, with the context window
  (`Контекст: 1200 / 200000`) as its own quiet line below.

## At a phone's width (390 px, card content 318 px)

The header wraps (`Токены` and the total on the first line, the badges under it), the track keeps the full card
width with the parts' 4 px floor, and the legend wraps into two rows without clipping and without a horizontal
scroll.
