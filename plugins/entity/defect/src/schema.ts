import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "defect",
  sources: ["istqb.glossary.defect"],
  catalogId: "istqb.defect",
  kind: "istqb.defect",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "DEF",
  titleField: "name",
  summaryField: "severity",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    severity: {
      type: "text",
      nullable: true,
    },
    steps: {
      type: "text",
      nullable: true,
    },
    expected: {
      type: "text",
      nullable: true,
    },
    actual: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["open", "active", "in-progress", "resolved", "closed", "rejected"],
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      nullable: true,
    },
    queue_position: {
      type: "integer",
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Summarize the observable mismatch between expected and actual behavior.",
          steps: "Provide minimal, deterministic steps to reproduce the failure.",
          expected: "State the required behavior citing the spec, contract, or user expectation.",
          actual: "Describe what actually happens, including exact error or wrong output.",
        },
        avoid: [
          "Do not log a live production outage timeline here — track that as an incident.",
          "Do not use defect for intentional code shortcuts or refactoring — use technical-debt.",
          "Do not submit a defect without reproduction steps or an expected result.",
        ],
        example:
          "Good: CSV export drops UTF-8 names. Steps: export row 'Иван'. Expected: 'Иван'. Actual: '????'. Bad: Export is broken.",
      },
      ru: {
        hints: {
          name: "Кратко назовите наблюдаемое расхождение между ожидаемым и фактическим поведением.",
          steps: "Укажите минимальные повторяемые шаги для воспроизведения сбоя.",
          expected: "Опишите требуемое поведение со ссылкой на контракт, требование или ожидание.",
          actual: "Зафиксируйте фактический результат: текст ошибки или неверные данные.",
        },
        avoid: [
          "Не ведите здесь хронику живого сбоя в продакшене — для этого есть incident.",
          "Не заводите defect на осознанный костыль или рефакторинг — это technical-debt.",
          "Не создавайте defect без шагов воспроизведения и ожидаемого результата.",
        ],
        example:
          "Хорошо: Экспорт CSV теряет кириллицу. Шаги: выгрузить 'Иван'. Ожидание: 'Иван'. Факт: '????'. Плохо: Экспорт не работает.",
      },
    },
  },
  key: ["name"],
  relations: {
    exact: [
      {
        relation: "affects",
        to: "product",
        labels: { en: ["Affects", "Affected by"], ru: ["Затрагивает", "Затронут"] },
      },
      {
        relation: "affects",
        to: "software-system",
        labels: { en: ["Affects", "Affected by"], ru: ["Затрагивает", "Затронут"] },
      },
    ],
    out: ["affects", "fixedBy", "hasPart", "work.depends-on", "has-statement"],
    in: ["foundBy", "partOf", "work.depends-on"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [
      { field: "steps", format: "markdown" },
      { field: "expected", format: "markdown" },
      { field: "actual", format: "markdown" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [
      { field: "steps", kind: "field" },
      { field: "expected", kind: "field" },
      { field: "actual", kind: "field" },
    ],
    requiredRelations: [
      {
        relation: "affects",
        targets: ["product", "software-system"],
        count: 1,
        minCount: true,
        requiredFor: ["active"],
      },
    ],
  },
} as const;
