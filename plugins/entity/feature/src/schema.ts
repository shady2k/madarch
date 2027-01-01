import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "feature",
  sources: ["cucumber.gherkin", "atlassian.jira-epic"],
  catalogId: "local.feature",
  kind: "feature",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "FEAT",
  titleField: "name",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["planned", "in_progress", "done", "cancelled"],
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      values: ["low", "medium", "high", "urgent"],
      nullable: true,
    },
  },
  key: ["identifier"],
  unscopedKey: true,
  keyEdge: {
    role: "goal",
    relationType: "delivers",
    side: "from",
    target: "goal",
    optional: true,
    requiredForFill: true,
    linkable: true,
  },
  relations: {
    exact: [
      {
        relation: "implements",
        to: "requirement",
        labels: { en: ["Implements", "Implemented by"], ru: ["Реализует", "Реализуется через"] },
      },
      {
        relation: "implements",
        to: "use-case",
        labels: { en: ["Implements", "Implemented by"], ru: ["Реализует", "Реализуется через"] },
      },
      {
        relation: "delivers",
        to: "goal",
        labels: { en: ["Delivers", "Delivered by"], ru: ["Реализует", "Реализуется через"] },
      },
      {
        relation: "inMilestone",
        to: "milestone",
        labels: { en: ["In milestone", "Contains feature"], ru: ["В вехе", "Включает фичу"] },
      },
      {
        relation: "forPersona",
        to: "persona",
        labels: { en: ["For persona", "Used by"], ru: ["Для персоны", "Используется в"] },
      },
    ],
    out: [
      "has-statement",
      "delivers",
      "inMilestone",
      "partOf",
      "hasPart",
      "forPersona",
      "ownedBy",
      "blocks",
      "implements",
      "relatesTo",
    ],
    in: ["partOf", "hasPart", "blocks", "implements", "owns", "documents", "relatesTo", "leads-to"],
    legacyIds: ["implements"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable feature ID.",
          name: "Name a capability the user can recognize.",
          summary: "Describe who uses it and what becomes possible. Link the goal it serves.",
        },
        avoid: [
          "Keep individual implementation tasks and testable obligations in their own records.",
          "Weak feature: “Create an import endpoint” describes one implementation task.",
        ],
        example: "CSV import preview lets analysts inspect sample rows and correct column mappings before saving.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код функции.",
          name: "Назовите возможность, которую пользователь сможет узнать в продукте.",
          summary: "Опишите, кому и что станет доступно. Свяжите функцию с её целью.",
        },
        avoid: [
          "Отдельные работы по реализации и проверяемые обязательства фиксируйте в задачах и требованиях.",
          "Слабое описание функции: «Создать эндпоинт импорта» описывает одну задачу реализации.",
        ],
        example:
          "Предпросмотр CSV позволяет аналитикам проверить образец строк и исправить сопоставление колонок до сохранения.",
      },
    },
  },
  grounding: {
    blocks: [{ field: "summary", kind: "field" }],
  },
} as const;
