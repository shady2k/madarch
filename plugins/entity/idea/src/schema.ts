import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "idea",
  sources: [internalEntityCatalogSource],
  catalogId: "local.idea",
  kind: "doc.idea",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "IDEA",
  summaryField: "description",
  titleField: "title",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    description: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["new", "exploring", "promoted", "parked", "rejected"],
    },
    sources: {
      type: "text-list",
      nullable: true,
    },
    owner: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    exact: [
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
        relation: "leads-to",
        to: "hypothesis",
        labels: { en: ["Leads to", "Originated from"], ru: ["Ведёт к", "Выросло из"] },
      },
      {
        relation: "leads-to",
        to: "open-question",
        labels: { en: ["Leads to", "Originated from"], ru: ["Ведёт к", "Выросло из"] },
      },
      {
        relation: "leads-to",
        to: "feature",
        labels: { en: ["Leads to", "Originated from"], ru: ["Ведёт к", "Выросло из"] },
      },
    ],
    out: ["partOf", "leads-to"],
    in: ["investigates", "describes", "documents"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable idea ID.",
          title: "Name the proposed improvement.",
          description: "Describe the problem, who has it and what could change.",
          status: "Record the current stage of consideration.",
          sources: "Link feedback or observations that prompted the idea.",
        },
        avoid: [
          "Turn a testable prediction into a linked hypothesis. Link a feature once delivery scope is agreed.",
          "Weak idea: “Improve CSV” gives no problem or direction.",
        ],
        example: "Offer saved CSV mappings for suppliers whose weekly files use the same column layout.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код идеи.",
          title: "Назовите предлагаемое улучшение.",
          description: "Опишите проблему, кого она касается и что можно изменить.",
          status: "Укажите текущий этап рассмотрения идеи.",
          sources: "Добавьте ссылки на отзывы или наблюдения, из которых возникла идея.",
        },
        avoid: [
          "Проверяемый прогноз оформите как связанную гипотезу. После согласования объёма работ свяжите идею с функцией.",
          "Слабая идея: «Улучшить CSV» не даёт ни проблемы, ни направления.",
        ],
        example:
          "Сохранять сопоставление колонок для поставщиков, чьи еженедельные CSV-файлы имеют одинаковую структуру.",
      },
    },
  },
} as const;
