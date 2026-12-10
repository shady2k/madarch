# A question an agent opens is where the person meets the failure

Prototype: ALX-3472
Screen: a served product's wiki — the Problems page («Ждёт вас») and a fill run's page.

## «Проблемы»

```
┌ Проблемы ──────────────────────────────────────────────────────────────────────────────────┐
│ ▸ Вопрос агента без ответа                                     [Меняет вики]  1            │
│   ┌──────────────────────────────────────────────────────────────────────────────────────┐ │
│   │ Вопрос агента ждёт ответа  [Запах кода] [Значительно] [Нужна правка вики]  madarch     │ │
│   │ Где: madarch · Сущность: madarch                                                      │ │
│   │ «I opened a question on the product entity»                                           │ │
│   │ Вопрос агента выше — его собственные слова, без перевода. Сущность, о которой он      │ │
│   │ спрашивает, названа рядом: откройте её и ответьте там.                                │ │
│   └──────────────────────────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

- Before: the run's question reached nobody. `/api/problems` answered 161 rows, every one of
  them `large-file`; the counter «Ждёт вас» said 161 and none of them was the question the agent
  had actually asked.
- After: the question is a rule of its own in the wiki section. Its row quotes the agent's own
  words as it wrote them, names the entity it asks about, and its «Где» opens the question's page
  where a person answers it. The answer closes the row: it leaves the open total the moment the
  person's words stand.

## A run's page

```
┌ Запуск заполнения ─────────────────────────────────────────────────────────────────────────┐
│ ⚠ Работа «Термины (Агент)» не завершилась: ждёт вид, который её читает                     │
│   Причина производителя: таких документов в продукте нет                                   │
│   Вопросы этого запуска                                                                    │
│   ─ Слова агента, как он их написал «I opened a question on the product entity» [Ответить] │
│   Сначала заполните вид, который читает этот …                                             │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

- Before: the cause stood as one technical sentence (`required producer … abstained`) with
  nothing to open, and the agent's question lived only in the engine's graph.
- After: the questions the run's own attempts opened stand beside the cause, in the agent's words
  and labelled as the agent's, each a working link to its page; the engine sentence stays behind
  the «Технические подробности» disclosure where it was.
