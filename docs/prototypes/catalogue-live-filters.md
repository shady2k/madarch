# The catalogue's filters answer where the reader types, and the fill's words are the reader's

Prototype: ALX-3122
Screen: the entity catalogue (`/p/catalogue`, the old `/p/fill` entry point), «Подготовка запуска» (`/p/prepare`), a run's
page (`/p/run?run=<id>`) and the settings page's agents.

## The catalogue's filters

```
┌ Каталог сущностей ─────────────────────────────────────────────── [Выбрать для заполнения] ┐
│ [ поиск: «Тер»                      ]  [В продукте ▾]  [Заполнение ▾]  [Только с записями] │
│ Показано 12 из 504 видов · 3 148 записей                                    [Сбросить]     │
├─────────────────┬──────────────────────────────────────────────────────────────────────────┤
│ Код        128  │ Файлы кода            2 104   [в продукте] [с записями] [Заполнено]      │
│ Документы   46  │ Термины глоссария         12   [в продукте] [с записями] [Не заполнено]  │
│ …               │ …                                                                        │
└─────────────────┴──────────────────────────────────────────────────────────────────────────┘
  the caret stays in the search box; the rows above answer «Тер» as it is typed, letter by letter,
  with no page load between the letters and the table standing as the same element.
```

What a reader sees, before and after:

- Before: each letter emptied the body to the page's shapes and rebuilt it, the focus left the search box, and a burst
  of letters read the page as many times.
- After: the rows, the area counters and the counter line answer as the word is typed; the address bar shows the slice
  (`?q=…&area=…`), the tab in front keeps its name, and a reload or a Back opens the page at the same filters.
- The menu's own «Каталог сущностей» still returns the whole catalogue, and Back after that press returns the word.

## «Подготовка запуска»

```
Итоговый набор карточка:
  1. Профили продукта            Заполняет плагин profile-markers
  6. Снимки содержимого          Агент заполнит: Содержимое
  Пропущенные виды
    Домены · его заполняет агент, а это заполнение такой вид не запрашивает
```

- A kind the left menu leaves out stands under the words its declaration gives («Профили продукта», «Снимки
  содержимого»), in the reader's language, never under `product-profile` or `code.blob`.
- A field stands under its declared label («Имя», «Синонимы», «Определение», «Другие значения»), never mixed with the
  English name of the same list.
- A skipped kind states its reason in the reader's language by the plan's code.

## «Кто заполнит» и настройки

- Claude Code / Codex / omp / prime-agent keep their names; the state sentence is the page's own («Авторизация
  настроена», «Нет авторизации — войдите в Codex», «Авторизация не определена»), and beside it stands a reference the
  reader can check — a sign-in file or an environment variable — never the probe's English explanation of the adapter.

## Запуск заполнения

- A run that is still going and holds no saved exchange says: «Запуск идёт; сохранённый обмен с агентом появится здесь
  после завершения его вызова.» Only a finished run says «В этом запуске не было работы агента, или её обмен не
  сохранён».
