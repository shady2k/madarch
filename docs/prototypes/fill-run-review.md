# A run's kind states its own end, and a press never lands on an empty preparation

Prototype: ALX-3148-review
Screen: a served product's wiki — a run's page, its «Результат по видам» card and its «Повторить заполнение» button.

## «Результат по видам»

```
┌ Результат по видам ────────────────────────────────────────────────────────────────────────┐
│ Файлы · disk                              готово 2 / 3                                     │
│ ████████████░░░░                                                                           │
│ ───────────────────────────────────────────────────────────────────────────────────────────│
│ Документы · agent-fill                    [Ошибка]                                         │
│ Причина: набор файлов плагина не тот, что выпускает madarch, поэтому нужно согласие         │
│ человека; до него плагин работает только как проверка и ничего не записывает.               │
│ ───────────────────────────────────────────────────────────────────────────────────────────│
│ Сущности · disk                           ✓ Готово                                          │
│ Файлы: создано 3, изменено 1                                                                │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

What a reader sees, before and after:

- Before: the failed kind read as working — a live bar and `готово 0 / 1` under a kind that had already failed — and its
  cause was the engine's own sentence, with a source path and a 64-character closure hash in the open.
- After: the failed kind keeps its badge and states no bar; a refusal's cause is worded in the reader's language, the
  same words the run's answer states above, and the engine's sentence is only opened by a press there.

## «Повторить заполнение»

```
run saved its kinds:      [Повторить заполнение] → «Подготовка запуска», every kind checked
run saved no public kind: [Повторить заполнение] → «Каталог сущностей», selection mode
```

- Before: a CLI run, or an older record whose order holds only the engine's own `system.*` kinds, led to
  «Подготовка запуска» with no kinds, whose empty state leads nowhere.
- After: the catalogue opens in selection mode, where the kinds are picked; a run that saved its kinds still leads to
  the preparation with them checked, and «Изменить состав» there still opens the catalogue with the same kinds.
