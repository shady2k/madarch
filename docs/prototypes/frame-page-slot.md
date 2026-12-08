# The frame draws no page beside the product's templates

Prototype: ALX-3183
Screen: a served product's wiki — «Проблемы» (`/p/problems`), «Логи» (`/p/logs`), the catalogue's selection address
(`/p/catalogue?select=1`) and `/p/fill`.

```
┌ Проблемы ────────────────────────────────────────────────────────────────────────────────────┐
│ Проблемы                                                                     [Обновить]      │
│ 12 находок согласованности · 3 незаполненных вида                          [Только ошибки]  │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ● Файл кода без строки исходника                        согласованность   [Открыть]          │
│ ● Домен без описания                                    заполнение        [Открыть]          │
│ …                                                                                            │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
  the product's own `problems` template: its title, its counters and its listing. Before this
  change a product without that template opened a page the frame wrote by hand, with another
  title, another listing and another set of counters at the same address.
```

```
┌ Логи ────────────────────────────────────────────────────────────────────────────────────────┐
│ Логи                       [Источник ▾] [Уровень ▾] [Запуск ▾] [Время ▾]  [ поиск… ] [▶]     │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ 12:04:31  ●  api        the fill started                                              ⧉       │
│ 12:04:33  ▲  agent      the turn answered with two kinds                             ⧉       │
│ …                                                                                            │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
  the product's own `logs` template draws the kit's log viewer. The frame's hand-written Logs
  page is gone: one page, one read route, one viewer.
```

What a reader sees, before and after:

- Before: `/p/fill` opened the catalogue in selection mode, so one page answered at two addresses and a link could go
  stale against the catalogue's own address; a product whose files held no `problems` or `logs` template was served a
  page written in the app, which drifted from the template every product else drew.
- After: `/p/fill` names no page — the frame says no template is called `fill`, and the selection mode stands at
  `/p/catalogue?select=1` beside the catalogue's other slices. «Проблемы» and «Логи» are the product's own templates, and
  a product that holds neither says what the page's findings are instead of drawing a second page.

The frame's page slot keeps one page of its own — the kit's review surface (`/p/kit`) — and the count is frozen at zero
by `check:ui`, so no page can come back through the frame without a decision.
