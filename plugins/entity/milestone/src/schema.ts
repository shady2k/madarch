import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "milestone",
  sources: ["github.milestones"],
  catalogId: "local.milestone",
  kind: "milestone",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "MS",
  summaryField: "criterion",
  titleField: "name",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    target_date: {
      type: "timestamp",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    criterion: {
      type: "text",
      nullable: true,
    },
    criteria: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["identifier"],
  legacyKey: ["name"],
  relations: {
    out: ["work-executor", "parent", "blocks", "hasPart", "work.depends-on", "milestone-product", "has-statement"],
    in: [
      "verifies",
      "affects",
      "inMilestone",
      "appliesTo",
      "work-reservation-root",
      "work-reservation-member",
      "work-order-exception-task",
      "parent",
      "blocks",
      "partOf",
      "work.depends-on",
    ],
    endpoints: {
      verifies: [
        ["acceptance-criterion", "requirement", "test-case"],
        [
          "requirement",
          "use-case",
          "rule",
          "statement",
          "adr",
          "task",
          "milestone",
          "component",
          "contract",
          "api-operation",
          "service",
          "module",
          "user-story",
          "hypothesis",
        ],
      ],
      affects: [["open-question"], ["milestone", "requirement", "adr", "component", "task"]],
      inMilestone: [["feature"], ["milestone"]],
      "milestone-product": [["milestone"], ["product"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "criterion", format: "markdown" },
      { field: "criteria", format: "plain" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [
      { field: "criterion", kind: "field" },
      { field: "criteria", kind: "text-list" },
    ],
    requiredRelations: [
      { relation: "milestone-product", targets: ["product"], count: 1, minCount: true, requiredFor: ["active"] },
    ],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable milestone ID.",
          name: "Name the result that marks completion of this stage.",
          target_date: "Record the target date once agreed.",
          criteria: "List observable checks that establish completion.",
          status: "Keep the status aligned with the evidence for completion.",
        },
        avoid: [
          "Use features and tasks for the work that contributes to the milestone.",
          "Weak milestone: “Sprint 12 is over” gives a date boundary with no result to accept.",
        ],
        example:
          "CSV pilot ready by 30 June: two suppliers import their weekly files and an analyst can correct a bad mapping before saving.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код вехи.",
          name: "Назовите результат, по которому можно считать этап завершённым.",
          target_date: "Укажите целевую дату, когда она согласована.",
          criteria: "Перечислите наблюдаемые условия завершения этапа.",
          status: "Обновляйте статус по результатам проверки критериев.",
        },
        avoid: [
          "Функции и задачи описывают работы, которые ведут к вехе.",
          "Слабая веха: «Двенадцатый спринт завершён» указывает границу по времени, но не даёт результата для приёмки.",
        ],
        example:
          "Пилот импорта CSV готов к 30 июня: два поставщика импортируют еженедельные файлы, аналитик может исправить ошибочное сопоставление до сохранения.",
      },
    },
  },
} as const;
