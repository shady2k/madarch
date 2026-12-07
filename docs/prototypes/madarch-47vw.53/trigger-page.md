# The trigger page, and the ER diagram's control bar on a phone

## The table page's «Триггеры» section

| Name | When | Events | Function | Source |
| --- | --- | --- | --- | --- |
| [assertion_record](/e/code.trigger/…) | BEFORE | INSERT, UPDATE | assert_fn | schema.ts:41 |

Every name in the first column is the trigger's page, opened the way a table or an index opens its own page.

## The trigger page (`code-trigger`)

| Section | Content |
| --- | --- |
| Header | «Триггер», the entity's name, its trail `База данных › Таблица` |
| Сведения | the table it stands on (a link), when it fires (`BEFORE`), its events, the function it calls, and the reason a body is unavailable when the source cannot prove it |
| Определение (DDL) | the pinned `CREATE TRIGGER` statement with its `файл:строка`; an honest empty state when the source cannot be read |

Both locales carry the labels; no fallback English field name (`Timing`, `Function name`, `Body unavailable`)
stands on the page.

## The ER diagram at 390×844

Archify reserves room for its bar only above 720 px, and its bar wraps on a phone. Below that width the frame
draws the picture first and the bar after it, in the same column: the bar keeps every control it has, stands whole
inside the frame, and covers no table card. The picture takes the height the bar leaves — on the fixture's
335 px-wide frame, 219 px of drawing above a 99 px bar inside a 340 px frame. Desktop and the full-screen view keep
the bar where it is today.
