import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  prefix: "open-question",
  sources: [internalEntityCatalogSource],
  catalogId: "local.open-question",
  kind: "doc.open-question",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "OQ",
  summaryField: "context",
  titleField: "title",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    context: {
      type: "text",
    },
    options: {
      type: "text",
      nullable: true,
    },
    recommendation: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["open", "resolved", "deferred"],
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
        relation: "affects",
        to: "adr",
        labels: { en: ["Affects", "Incoming: Affects"], ru: ["Влияет на", "Входящая: Влияет на"] },
      },
      {
        relation: "affects",
        to: "component",
        labels: { en: ["Affects", "Incoming: Affects"], ru: ["Влияет на", "Входящая: Влияет на"] },
      },
      {
        relation: "affects",
        to: "milestone",
        labels: { en: ["Affects", "Incoming: Affects"], ru: ["Влияет на", "Входящая: Влияет на"] },
      },
      {
        relation: "affects",
        to: "requirement",
        labels: { en: ["Affects", "Incoming: Affects"], ru: ["Влияет на", "Входящая: Влияет на"] },
      },
      {
        relation: "affects",
        to: "task",
        labels: { en: ["Affects", "Incoming: Affects"], ru: ["Влияет на", "Входящая: Влияет на"] },
      },
      {
        relation: "partOf",
        to: "milestone",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
      {
        relation: "resolved-by",
        to: "adr",
        labels: { en: ["Resolved by", "Incoming: Resolved by"], ru: ["Решено", "Входящая: Решено"] },
      },
      {
        relation: "owned-by",
        to: "person",
        labels: { en: ["Owned by", "Owns question"], ru: ["Ответственный", "Отвечает за вопрос"] },
      },
    ],
    out: ["partOf", "resolved-by", "affects", "owned-by", "blocks"],
    in: ["blocks", "decides", "describes", "documents", "leads-to", "investigates"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "context", format: "markdown" },
      { field: "options", format: "markdown" },
      { field: "recommendation", format: "markdown" },
    ],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable question ID.",
          title: "Ask one question whose answer changes a decision or next step.",
          context: "Explain who depends on the answer and what is already known.",
          status: "Track whether the question is open, resolved or deferred.",
          options: "Describe the options and the consequence of each.",
          recommendation: "If you have a preferred answer, give the reason.",
          owner: "Identify who can get the answer or make the decision.",
        },
        avoid: [
          "Link the decision record after resolution when one exists.",
          "Weak question: “What about imports?” hides the decision and its impact.",
        ],
        example:
          "Should a CSV import save valid rows when others fail? Operations needs an answer before defining retry behavior.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код вопроса.",
          title: "Задайте один вопрос, ответ на который повлияет на решение или следующий шаг.",
          context: "Объясните, кому нужен ответ и что уже известно.",
          status: "Отметьте, открыт вопрос, решён или отложен.",
          options: "Опишите варианты и последствие каждого.",
          recommendation: "Если предпочитаете один из вариантов, объясните почему.",
          owner: "Укажите, кто может получить ответ или принять решение.",
        },
        avoid: [
          "После решения свяжите вопрос с записью решения, если она есть.",
          "Слабый вопрос: «Что с импортом?» скрывает и сам выбор, и его последствия.",
        ],
        example:
          "Сохранять ли корректные строки CSV, если другие строки содержат ошибки? Команде нужен ответ, чтобы описать поведение при повторном импорте.",
      },
    },
  },
  grounding: {
    blocks: [
      { field: "context", kind: "field" },
      { field: "options", kind: "field" },
      { field: "recommendation", kind: "field" },
    ],
  },
} as const;
