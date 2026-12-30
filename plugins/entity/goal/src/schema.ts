import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "goal",
  sources: ["omg.bmm"],
  catalogId: "local.goal",
  kind: "goal",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "GOAL",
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
    metric: {
      type: "text",
      nullable: true,
    },
    target: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["planned", "active", "achieved", "missed", "cancelled"],
      nullable: true,
    },
  },
  key: ["identifier"],
  unscopedKey: true,
  keyEdge: {
    role: "product",
    relationType: "hasGoal",
    side: "to",
    target: "product",
    optional: true,
    requiredForFill: true,
    linkable: true,
  },
  relations: {
    out: ["partOf", "hasPart", "ownedBy", "relatesTo"],
    in: ["hasGoal", "delivers", "owns", "documents", "relatesTo", "appliesTo"],
    endpoints: {
      hasGoal: [["product"], ["goal"]],
      delivers: [["feature"], ["goal"]],
    },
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
          identifier: "Assign a stable goal ID.",
          name: "Name the outcome for the product or its users.",
          metric: "Specify what to measure and over which period.",
          target: "Set a threshold and a date for reaching it.",
        },
        avoid: [
          "Keep system obligations in requirements. Use a goal to explain the outcome they serve.",
          "Weak goal: “Add an import button” describes a solution and gives no measure of success.",
        ],
        example:
          "By 30 June, raise the share of new workspaces that complete their first import within one day from 40% to 60%.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код цели.",
          name: "Назовите результат для продукта или его пользователей.",
          metric: "Укажите, что и за какой период измерять.",
          target: "Задайте порог и срок его достижения.",
        },
        avoid: [
          "Обязательства системы фиксируйте в требованиях. Цель объясняет, ради какого результата они нужны.",
          "Слабая цель: «Добавить кнопку импорта» описывает решение и не даёт меры успеха.",
        ],
        example:
          "К 30 июня повысить долю новых рабочих пространств, в которых первый импорт завершён за сутки, с 40 до 60%.",
      },
    },
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
    ],
  },
} as const;
