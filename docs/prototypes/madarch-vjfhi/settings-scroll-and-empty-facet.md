# The settings page at 1425 px, and an empty facet's words

## Settings at 1425 px (Russian), before

The reader-role control holds the eleven roles on one row that cannot wrap, and the row is wider than
the card it stands in. The work area's own scrollport scrolls sideways; nothing is cut off, so the
scrollbar states a width the page does not need.

```text
Настройки продукта

┌─ Роль чтения ───────────────────────────────────────────── main 1054 px ─┐
│ [Продакт][Аналитик][Архитектор][Разработчик][Эксплуатация][Тестировщик]…  │
│                                              ← the row is 1176 px wide → │
└────────────────────────────────────────────────────────── main scrollWidth 1194 ┘
                             ‹══ horizontal scrollbar of the work area ══›
```

## Settings at 1425 px (Russian), after

The same control wraps onto two rows inside its card; every segment keeps the 30 px control height
(24 px plate), the page's main element and its scrollport report the same scrolled and visible width,
and no scrollbar appears.

```text
┌─ Роль чтения ───────────────────────────────────────────── main 1054 px ─┐
│ [Продакт][Аналитик][Архитектор][Разработчик][Эксплуатация][Тестировщик]   │
│ [Дизайнер][Инженер по безопасности][Платформа / DevOps]                   │
│ [Владелец продукта][Всё]                                                 │
└─────────────────────────────────────────────────────────── main scrollWidth 1054 ┘
```

At 1150, 900 and 390 px the control takes three and six rows and the page keeps the same rule: the
scrolled width never exceeds the visible one.

## «Файлы» facets, before and after

```text
Язык   Язык   (1 380) TypeScript (1 199) Markdown (896) YAML (832) unknown (352) …
Класс  (1 380) code (1 516) documentation (1 226) test (1 029) dependency (98) …

Язык   значение не указано (1 380) TypeScript (1 199) Markdown (896) …
Класс  code (1 516) значение не указано (1 380) documentation (1 226) …
```

In English the same two lines read `value not stated (1,380)`. The words come from the catalogues in
both languages, and a press of the group still narrows the table by the absent value.
