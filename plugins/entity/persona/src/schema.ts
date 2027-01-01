import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "persona",
  sources: ["nngroup.persona"],
  catalogId: "local.persona",
  kind: "persona",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "summary",
  fields: {
    name: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    goals: {
      type: "text-list",
      nullable: true,
    },
    pains: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    required: { partOf: { target: ["product", "software-system", "organization"], count: 1 } },
    exact: [
      {
        relation: "partOf",
        to: "organization",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
      {
        relation: "partOf",
        to: "product",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
      {
        relation: "partOf",
        to: "software-system",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
      {
        relation: "partOf",
        to: "team",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
    ] as const,
    out: ["has-statement", "partOf", "relatesTo"],
    in: ["primaryActor", "forPersona", "documents", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "goals", format: "plain" },
      { field: "pains", format: "plain" },
    ],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name the user group by its work context. Link it to its product, system or organization.",
          summary: "Describe the context and behaviors you have observed.",
          goals: "List outcomes this group regularly pursues.",
          pains: "Record recurring obstacles and their consequences.",
        },
        avoid: [
          "Use a role to describe responsibilities or permissions. Use a persona for observed goals and behaviors.",
          "Weak persona: “Alex, 35, likes technology” says nothing about the work.",
        ],
        example:
          "Operations analyst — imports supplier spreadsheets each week and needs to catch mismatched column names before updating stock.",
      },
      ru: {
        hints: {
          name: "Назовите группу пользователей по контексту её работы. Свяжите персону с продуктом, системой или организацией.",
          summary: "Опишите условия работы и наблюдаемое поведение.",
          goals: "Перечислите результаты, которых эта группа регулярно добивается.",
          pains: "Укажите повторяющиеся препятствия и их последствия.",
        },
        avoid: [
          "Роль описывает обязанности или права. Персона описывает наблюдаемые цели и поведение.",
          "Слабая персона: «Алексей, 35 лет, любит технологии» ничего не говорит о работе.",
        ],
        example:
          "Аналитик по остаткам каждую неделю импортирует таблицы поставщиков и проверяет названия колонок перед обновлением остатков.",
      },
    },
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
      { field: "goals", kind: "text-list" },
      { field: "pains", kind: "text-list" },
    ],
  },
} as const;
